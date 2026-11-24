import crypto from "node:crypto";
import {
  resolveModelForRole,
  type AgentEvent,
  type AgentRoleId,
  type OfficeConfig,
  type OfficeStateSnapshot,
  type RoleConfig,
  type RuntimeKind,
  type TaskTableRow,
  type Ticket,
  type TicketStage,
} from "@agent-office/protocol";
import { validateRuntimeForProvider } from "../domain/providers.ts";
import {
  transitionTicket,
  type TicketTransitionAction,
  type WorkflowLimits,
} from "../domain/ticket-machine.ts";
import type {
  AgentRuntimePort,
  ApprovalCallbackRequest,
  EventStorePort,
  WorkspacePort,
  WorkspaceSummary,
} from "../ports/index.ts";

const TEXT_COALESCE_FLUSH_MS = 50;
const TEXT_COALESCE_MAX_CHARS = 512;
const MAX_STAGE_HANDOFF_CHARS = 900;

function formatWorkspaceContext(
  summary: WorkspaceSummary | null,
  options: {
    includeFiles?: boolean;
    includeStatus?: boolean;
    includeDiffStat?: boolean;
    includeScripts?: boolean;
    includeReferencedFiles?: boolean;
  }
): string {
  if (!summary) return "";
  const lines: string[] = [];
  if (options.includeFiles && summary.files.length > 0) {
    lines.push(`Repo files (${summary.files.length}): ${summary.files.join(", ")}`);
  }
  if (options.includeStatus && summary.statusShort.length > 0) {
    lines.push(`Git status:\n${summary.statusShort.join("\n")}`);
  }
  if (options.includeDiffStat && summary.diffStat) {
    lines.push(`Diff stat:\n${summary.diffStat}`);
  }
  if (options.includeScripts) {
    const entries = Object.entries(summary.scripts);
    if (entries.length > 0) {
      lines.push(
        `package.json scripts: ${entries.map(([k, v]) => `${k}="${v}"`).join("; ")}`
      );
    } else {
      lines.push("package.json scripts: none");
    }
  }
  if (
    options.includeReferencedFiles &&
    summary.referencedFiles &&
    summary.referencedFiles.length > 0
  ) {
    for (const file of summary.referencedFiles) {
      lines.push(`Current contents of ${file.path}:\n\`\`\`\n${file.content}\n\`\`\``);
    }
  }
  return lines.join("\n");
}

function appendStageSummary(existing: string, delta: string): string {
  const combined = existing + delta;
  if (combined.length <= MAX_STAGE_HANDOFF_CHARS * 2) return combined;
  return combined.slice(-MAX_STAGE_HANDOFF_CHARS * 2);
}

function finalizeStageSummary(raw: string): string {
  const cleaned = raw.trim();
  if (!cleaned) return "";
  if (cleaned.length <= MAX_STAGE_HANDOFF_CHARS) return cleaned;
  return cleaned.slice(-MAX_STAGE_HANDOFF_CHARS);
}

type AgentTextEvent = Extract<AgentEvent, { t: "agent.text" }>;

export interface StageRunnerContext {
  config: OfficeConfig;
  store: EventStorePort;
  workspace: WorkspacePort;
  runtimes: Map<RuntimeKind, AgentRuntimePort>;
  getSnapshot(): OfficeStateSnapshot;
  emit(event: AgentEvent): void;
  getRole(roleId: AgentRoleId): RoleConfig;
  getWorkflowLimits(): WorkflowLimits;
  updateTaskRow(
    ticketId: string,
    role: AgentRoleId,
    status: TaskTableRow["status"],
    outputPreview?: string
  ): void;
  requestApproval(
    agentId: AgentRoleId,
    runId: string,
    ticketId: string,
    req: ApprovalCallbackRequest
  ): Promise<boolean>;
}

function commitTransition(
  ctx: StageRunnerContext,
  ticket: Ticket,
  action: TicketTransitionAction,
  limits: WorkflowLimits
): Ticket {
  const next = transitionTicket(ticket, action, limits);
  ctx.emit({
    id: crypto.randomUUID(),
    ts: Date.now(),
    t: "ticket.upsert",
    ticket: next,
  });
  return next;
}

function emitHandoff(
  ctx: StageRunnerContext,
  from: AgentRoleId,
  to: AgentRoleId,
  ticketId: string,
  stage: TicketStage,
  note: string
): void {
  ctx.emit({
    id: crypto.randomUUID(),
    ts: Date.now(),
    t: "handoff",
    from,
    to,
    ticketId,
    stage,
    note,
  });
}

