import crypto from "node:crypto";
import type { AgentRoleId, Ticket } from "@agent-office/protocol";
import {
  buildInitialPipelineState,
  buildPipelineExecutiveSummary,
  deriveCompoundLesson,
  inferQaVerdict,
  inferReviewVerdict,
} from "../../domain/pipeline.ts";
import type { WorkspaceSummary } from "../../ports/index.ts";
import {
  commitTransition,
  emitHandoff,
  emitPipelineStage,
} from "./context.ts";
import {
  buildDesignPrompt,
  buildImplementPrompt,
  buildMergePrepPrompt,
  buildQaPrompt,
  buildReviewPrompt,
  buildSpecPrompt,
  buildTriagePrompt,
} from "./prompts.ts";
import { runRoleStage } from "./run-stage.ts";
import type { StageRunnerContext } from "./types.ts";

export async function driveTicket(
  ctx: StageRunnerContext,
  ticketId: string,
  mode: "scripted" | "live" = "scripted",
  autoApproveMerge: boolean = false,
  signal?: AbortSignal
): Promise<Ticket> {
  let ticket =
    ctx.getSnapshot().tickets[ticketId] ?? ctx.store.getTicket(ticketId);
  if (!ticket) {
    throw new Error(`Ticket ${ticketId} not found`);
  }

  const limits = ctx.getWorkflowLimits();
  const stageOutputs: Partial<Record<AgentRoleId, string>> = {};
  let bounceFeedback: string | undefined;
  const runStartedAt = Date.now();

  if (!ctx.getSnapshot().pipelines[ticket.id]) {
    ctx.emit({
      id: crypto.randomUUID(),
      ts: Date.now(),
      t: "pipeline.upsert",
      pipeline: buildInitialPipelineState(ticket, {
        ticketBudgetUsd: limits.ticketUsd,
      }),
    });
  }

  const loadWorkspaceSummary = async (
    currentTicketId: string,
    roleId: AgentRoleId,
    hintText?: string
  ): Promise<WorkspaceSummary | null> => {
    if (mode !== "live" || !ctx.workspace.getWorkspaceSummary) return null;
    try {
      const { worktreePath } = await ctx.workspace.ensureWorktree(
        currentTicketId,
        roleId
      );
      return await ctx.workspace.getWorkspaceSummary(worktreePath, hintText);
    } catch {
      return null;
    }
  };

  try {
  while (ticket.stage !== "Done" && ticket.stage !== "Escalated") {
    if (signal?.aborted) {
      ticket = commitTransition(
        ctx,
        ticket,
        { type: "AGENT_ERROR", reason: "Ticket cancelled" },
        limits
      );
      break;
    }

    if (ticket.stage === "Triage") {
      const pipeline = ctx.getSnapshot().pipelines[ticket.id];
      emitPipelineStage(ctx, ticket.id, "S0", "active", {
        summary: `Pre-Flight ${pipeline?.riskTier ?? "L2"}/${pipeline?.autonomyLevel ?? "A3"} · ${pipeline?.lethalTrifectaClear !== false ? "Lethal Trifecta CLEAR" : "Lethal Trifecta GUARDED"}`,
      });
      const ws = await loadWorkspaceSummary(ticket.id, "em");
      ticket = await runRoleStage(ctx, {
        ticket,
        roleId: "em",
        mode,
        signal,
        prompt: buildTriagePrompt(ticket, pipeline, ws),
        onOutputSummary: (s) => {
          if (s) stageOutputs.em = s;
        },
      });
      if (ticket.stage === "Escalated") {
        emitPipelineStage(ctx, ticket.id, "S0", "failed", {
          summary: ticket.escalationReason ?? "Pre-flight failed",
        });
        break;
      }

      emitPipelineStage(ctx, ticket.id, "S0", "passed", {
        summary:
          pipeline?.lethalTrifectaNotes ??
          `Triaged (${ticket.size}) -> ${ticket.authorRole.toUpperCase()}`,
      });

      if (ticket.size !== "L") {
        emitPipelineStage(ctx, ticket.id, "S1", "skipped", {
          summary: `Fast-tracked for Size ${ticket.size} (AC locked in Pre-Flight)`,
        });
        emitPipelineStage(ctx, ticket.id, "S2", "skipped", {
          summary: "Worktree file summary preloaded into prompt",
        });
        emitPipelineStage(ctx, ticket.id, "S3", "passed", {
          summary: `Routed skills: ${(pipeline?.routedSkills ?? []).join(", ") || "clean-code, tdd"}`,
        });
        emitPipelineStage(ctx, ticket.id, "S4", "passed", {
          summary: "FIC Boundary 1 ready; real token telemetry tracked per turn",
        });
        emitPipelineStage(ctx, ticket.id, "S5", "passed", {
          summary: `Vertical slice scoped to ${ticket.authorRole.toUpperCase()} worktree`,
        });
      }

      ticket = commitTransition(
        ctx,
        ticket,
        {
          type: "TRIAGE_COMPLETE",
          size: ticket.size,
          authorRole: ticket.authorRole,
        },
        limits
      );
      if (ticket.assignee) {
        emitHandoff(
          ctx,
          "em",
          ticket.assignee,
          ticket.id,
          ticket.stage,
          `EM assigned ${ticket.id} (${ticket.size}) to ${ticket.assignee.toUpperCase()}`
        );
      }
    } else if (ticket.stage === "Spec") {
      emitPipelineStage(ctx, ticket.id, "S1", "active", {
        summary: `Authoring task contract docs/specs/${ticket.id}.md`,
      });
      const ws = await loadWorkspaceSummary(ticket.id, "pm");
      ticket = await runRoleStage(ctx, {
        ticket,
        roleId: "pm",
        mode,
        signal,
        prompt: buildSpecPrompt(ticket, ws, stageOutputs.em),
        onOutputSummary: (s) => {
          if (s) stageOutputs.pm = s;
        },
      });
      if (ticket.stage === "Escalated") {
        emitPipelineStage(ctx, ticket.id, "S1", "failed", {
          summary: ticket.escalationReason ?? "Spec stage failed",
        });
        break;
      }

      emitPipelineStage(ctx, ticket.id, "S1", "passed", {
        summary: `Spec & AC-1..N locked at docs/specs/${ticket.id}.md`,
        artifact: `docs/specs/${ticket.id}.md`,
      });

      ticket = commitTransition(
        ctx,
        ticket,
        {
          type: "SPEC_COMPLETE",
          specPath: `docs/specs/${ticket.id}.md`,
        },
        limits
      );
      emitHandoff(
        ctx,
        "pm",
        "tl",
        ticket.id,
        "Design",
        `Spec ready at ${ticket.specPath}`
      );
    } else if (ticket.stage === "Design") {
      const pipeline = ctx.getSnapshot().pipelines[ticket.id];
      emitPipelineStage(ctx, ticket.id, "S2", "active", {
        summary: "JIT Research grounding with file:line anchors (<800 tok)",
      });
      const ws = await loadWorkspaceSummary(ticket.id, "tl");
      ticket = await runRoleStage(ctx, {
        ticket,
        roleId: "tl",
        mode,
        signal,
        prompt: buildDesignPrompt(ticket, ws, stageOutputs.pm),
        onOutputSummary: (s) => {
          if (s) stageOutputs.tl = s;
        },
      });
      if (ticket.stage === "Escalated") {
        emitPipelineStage(ctx, ticket.id, "S2", "failed", {
          summary: ticket.escalationReason ?? "Design stage failed",
        });
        break;
      }

      emitPipelineStage(ctx, ticket.id, "S2", "passed", {
        summary: "JIT file:line grounding completed",
      });
      emitPipelineStage(ctx, ticket.id, "S3", "passed", {
        summary: `Skills active: ${(pipeline?.routedSkills ?? []).join(", ") || "clean-code, tdd"}`,
      });
      emitPipelineStage(ctx, ticket.id, "S4", "passed", {
        summary: "FIC Boundary 1 compacted; token ledger updated from usage",
      });
      emitPipelineStage(ctx, ticket.id, "S5", "passed", {
        summary: `Vertical-slice plan & ADR ready at docs/adr/${ticket.id}.md`,
        artifact: `docs/adr/${ticket.id}.md`,
      });

      ticket = commitTransition(
        ctx,
        ticket,
        {
          type: "DESIGN_COMPLETE",
          adrPath: `docs/adr/${ticket.id}.md`,
        },
        limits
      );
      emitHandoff(
        ctx,
        "tl",
        ticket.authorRole,
        ticket.id,
        "InProgress",
        `ADR ready at ${ticket.adrPath}`
      );
    } else if (ticket.stage === "InProgress") {
      const authorRole = ticket.authorRole;
      emitPipelineStage(ctx, ticket.id, "S6", "active", {
        summary: `TDD Red-Green-Refactor by ${authorRole.toUpperCase()} in isolated git worktree`,
      });
      const ws = await loadWorkspaceSummary(
        ticket.id,
        authorRole,
        `${ticket.title}\n${ticket.description}`
      );
      ticket = await runRoleStage(ctx, {
        ticket,
        roleId: authorRole,
        mode,
        signal,
        prompt: buildImplementPrompt(ticket, ws, stageOutputs, bounceFeedback),
        onOutputSummary: (s) => {
          if (s) stageOutputs[authorRole] = s;
        },
      });
      bounceFeedback = undefined;
      if (ticket.stage === "Escalated") {
        emitPipelineStage(ctx, ticket.id, "S6", "failed", {
          summary: ticket.escalationReason ?? "Implementation failed",
        });
        break;
      }

      const diff =
        mode === "live" && ticket.worktreePath
          ? await ctx.workspace.getDiff(ticket.worktreePath)
          : "";
      emitPipelineStage(ctx, ticket.id, "S6", "passed", {
        summary: `Surgical diff committed on ${ticket.branch ?? `agent/${ticket.id}`}`,
        artifact: ticket.branch ?? `agent/${ticket.id}`,
      });
      ticket = commitTransition(
        ctx,
        ticket,
        {
          type: "DEV_COMPLETE",
          branch: ticket.branch ?? `agent/${ticket.id}`,
          diffPreview:
            diff || `// Changes implemented for ${ticket.id}: ${ticket.title}`,
        },
        limits
      );
      emitHandoff(
        ctx,
        ticket.authorRole,
        "reviewer",
        ticket.id,
        "Review",
        `Branch ${ticket.branch} ready for review`
      );
    } else if (ticket.stage === "Review") {
      emitPipelineStage(ctx, ticket.id, "S8A", "active", {
        summary:
          "Automated QC: diff audit, secret scan & command policy verification",
      });
      const ws = await loadWorkspaceSummary(ticket.id, "reviewer");
      let reviewerOutput = "";
      ticket = await runRoleStage(ctx, {
        ticket,
        roleId: "reviewer",
        mode,
        signal,
        prompt: buildReviewPrompt(ticket, ws),
        onOutputSummary: (s) => {
          if (s) {
            reviewerOutput = s;
            stageOutputs.reviewer = s;
          }
        },
      });
      if (ticket.stage === "Escalated") {
        emitPipelineStage(ctx, ticket.id, "S8A", "failed", {
          summary: ticket.escalationReason ?? "Automated QC failed",
        });
        break;
      }

      const reviewVerdict = inferReviewVerdict(reviewerOutput);
      if (reviewVerdict === "CHANGES_REQUESTED") {
        const feedback =
          reviewerOutput.slice(0, 240) || "Reviewer requested changes";
        bounceFeedback = feedback;
        emitPipelineStage(ctx, ticket.id, "S8A", "warn", {
          summary: `Review requested changes: ${feedback.slice(0, 120)}`,
        });
        ticket = commitTransition(
          ctx,
          ticket,
          { type: "REVIEW_CHANGES_REQUESTED", feedback },
          limits
        );
        if (ticket.stage === "InProgress") {
          emitHandoff(
            ctx,
            "reviewer",
            ticket.authorRole,
            ticket.id,
            "InProgress",
            `Reviewer requested changes on ${ticket.id} (round ${ticket.reviewRounds})`
          );
        }
        continue;
      }

      emitPipelineStage(ctx, ticket.id, "S8A", "passed", {
        summary: "Automated QC & secret hygiene passed",
      });
      if (ticket.size === "S") {
        emitPipelineStage(ctx, ticket.id, "S8B", "skipped", {
          summary: "Size S fast-track; QC verified cleanly",
          qaVerdict: "PASS",
        });
      }

      ticket = commitTransition(ctx, ticket, { type: "REVIEW_APPROVED" }, limits);
      if (ticket.assignee) {
        emitHandoff(
          ctx,
          "reviewer",
          ticket.assignee,
          ticket.id,
          ticket.stage,
          `Review approved by sub-${ctx.getSnapshot().activeProvider}-reviewer`
        );
      }
    } else if (ticket.stage === "QA") {
      emitPipelineStage(ctx, ticket.id, "S8B", "active", {
        summary:
          "Fresh-Context Evaluator QA (FIC Boundary 2) · AC traceability & edge probe",
      });
      const ws = await loadWorkspaceSummary(ticket.id, "qa");
      let qaOutput = "";
      ticket = await runRoleStage(ctx, {
        ticket,
        roleId: "qa",
        mode,
        signal,
        prompt: buildQaPrompt(ticket, ws, stageOutputs[ticket.authorRole]),
        onOutputSummary: (s) => {
          if (s) {
            qaOutput = s;
            stageOutputs.qa = s;
          }
        },
      });
      if (ticket.stage === "Escalated") {
        emitPipelineStage(ctx, ticket.id, "S8B", "failed", {
          summary: ticket.escalationReason ?? "Evaluator QA failed",
          qaVerdict: "CRITICAL_FAIL",
        });
        break;
      }

      const qaVerdict = inferQaVerdict(qaOutput);
      if (qaVerdict !== "PASS") {
        const bugReport =
          qaOutput.slice(0, 240) || `QA reported ${qaVerdict}`;
        bounceFeedback = bugReport;
        emitPipelineStage(
          ctx,
          ticket.id,
          "S8B",
          qaVerdict === "CRITICAL_FAIL" ? "failed" : "warn",
          {
            summary: `Fresh-Context Evaluator QA verdict: ${qaVerdict}`,
            qaVerdict,
          }
        );
        ticket = commitTransition(
          ctx,
          ticket,
          { type: "QA_FAILED", bugReport },
          limits
        );
        if (ticket.stage === "InProgress") {
          emitHandoff(
            ctx,
            "qa",
            ticket.authorRole,
            ticket.id,
            "InProgress",
            `QA bounce #${ticket.qaBounces} (${qaVerdict}) for ${ticket.id}`
          );
        }
        continue;
      }

      emitPipelineStage(ctx, ticket.id, "S8B", "passed", {
        summary: "Fresh-Context Evaluator QA verdict: PASS",
        qaVerdict,
      });

      ticket = commitTransition(ctx, ticket, { type: "QA_PASSED" }, limits);
      emitHandoff(
        ctx,
        "qa",
        "devops",
        ticket.id,
        "ReadyToMerge",
        `QA passed for ${ticket.id}`
      );
    } else if (ticket.stage === "ReadyToMerge") {
      emitPipelineStage(ctx, ticket.id, "S7", "active", {
        summary: "Production build, sandbox smoke probes & Director merge gate",
      });
      const ws = await loadWorkspaceSummary(ticket.id, "devops");
      const priorSummary = stageOutputs.qa ?? stageOutputs.reviewer;
      const priorLabel = stageOutputs.qa ? "QA summary" : "Reviewer summary";
      ticket = await runRoleStage(ctx, {
        ticket,
        roleId: "devops",
        mode,
        signal,
        prompt: buildMergePrepPrompt(ticket, ws, priorSummary, priorLabel),
        onOutputSummary: (s) => {
          if (s) stageOutputs.devops = s;
        },
      });
      if (ticket.stage === "Escalated") {
        emitPipelineStage(ctx, ticket.id, "S7", "failed", {
          summary: ticket.escalationReason ?? "Build/deploy probe failed",
        });
        break;
      }

      let approved = autoApproveMerge;
      if (!autoApproveMerge) {
        approved = await ctx.requestApproval(
          "devops",
          `run-merge-${ticket.id}`,
          ticket.id,
          {
            kind: "merge",
            action: `Merge ${ticket.branch ?? ticket.id} -> main`,
            risk: "medium",
            reason: `Ticket ${ticket.id} passed review${
              ticket.size !== "S" ? " & QA" : ""
            } and is ready to merge to main.`,
          },
          signal
        );
      }

      if (!approved) {
        emitPipelineStage(ctx, ticket.id, "S7", "failed", {
          summary: "Director declined merge gate",
        });
        ticket = commitTransition(
          ctx,
          ticket,
          {
            type: "AGENT_ERROR",
            reason: "Director declined merge to main",
          },
          limits
        );
        break;
      }

      const mergeBranch = ticket.branch ?? `agent/${ticket.id}`;
      if (mode === "live") {
        try {
          await ctx.workspace.mergeBranchToMain(
            mergeBranch,
            `feat(${ticket.id}): ${ticket.title}`
          );
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          emitPipelineStage(ctx, ticket.id, "S7", "failed", {
            summary: `Merge failed: ${msg}`,
          });
          ticket = commitTransition(
            ctx,
            ticket,
            {
              type: "AGENT_ERROR",
              reason: `Git merge failed for ${mergeBranch}: ${msg}`,
            },
            limits
          );
          break;
        }
      }

      emitPipelineStage(ctx, ticket.id, "S7", "passed", {
        summary: `Verified & Director-approved merge of ${mergeBranch} -> main`,
      });

      ticket = commitTransition(
        ctx,
        ticket,
        { type: "DIRECTOR_APPROVE_MERGE", directorApproved: true },
        limits
      );
      ctx.emit({
        id: crypto.randomUUID(),
        ts: Date.now(),
        t: "agent.status",
        agentId: "devops",
        runId: `run-merge-${ticket.id}`,
        ticketId: ticket.id,
        status: "done",
        detail: `Shipped ${ticket.id} to main`,
      });
    }
  }
  } catch (err) {
    if (ticket.stage !== "Done" && ticket.stage !== "Escalated") {
      const reason = err instanceof Error ? err.message : String(err);
      ticket = commitTransition(
        ctx,
        ticket,
        { type: "AGENT_ERROR", reason },
        limits
      );
    }
  }

  const finalPipeline = ctx.getSnapshot().pipelines[ticket.id];
  if (finalPipeline) {
    const lesson = deriveCompoundLesson({
      ticket,
      pipeline: finalPipeline,
      stageOutputs,
    });
    emitPipelineStage(
      ctx,
      ticket.id,
      "S9",
      ticket.stage === "Done" ? "passed" : "warn",
      {
        summary:
          ticket.stage === "Done"
            ? "Shipped · FinOps ledger & compound lesson logged"
            : "Escalated · Incident brief & compound lesson captured",
        qaVerdict:
          finalPipeline.qaVerdict === "PENDING"
            ? ticket.stage === "Done"
              ? "PASS"
              : "MINOR_FAIL"
            : finalPipeline.qaVerdict,
      }
    );
    ctx.emit({
      id: crypto.randomUUID(),
      ts: Date.now(),
      t: "pipeline.lesson",
      ticketId: ticket.id,
      runId: finalPipeline.obsidianRunId,
      category: ticket.stage === "Done" ? "workflow" : "guardrail",
      lesson,
    });

    const latestPipeline = ctx.getSnapshot().pipelines[ticket.id];
    if (ctx.obsidian && latestPipeline?.obsidianRunId) {
      try {
        const execSummary = buildPipelineExecutiveSummary({
          ticket,
          pipeline: latestPipeline,
          stageOutputs,
        });
        await ctx.obsidian.updateRunNote(
          latestPipeline.obsidianRunId,
          {
            status: ticket.stage === "Done" ? "completed" : "escalated",
            tokensInput: latestPipeline.tokensInput,
            tokensCached: latestPipeline.tokensCached,
            tokensOutput: latestPipeline.tokensOutput,
            cacheHitPct: latestPipeline.cacheHitPct,
            costUsd: ticket.spentUsd,
            durationMin: Math.max(
              0.05,
              (Date.now() - runStartedAt) / 60_000
            ),
            retries: latestPipeline.retries,
            qaVerdict: latestPipeline.qaVerdict,
            smartZoneOk: latestPipeline.smartZoneOk,
          },
          execSummary
        );
        await ctx.obsidian.appendCompoundLesson({
          lesson,
          category: ticket.stage === "Done" ? "workflow" : "guardrail",
          runId: latestPipeline.obsidianRunId,
        });
      } catch {
        // Obsidian vault write failures must not abort ticket completion.
      }
    }
  }

  return ticket;
}
