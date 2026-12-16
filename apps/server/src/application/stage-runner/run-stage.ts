import crypto from "node:crypto";
import {
  resolveModelForRole,
  resolveRuntimeForRole,
  type AgentEvent,
  type AgentRoleId,
  type RuntimeKind,
  type Ticket,
} from "@agent-office/protocol";
import { validateRuntimeForProvider } from "../../domain/providers.ts";
import { transitionTicket } from "../../domain/ticket-machine.ts";
import {
  appendStageSummary,
  commitTransition,
  emitHandoff,
  finalizeStageSummary,
} from "./context.ts";
import type { StageRunnerContext } from "./types.ts";

const TEXT_COALESCE_FLUSH_MS = 50;
const TEXT_COALESCE_MAX_CHARS = 512;

type AgentTextEvent = Extract<AgentEvent, { t: "agent.text" }>;

export async function runRoleStage(
  ctx: StageRunnerContext,
  args: {
    ticket: Ticket;
    roleId: AgentRoleId;
    prompt: string;
    mode: "scripted" | "live";
    signal?: AbortSignal;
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
    args.mode === "scripted"
      ? "scripted"
      : resolveRuntimeForRole({
          roleId: args.roleId,
          activeRuntime: snapshot.activeRuntime,
          roleRuntimes: snapshot.roleRuntimes,
        });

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
    ctx.updateTaskRow(args.ticket.id, args.roleId, "failed", reason, activeProvider);
    return commitTransition(
      ctx,
      args.ticket,
      { type: "AGENT_ERROR", reason },
      ctx.getWorkflowLimits()
    );
  };

  if (args.signal?.aborted) {
    return escalatePreRun("Ticket execution cancelled before stage start");
  }

  if (args.mode === "live") {
    if (snapshot.totalCostUsd >= ctx.config.limits.dailyUsd) {
      return escalatePreRun(
        `Daily budget exhausted ($${snapshot.totalCostUsd.toFixed(2)} >= $${ctx.config.limits.dailyUsd.toFixed(2)})`
      );
    }
    if (args.ticket.spentUsd >= ctx.config.limits.ticketUsd) {
      return escalatePreRun(
        `Ticket budget exhausted ($${args.ticket.spentUsd.toFixed(2)} >= $${ctx.config.limits.ticketUsd.toFixed(2)})`
      );
    }
    if (runtimeKind === "scripted") {
      return escalatePreRun(
        `Cannot run live ticket for "${activeProvider}" while activeRuntime is "scripted". Select "default-harness", "jcode", or "ai-sdk" in Providers & OAuth Settings.`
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
    `Spawned ${subAgentLabel} (${resolvedModel}) on ${activeProvider}`,
    activeProvider
  );

  // Skip real git worktree creation in scripted simulation mode to avoid unnecessary repo I/O.
  const safeTicket = args.ticket.id.replace(/[^a-zA-Z0-9_-]/g, "_");
  let worktreePath: string;
  let branch: string;
  try {
    const ensured =
      args.mode === "scripted"
        ? {
            worktreePath: args.ticket.worktreePath ?? `/scripted/${safeTicket}`,
            branch: args.ticket.branch ?? `agent/${safeTicket}`,
          }
        : await ctx.workspace.ensureWorktree(args.ticket.id, args.roleId);
    worktreePath = ensured.worktreePath;
    branch = ensured.branch;
  } catch (err) {
    return escalatePreRun(
      `Failed to prepare worktree: ${err instanceof Error ? err.message : String(err)}`
    );
  }

  const runId = `run-${args.roleId}-${args.ticket.id}-${Date.now()}`;
  const controller = new AbortController();
  const stageTimeoutMs = ctx.config.limits.stageTimeoutMs ?? 300_000;
  let timedOut = false;

  const onParentAbort = () => controller.abort();
  if (args.signal) {
    if (args.signal.aborted) {
      controller.abort();
    } else {
      args.signal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  const timeoutTimer =
    stageTimeoutMs > 0
      ? setTimeout(() => {
          timedOut = true;
          controller.abort();
        }, stageTimeoutMs)
      : null;
  timeoutTimer?.unref?.();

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
      requestApproval: (req) => {
        if (controller.signal.aborted) {
          return Promise.resolve(false);
        }
        return ctx.requestApproval(
          args.roleId,
          runId,
          currentTicket.id,
          req,
          controller.signal
        );
      },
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
      if (controller.signal.aborted) {
        throw new Error(
          timedOut
            ? `Stage timed out after ${stageTimeoutMs}ms`
            : "Stage aborted"
        );
      }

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
          const budgetReason =
            currentTicket.escalationReason ??
            `Daily budget exceeded ($${currentTotalCost.toFixed(2)} > $${ctx.config.limits.dailyUsd.toFixed(2)})`;
          throw new Error(budgetReason);
        }
      }
    }

    if (timedOut) {
      throw new Error(`Stage timed out after ${stageTimeoutMs}ms`);
    }
    if (controller.signal.aborted) {
      throw new Error("Stage aborted");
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
      `Completed by ${subAgentLabel}`,
      activeProvider
    );
  } catch (err) {
    flushPendingText();
    const rawMsg = timedOut
      ? `Stage timed out after ${stageTimeoutMs}ms`
      : err instanceof Error
        ? err.message
        : String(err);
    const reason =
      currentTicket.stage === "Escalated" && currentTicket.escalationReason
        ? currentTicket.escalationReason
        : `Active provider "${activeProvider}" (${runtimeKind}) failed on ${args.roleId}: ${rawMsg}. Check credentials or jcode OAuth in Providers & OAuth Settings.`;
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
    ctx.updateTaskRow(currentTicket.id, args.roleId, "failed", reason, activeProvider);
    if (currentTicket.stage !== "Escalated") {
      currentTicket = commitTransition(
        ctx,
        currentTicket,
        {
          type: "AGENT_ERROR",
          reason,
        },
        ctx.getWorkflowLimits()
      );
    } else {
      ctx.emit({
        id: crypto.randomUUID(),
        ts: Date.now(),
        t: "ticket.upsert",
        ticket: currentTicket,
      });
    }
  } finally {
    clearFlushTimer();
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (args.signal) {
      args.signal.removeEventListener("abort", onParentAbort);
    }
  }

  return currentTicket;
}