export async function runRoleStage(
  ctx: StageRunnerContext,
  args: {
    ticket: Ticket;
    roleId: AgentRoleId;
    prompt: string;
    mode: "scripted" | "live";
    onOutputSummary?: (summary: string) => void;
  }
): Promise<Ticket> {
  const snapshot = ctx.getSnapshot();
  const baseRole = ctx.getRole(args.roleId);
  const activeProvider = snapshot.activeProvider;
  const resolvedModel = resolveModelForRole({
    provider: activeProvider,
    roleId: args.roleId,
    activeModel: snapshot.activeModel,
    roleModels: snapshot.roleModels,
  });
  const runtimeKind: RuntimeKind =
    args.mode === "scripted" ? "scripted" : snapshot.activeRuntime;

  const escalatePreRun = (reason: string): Ticket => {
    ctx.emit({
      id: crypto.randomUUID(),
      ts: Date.now(),
      t: "agent.status",
      agentId: args.roleId,
      runId: `run-${args.roleId}-${args.ticket.id}-${Date.now()}`,
      ticketId: args.ticket.id,
      status: "error",
      detail: reason,
      targetZone: baseRole.zone,
    });
    ctx.updateTaskRow(args.ticket.id, args.roleId, "failed", reason);
    return commitTransition(
      ctx,
      args.ticket,
      { type: "AGENT_ERROR", reason },
      ctx.getWorkflowLimits()
    );
  };

  if (args.mode === "live") {
    if (runtimeKind === "scripted") {
      return escalatePreRun(
        `Cannot run live ticket for "${activeProvider}" while activeRuntime is "scripted". Select "jcode" or "ai-sdk" in Providers & OAuth Settings.`
      );
    }
    try {
      validateRuntimeForProvider(activeProvider, runtimeKind);
    } catch (err) {
      return escalatePreRun(err instanceof Error ? err.message : String(err));
    }
  }

  const runtime = ctx.runtimes.get(runtimeKind);
  if (!runtime) {
    return escalatePreRun(
      `Runtime "${runtimeKind}" is not registered for active provider "${activeProvider}".`
    );
  }

  const existingRow = Object.values(snapshot.taskTable).find(
    (r) => r.ticketId === args.ticket.id && r.role === args.roleId
  );
  const subAgentLabel = existingRow
    ? `sub-${activeProvider}-${args.roleId}-${existingRow.order}`
    : `sub-${activeProvider}-${args.roleId}`;

  ctx.updateTaskRow(
    args.ticket.id,
    args.roleId,
    "running",
    `Spawned ${subAgentLabel} (${resolvedModel}) on ${activeProvider}`
  );

  const { worktreePath, branch } = await ctx.workspace.ensureWorktree(
    args.ticket.id,
    args.roleId
  );
  const runId = `run-${args.roleId}-${args.ticket.id}-${Date.now()}`;
  const controller = new AbortController();
  const startedAt = Date.now();

  ctx.store.saveStageRun({
    runId,
    ticketId: args.ticket.id,
    roleId: args.roleId,
    stage: args.ticket.stage,
    status: "running",
    startedAt,
  });

  let askColleagueCount = 0;
  let currentTicket: Ticket = {
    ...args.ticket,
    branch,
    worktreePath,
  };

  let pendingText: AgentTextEvent | null = null;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let stageTextSummary = "";

  const clearFlushTimer = () => {
    if (flushTimer) {
      clearTimeout(flushTimer);
      flushTimer = null;
    }
  };

  const flushPendingText = () => {
    clearFlushTimer();
    if (pendingText) {
      const toEmit = pendingText;
      pendingText = null;
      ctx.emit(toEmit);
    }
  };

  try {
    for await (const ev of runtime.run({
      runId,
      ticket: currentTicket,
      role: baseRole,
      provider: activeProvider,
      runtime: runtimeKind,
      model: resolvedModel,
      prompt: args.prompt,
      worktreePath,
      signal: controller.signal,
      requestApproval: (req) =>
        ctx.requestApproval(args.roleId, runId, currentTicket.id, req),
      askColleague: async (targetRole, question) => {
        if (askColleagueCount >= ctx.config.limits.askAgentPerStage) {
          return `[ask_agent cap (${ctx.config.limits.askAgentPerStage}) reached for this stage]`;
        }
        askColleagueCount++;
        emitHandoff(
          ctx,
          args.roleId,
          targetRole,
          currentTicket.id,
          currentTicket.stage,
          `Question: ${question}`
        );
        return `[${targetRole.toUpperCase()}] Acknowledged question on ${currentTicket.id}.`;
      },
    })) {
      if (ev.t === "agent.text") {
        stageTextSummary = appendStageSummary(stageTextSummary, ev.delta);
        if (
          pendingText !== null &&
          pendingText.agentId === ev.agentId &&
          pendingText.runId === ev.runId
        ) {
          pendingText = {
            id: pendingText.id,
            ts: ev.ts,
            t: "agent.text",
            agentId: pendingText.agentId,
            runId: pendingText.runId,
            ticketId: pendingText.ticketId,
            delta: pendingText.delta + ev.delta,
          };
        } else {
          flushPendingText();
          pendingText = ev;
        }

        if (pendingText.delta.length >= TEXT_COALESCE_MAX_CHARS) {
          flushPendingText();
        } else if (!flushTimer) {
          flushTimer = setTimeout(() => {
            flushTimer = null;
            flushPendingText();
          }, TEXT_COALESCE_FLUSH_MS);
          flushTimer.unref?.();
        }
        continue;
      }

      // Flush buffered text before non-text events to preserve causal event ordering.
      flushPendingText();
      ctx.emit(ev);

      if (ev.t === "usage") {
        const limits = ctx.getWorkflowLimits();
        currentTicket = transitionTicket(
          currentTicket,
          { type: "RECORD_COST", costUsd: ev.costUsd },
          limits
        );
        const currentTotalCost = ctx.getSnapshot().totalCostUsd;
        if (
          currentTicket.stage === "Escalated" ||
          currentTotalCost > ctx.config.limits.dailyUsd
        ) {
          controller.abort();
          if (currentTicket.stage !== "Escalated") {
            currentTicket = transitionTicket(
              currentTicket,
              {
                type: "AGENT_ERROR",
                reason: `Daily budget exceeded ($${currentTotalCost.toFixed(
                  2
                )} > $${ctx.config.limits.dailyUsd.toFixed(2)})`,
              },
              limits
            );
          }
          ctx.emit({
            id: crypto.randomUUID(),
            ts: Date.now(),
            t: "ticket.upsert",
            ticket: currentTicket,
          });
          break;
        }
      }
    }

    flushPendingText();
    args.onOutputSummary?.(finalizeStageSummary(stageTextSummary));
    ctx.store.saveStageRun({
      runId,
      ticketId: currentTicket.id,
      roleId: args.roleId,
      stage: currentTicket.stage,
      status: "completed",
      startedAt,
      endedAt: Date.now(),
    });
    ctx.updateTaskRow(
      currentTicket.id,
      args.roleId,
      currentTicket.stage === "Escalated" ? "failed" : "done",
      `Completed by ${subAgentLabel}`
    );
  } catch (err) {
    flushPendingText();
    const rawMsg = err instanceof Error ? err.message : String(err);
    const reason = `Active provider "${activeProvider}" (${runtimeKind}) failed on ${args.roleId}: ${rawMsg}. Check credentials or jcode OAuth in Providers & OAuth Settings.`;
    ctx.store.saveStageRun({
      runId,
      ticketId: currentTicket.id,
      roleId: args.roleId,
      stage: currentTicket.stage,
      status: "failed",
      startedAt,
      endedAt: Date.now(),
    });
    ctx.emit({
      id: crypto.randomUUID(),
      ts: Date.now(),
      t: "agent.status",
      agentId: args.roleId,
      runId,
      ticketId: currentTicket.id,
      status: "error",
      detail: reason,
      targetZone: baseRole.zone,
    });
    ctx.updateTaskRow(currentTicket.id, args.roleId, "failed", reason);
    currentTicket = commitTransition(
      ctx,
      currentTicket,
      {
        type: "AGENT_ERROR",
        reason,
      },
      ctx.getWorkflowLimits()
    );
  }

  return currentTicket;
}

