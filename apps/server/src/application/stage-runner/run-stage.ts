import crypto from "node:crypto";
import {
  resolveModelForRole,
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

  if (args.signal?.aborted) {
    return escalatePreRun("Ticket execution cancelled before stage start");
  }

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

  // Skip real git worktree creation in scripted simulation mode to avoid unnecessary repo I/O.
  const safeTicket = args.ticket.id.replace(/[^a-zA-Z0-9_-]/g, "_");
  const { worktreePath, branch } =
    args.mode === "scripted"
      ? {
          worktreePath: args.ticket.worktreePath ?? `/scripted/${safeTicket}`,
          branch: args.ticket.branch ?? `agent/${safeTicket}`,
        }
      : await ctx.workspace.ensureWorktree(args.ticket.id, args.roleId);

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
        return new Promise<boolean>((resolve) => {
          const onAbort = () => resolve(false);
          controller.signal.addEventListener("abort", onAbort, { once: true });
          ctx
            .requestApproval(args.roleId, runId, currentTicket.id, req)
            .then((approved) => {
              controller.signal.removeEventListener("abort", onAbort);
              resolve(approved);
            })
            .catch(() => {
              controller.signal.removeEventListener("abort", onAbort);
              resolve(false);
            });
        });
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

    if (timedOut) {
      throw new Error(`Stage timed out after ${stageTimeoutMs}ms`);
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
    const rawMsg = timedOut
      ? `Stage timed out after ${stageTimeoutMs}ms`
      : err instanceof Error
        ? err.message
        : String(err);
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
  } finally {
    clearFlushTimer();
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (args.signal) {
      args.signal.removeEventListener("abort", onParentAbort);
    }
  }

  return currentTicket;
}