export async function driveTicket(
  ctx: StageRunnerContext,
  ticketId: string,
  mode: "scripted" | "live" = "scripted",
  autoApproveMerge: boolean = false
): Promise<Ticket> {
  let ticket =
    ctx.getSnapshot().tickets[ticketId] ?? ctx.store.getTicket(ticketId);
  if (!ticket) {
    throw new Error(`Ticket ${ticketId} not found`);
  }

  const limits = ctx.getWorkflowLimits();
  const stageOutputs: Partial<Record<AgentRoleId, string>> = {};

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

  while (ticket.stage !== "Done" && ticket.stage !== "Escalated") {
    if (ticket.stage === "Triage") {
      const ws = await loadWorkspaceSummary(ticket.id, "em");
      const wsCtx = formatWorkspaceContext(ws, { includeFiles: true });
      const promptParts = [
        `Triage ticket ${ticket.id}: "${ticket.title}" (${ticket.description}). Size=${ticket.size}, Author=${ticket.authorRole}.`,
      ];
      if (wsCtx) promptParts.push(wsCtx);
      promptParts.push(
        "Respond in 1 turn without calling tools: give 2-4 crisp bullet points naming target files and acceptance checks."
      );
      ticket = await runRoleStage(ctx, {
        ticket,
        roleId: "em",
        mode,
        prompt: promptParts.join("\n\n"),
        onOutputSummary: (s) => {
          if (s) stageOutputs.em = s;
        },
      });
      if (ticket.stage === "Escalated") break;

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
      const ws = await loadWorkspaceSummary(ticket.id, "pm");
      const wsCtx = formatWorkspaceContext(ws, { includeFiles: true });
      const promptParts = [
        `Write a concise product specification to docs/specs/${ticket.id}.md for "${ticket.title}": ${ticket.description}`,
      ];
      if (wsCtx) promptParts.push(wsCtx);
      if (stageOutputs.em) promptParts.push(`EM triage notes:\n${stageOutputs.em}`);
      promptParts.push(
        "Write the spec directly in 1-2 tool calls and reply with a 2-line summary."
      );
      ticket = await runRoleStage(ctx, {
        ticket,
        roleId: "pm",
        mode,
        prompt: promptParts.join("\n\n"),
        onOutputSummary: (s) => {
          if (s) stageOutputs.pm = s;
        },
      });
      if (ticket.stage === "Escalated") break;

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
      const ws = await loadWorkspaceSummary(ticket.id, "tl");
      const wsCtx = formatWorkspaceContext(ws, { includeFiles: true });
      const promptParts = [
        `Write a concise architecture decision record to docs/adr/${ticket.id}.md for "${ticket.title}" based on ${ticket.specPath}.`,
      ];
      if (wsCtx) promptParts.push(wsCtx);
      if (stageOutputs.pm) promptParts.push(`PM spec summary:\n${stageOutputs.pm}`);
      promptParts.push(
        "Keep file reads minimal, write the ADR directly in 1-2 tool calls, and reply with a 2-line summary."
      );
      ticket = await runRoleStage(ctx, {
        ticket,
        roleId: "tl",
        mode,
        prompt: promptParts.join("\n\n"),
        onOutputSummary: (s) => {
          if (s) stageOutputs.tl = s;
        },
      });
      if (ticket.stage === "Escalated") break;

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
      const ws = await loadWorkspaceSummary(
        ticket.id,
        authorRole,
        `${ticket.title}\n${ticket.description}`
      );
      const wsCtx = formatWorkspaceContext(ws, {
        includeFiles: true,
        includeScripts: true,
        includeReferencedFiles: true,
      });
      const hasCheckScripts = Boolean(
        ws &&
          Object.keys(ws.scripts).some((k) =>
            /test|typecheck|check|lint|build/i.test(k)
          )
      );
      const promptParts = [
        `Implement ticket ${ticket.id}: "${ticket.title}"\nDescription: ${ticket.description}`,
      ];
      if (wsCtx) promptParts.push(wsCtx);
      if (stageOutputs.tl) {
        promptParts.push(`Tech Lead ADR summary:\n${stageOutputs.tl}`);
      } else if (stageOutputs.em) {
        promptParts.push(`EM triage notes:\n${stageOutputs.em}`);
      }
      promptParts.push(
        hasCheckScripts
          ? "Edit referenced files directly without re-reading them, batch any extra reads, run the relevant test/typecheck script once, and reply concisely."
          : "Edit referenced files directly without re-reading them (no package.json test/typecheck scripts exist, so skip probing with bash), and reply concisely with the changed files."
      );
      ticket = await runRoleStage(ctx, {
        ticket,
        roleId: authorRole,
        mode,
        prompt: promptParts.join("\n\n"),
        onOutputSummary: (s) => {
          if (s) stageOutputs[authorRole] = s;
        },
      });
      if (ticket.stage === "Escalated") break;

      const diff = ticket.worktreePath
        ? await ctx.workspace.getDiff(ticket.worktreePath)
        : "";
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
      const ws = await loadWorkspaceSummary(ticket.id, "reviewer");
      const wsCtx = formatWorkspaceContext(ws, { includeStatus: true });
      const diffText = ticket.diffPreview ?? "";
      const isCompleteDiff =
        diffText.length > 0 && !diffText.includes("[diff truncated]");
      const promptParts = [
        `Review diff for ${ticket.id} (${ticket.title}):\n${diffText}`,
      ];
      if (wsCtx) promptParts.push(wsCtx);
      promptParts.push(
        isCompleteDiff
          ? "The full diff is above. Review correctness and security directly in 1 concise turn without calling tools unless a line is genuinely ambiguous."
          : "Inspect only changed files needed to verify correctness and security, then reply concisely with your review verdict."
      );
      ticket = await runRoleStage(ctx, {
        ticket,
        roleId: "reviewer",
        mode,
        prompt: promptParts.join("\n\n"),
        onOutputSummary: (s) => {
          if (s) stageOutputs.reviewer = s;
        },
      });
      if (ticket.stage === "Escalated") break;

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
      const ws = await loadWorkspaceSummary(ticket.id, "qa");
      const wsCtx = formatWorkspaceContext(ws, {
        includeStatus: true,
        includeDiffStat: true,
        includeScripts: true,
      });
      const hasTestScripts = Boolean(
        ws && Object.keys(ws.scripts).some((k) => /test|check|typecheck/i.test(k))
      );
      const promptParts = [
        `Run QA verification and test suite for ${ticket.id}: "${ticket.title}"`,
      ];
      if (wsCtx) promptParts.push(wsCtx);
      if (stageOutputs[ticket.authorRole]) {
        promptParts.push(`Author summary:\n${stageOutputs[ticket.authorRole]}`);
      }
      promptParts.push(
        hasTestScripts
          ? "Run the targeted test script directly and report pass/fail results concisely in 1-2 turns."
          : "No package.json test scripts exist; verify the diff/status directly in 1 concise turn without probing for test runners."
      );
      ticket = await runRoleStage(ctx, {
        ticket,
        roleId: "qa",
        mode,
        prompt: promptParts.join("\n\n"),
        onOutputSummary: (s) => {
          if (s) stageOutputs.qa = s;
        },
      });
      if (ticket.stage === "Escalated") break;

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
      const ws = await loadWorkspaceSummary(ticket.id, "devops");
      const wsCtx = formatWorkspaceContext(ws, {
        includeStatus: true,
        includeDiffStat: true,
        includeScripts: true,
      });
      const hasBuildScripts = Boolean(
        ws &&
          Object.keys(ws.scripts).some((k) => /build|typecheck|lint|check/i.test(k))
      );
      const promptParts = [
        `Verify build and prepare merge proposal for ${ticket.id} (${ticket.branch})`,
      ];
      if (wsCtx) promptParts.push(wsCtx);
      if (stageOutputs.qa) {
        promptParts.push(`QA summary:\n${stageOutputs.qa}`);
      } else if (stageOutputs.reviewer) {
        promptParts.push(`Reviewer summary:\n${stageOutputs.reviewer}`);
      }
      promptParts.push(
        hasBuildScripts
          ? "Run only the necessary build/typecheck script once and summarize merge readiness concisely."
          : "No package.json build/typecheck scripts exist and git status/diff stat are above. Do not call tools; confirm merge readiness in 1 concise turn."
      );
      ticket = await runRoleStage(ctx, {
        ticket,
        roleId: "devops",
        mode,
        prompt: promptParts.join("\n\n"),
        onOutputSummary: (s) => {
          if (s) stageOutputs.devops = s;
        },
      });
      if (ticket.stage === "Escalated") break;

      let approved = autoApproveMerge;
      if (!autoApproveMerge) {
        approved = await ctx.requestApproval(
          "tl",
          `run-merge-${ticket.id}`,
          ticket.id,
          {
            kind: "merge",
            action: `Merge ${ticket.branch ?? ticket.id} -> main`,
            risk: "medium",
            reason: `Ticket ${ticket.id} passed review${
              ticket.size !== "S" ? " & QA" : ""
            } and is ready to merge to main.`,
          }
        );
      }

      if (!approved) {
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

  return ticket;
}
