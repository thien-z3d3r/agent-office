import crypto from "node:crypto";
import {
  createInitialOfficeState,
  normalizeRoleModels,
  normalizeRoleRuntimes,
  officeReducer,
  resolveModelForRole,
  type AgentEvent,
  type AgentRoleId,
  type AutonomyLevel,
  type OfficeConfig,
  type OfficeStateSnapshot,
  type PipelineProfile,
  type ProviderId,
  type RiskTier,
  type RoleConfig,
  type RuntimeKind,
  type TaskTableRow,
  type Ticket,
  type TicketSize,
} from "@agent-office/protocol";
import { buildInitialPipelineState } from "../domain/pipeline.ts";
import {
  PROVIDER_METADATA,
  validateRuntimeForProvider,
} from "../domain/providers.ts";
import type { WorkflowLimits } from "../domain/ticket-machine.ts";
import { transitionTicket } from "../domain/ticket-machine.ts";
import type {
  AgentRuntimePort,
  ApprovalCallbackRequest,
  EventStorePort,
  ObsidianPipelinePort,
  WorkspacePort,
} from "../ports/index.ts";
import {
  driveTicket as runTicketWorkflow,
  type StageRunnerContext,
} from "./stage-runner/index.ts";
import { buildStandupSummaryEvent } from "./standup.ts";
import {
  buildSyncedTaskTableRows,
  buildTaskTableForTicket,
  buildUpdatedTaskRow,
} from "./task-table.ts";

export interface SubmitTicketInput {
  title: string;
  description: string;
  size?: TicketSize;
  authorRole?: "fe" | "be";
  mode?: "scripted" | "live";
  autoApproveMerge?: boolean;
  pipelineProfile?: PipelineProfile;
  riskTier?: RiskTier;
  autonomyLevel?: AutonomyLevel;
  syncObsidian?: boolean;
}

function computeNextTicketCounter(tickets: Record<string, Ticket>): number {
  let maxId = 0;
  for (const id of Object.keys(tickets)) {
    const match = id.match(/^T-(\d+)$/);
    if (match?.[1]) {
      const n = Number(match[1]);
      if (Number.isFinite(n) && n > maxId) {
        maxId = n;
      }
    }
  }
  return Math.max(maxId, Object.keys(tickets).length) + 1;
}

export class OfficeOrchestrator {
  private readonly config: OfficeConfig;
  private readonly store: EventStorePort;
  private readonly workspace: WorkspacePort;
  private readonly runtimes: Map<RuntimeKind, AgentRuntimePort>;
  private readonly obsidian: ObsidianPipelinePort | null;
  private readonly subscribers = new Set<(event: AgentEvent) => void>();
  private readonly pendingApprovals = new Map<
    string,
    {
      reqId: string;
      ticketId: string;
      agentId: AgentRoleId;
      resolve: (approved: boolean) => void;
    }
  >();
  private readonly activeTicketControllers = new Map<string, AbortController>();
  private readonly activeTicketPromises = new Map<string, Promise<Ticket>>();
  private readonly slotWaiters: Array<{
    resolve: (acquired: boolean) => void;
    signal: AbortSignal;
    onAbort: () => void;
  }> = [];
  private activeTicketSlots = 0;
  private state: OfficeStateSnapshot;
  private ticketCounter = 1;
  private shuttingDown = false;

  constructor(args: {
    config: OfficeConfig;
    store: EventStorePort;
    workspace: WorkspacePort;
    runtimes: Map<RuntimeKind, AgentRuntimePort>;
    obsidian?: ObsidianPipelinePort | null;
  }) {
    this.config = args.config;
    this.store = args.store;
    this.workspace = args.workspace;
    this.runtimes = args.runtimes;
    this.obsidian = args.obsidian ?? null;

    const initialProvider = args.config.activeProvider;
    const initialRuntime =
      args.config.activeRuntime ??
      PROVIDER_METADATA[initialProvider].defaultRuntime;
    validateRuntimeForProvider(initialProvider, initialRuntime);
    const initialModel =
      typeof args.config.activeModel === "string" &&
      args.config.activeModel.trim().length > 0
        ? args.config.activeModel.trim()
        : null;
    const initialRoleModels = normalizeRoleModels(args.config.roleModels);
    const initialRoleRuntimes = normalizeRoleRuntimes(args.config.roleRuntimes);
    for (const roleRuntime of Object.values(initialRoleRuntimes)) {
      if (roleRuntime) {
        validateRuntimeForProvider(initialProvider, roleRuntime);
      }
    }

    this.state = {
      ...createInitialOfficeState(),
      activeProvider: initialProvider,
      activeRuntime: initialRuntime,
      activeModel: initialModel,
      roleModels: initialRoleModels,
      roleRuntimes: initialRoleRuntimes,
    };

    const existing = this.store.listAll();
    for (const ev of existing) {
      this.state = officeReducer(this.state, ev);
    }
    this.ticketCounter = computeNextTicketCounter(this.state.tickets);
    this.store.markInterruptedRunsOnStartup();
    this.recoverInterruptedStateOnStartup();

    if (
      Object.keys(this.state.tickets).length > 0 &&
      Object.keys(this.state.taskTable).length === 0
    ) {
      for (const ticketId of Object.keys(this.state.tickets)) {
        this.syncTaskTableForTicket(ticketId);
      }
    }
  }

  private recoverInterruptedStateOnStartup(): void {
    const interruptedRuns = this.store.listInterruptedRuns?.() ?? [];
    const interruptedTicketIds = new Set(interruptedRuns.map((r) => r.ticketId));
    for (const ticket of Object.values(this.state.tickets)) {
      if (ticket.stage !== "Done" && ticket.stage !== "Escalated") {
        interruptedTicketIds.add(ticket.id);
      }
    }

    const recoveryEvents: AgentEvent[] = [];
    const now = Date.now();
    for (const req of Object.values(this.state.approvals)) {
      recoveryEvents.push({
        id: crypto.randomUUID(),
        ts: now,
        t: "approval.res",
        reqId: req.reqId,
        approved: false,
        resolvedBy: "director",
        note: "Cancelled after server restart",
      });
    }

    const limits = this.getWorkflowLimits();
    for (const ticketId of interruptedTicketIds) {
      const ticket = this.state.tickets[ticketId];
      if (!ticket || ticket.stage === "Done" || ticket.stage === "Escalated") {
        continue;
      }
      const reason = "Interrupted by server restart";
      const escalated = transitionTicket(
        ticket,
        { type: "AGENT_ERROR", reason },
        limits
      );
      recoveryEvents.push({
        id: crypto.randomUUID(),
        ts: now,
        t: "ticket.upsert",
        ticket: escalated,
      });
      for (const row of Object.values(this.state.taskTable)) {
        if (row.ticketId === ticketId && row.status === "running") {
          recoveryEvents.push({
            id: crypto.randomUUID(),
            ts: now,
            t: "task.row.updated",
            row: {
              ...row,
              status: "failed",
              outputPreview: reason,
              updatedAt: now,
            },
          });
        }
      }
    }

    for (const agent of Object.values(this.state.agents)) {
      if (agent.status !== "idle" && agent.status !== "done" && agent.status !== "error") {
        recoveryEvents.push({
          id: crypto.randomUUID(),
          ts: now,
          t: "agent.status",
          agentId: agent.id,
          runId: `startup-recover-${agent.id}-${now}`,
          status: "error",
          detail: "Recovered from server restart",
        });
      }
    }

    if (recoveryEvents.length > 0) {
      this.emitBatch(recoveryEvents);
    }
  }

  getSnapshot(): OfficeStateSnapshot {
    return this.state;
  }

  getConfig(): OfficeConfig {
    return this.config;
  }

  getObsidianPort(): ObsidianPipelinePort | null {
    return this.obsidian;
  }

  getWorkspace(): WorkspacePort {
    return this.workspace;
  }

  private async acquireConcurrencySlot(signal: AbortSignal): Promise<boolean> {
    if (signal.aborted) return false;
    const limit = Math.max(1, this.config.limits.concurrency.total);
    if (this.activeTicketSlots < limit && this.slotWaiters.length === 0) {
      this.activeTicketSlots++;
      return true;
    }
    return new Promise<boolean>((resolve) => {
      const waiter = {
        resolve,
        signal,
        onAbort: () => {
          const idx = this.slotWaiters.indexOf(waiter);
          if (idx >= 0) {
            this.slotWaiters.splice(idx, 1);
            resolve(false);
          }
        },
      };
      this.slotWaiters.push(waiter);
      signal.addEventListener("abort", waiter.onAbort, { once: true });
    });
  }

  private releaseConcurrencySlot(): void {
    // Transfer slot directly to the next non-aborted waiter without decrementing to prevent oversubscription.
    while (this.slotWaiters.length > 0) {
      const next = this.slotWaiters.shift()!;
      next.signal.removeEventListener("abort", next.onAbort);
      if (!next.signal.aborted) {
        next.resolve(true);
        return;
      }
      next.resolve(false);
    }
    this.activeTicketSlots = Math.max(0, this.activeTicketSlots - 1);
  }

  cancelTicket(ticketId: string): boolean {
    const controller = this.activeTicketControllers.get(ticketId);
    if (!controller) return false;
    controller.abort();
    for (const [reqId, pending] of this.pendingApprovals) {
      if (pending.ticketId === ticketId) {
        this.pendingApprovals.delete(reqId);
        this.emit({
          id: crypto.randomUUID(),
          ts: Date.now(),
          t: "approval.res",
          reqId,
          approved: false,
          resolvedBy: "director",
          note: "Ticket cancelled",
        });
        pending.resolve(false);
      }
    }
    return true;
  }

  async shutdown(timeoutMs: number = 5_000): Promise<void> {
    this.shuttingDown = true;
    for (const controller of this.activeTicketControllers.values()) {
      controller.abort();
    }
    for (const [reqId, pending] of this.pendingApprovals) {
      this.pendingApprovals.delete(reqId);
      this.emit({
        id: crypto.randomUUID(),
        ts: Date.now(),
        t: "approval.res",
        reqId,
        approved: false,
        resolvedBy: "director",
        note: "Server shutting down",
      });
      pending.resolve(false);
    }
    const active = Array.from(this.activeTicketPromises.values());
    if (active.length > 0) {
      await Promise.race([
        Promise.allSettled(active),
        new Promise<void>((resolve) => {
          const t = setTimeout(resolve, timeoutMs);
          t.unref?.();
        }),
      ]);
    }
  }

  async recordCompoundLesson(input: {
    ticketId?: string;
    runId?: string;
    category: string;
    lesson: string;
    syncObsidian?: boolean;
  }): Promise<{ ok: boolean; syncedToObsidian: boolean }> {
    const lesson = input.lesson.trim();
    if (!lesson) {
      return { ok: false, syncedToObsidian: false };
    }
    const category = input.category.trim() || "rule";
    this.emit({
      id: crypto.randomUUID(),
      ts: Date.now(),
      t: "pipeline.lesson",
      ticketId: input.ticketId,
      runId: input.runId,
      category,
      lesson,
    });
    let syncedToObsidian = false;
    if (this.obsidian && input.syncObsidian !== false) {
      try {
        syncedToObsidian = await this.obsidian.appendCompoundLesson({
          lesson,
          category,
          runId: input.runId,
        });
      } catch {
        syncedToObsidian = false;
      }
    }
    return { ok: true, syncedToObsidian };
  }

  setActiveProvider(
    provider: ProviderId,
    runtime?: RuntimeKind,
    model?: string | null,
    roleModels?: Partial<Record<AgentRoleId, string | null>>,
    roleRuntimes?: Partial<Record<AgentRoleId, RuntimeKind | null>>
  ): AgentEvent {
    const providerChanged = provider !== this.state.activeProvider;
    const resolvedRuntime =
      runtime ??
      (providerChanged
        ? PROVIDER_METADATA[provider].defaultRuntime
        : this.state.activeRuntime);
    validateRuntimeForProvider(provider, resolvedRuntime);
    const normalizedModel =
      model !== undefined
        ? typeof model === "string" && model.trim().length > 0
          ? model.trim()
          : null
        : providerChanged
          ? null
          : this.state.activeModel ?? null;
    const nextRoleModels =
      roleModels !== undefined
        ? normalizeRoleModels(roleModels)
        : providerChanged
          ? {}
          : this.state.roleModels;
    const nextRoleRuntimes =
      roleRuntimes !== undefined
        ? normalizeRoleRuntimes(roleRuntimes)
        : providerChanged
          ? {}
          : this.state.roleRuntimes;
    for (const overrideRt of Object.values(nextRoleRuntimes)) {
      if (overrideRt) {
        validateRuntimeForProvider(provider, overrideRt);
      }
    }
    const ev: AgentEvent = {
      id: crypto.randomUUID(),
      ts: Date.now(),
      t: "provider.changed",
      provider,
      runtime: resolvedRuntime,
      model: normalizedModel,
      roleModels: nextRoleModels,
      roleRuntimes: nextRoleRuntimes,
    };
    this.emit(ev);
    for (const ticket of Object.values(this.state.tickets)) {
      if (ticket.stage === "Done" || ticket.stage === "Escalated") continue;
      this.syncTaskTableForTicket(ticket.id);
    }
    return ev;
  }

  setModelConfig(input: {
    model?: string | null;
    roleModels?: Partial<Record<AgentRoleId, string | null>>;
    roleRuntimes?: Partial<Record<AgentRoleId, RuntimeKind | null>>;
    resetRoles?: boolean;
  }): AgentEvent {
    const nextModel =
      input.model === undefined
        ? this.state.activeModel
        : typeof input.model === "string" && input.model.trim().length > 0
          ? input.model.trim()
          : null;

    let nextRoleModels: Partial<Record<AgentRoleId, string>>;
    if (input.resetRoles) {
      nextRoleModels = {};
    } else if (input.roleModels !== undefined) {
      nextRoleModels = normalizeRoleModels({
        ...this.state.roleModels,
        ...input.roleModels,
      });
    } else {
      nextRoleModels = this.state.roleModels;
    }

    let nextRoleRuntimes: Partial<Record<AgentRoleId, RuntimeKind>>;
    if (input.resetRoles) {
      nextRoleRuntimes = {};
    } else if (input.roleRuntimes !== undefined) {
      nextRoleRuntimes = normalizeRoleRuntimes({
        ...this.state.roleRuntimes,
        ...input.roleRuntimes,
      });
    } else {
      nextRoleRuntimes = this.state.roleRuntimes;
    }

    return this.setActiveProvider(
      this.state.activeProvider,
      this.state.activeRuntime,
      nextModel,
      nextRoleModels,
      nextRoleRuntimes
    );
  }

  buildTaskTableForTicket(ticket: Ticket): TaskTableRow[] {
    return buildTaskTableForTicket(
      ticket,
      this.state.activeProvider,
      this.state.activeModel,
      this.state.roleModels
    );
  }

  syncTaskTableForTicket(ticketId: string): void {
    const ticket = this.state.tickets[ticketId];
    if (!ticket) return;
    const rows = buildSyncedTaskTableRows(
      ticket,
      this.state.activeProvider,
      this.state.taskTable,
      this.state.activeModel,
      this.state.roleModels
    );
    this.emit({
      id: crypto.randomUUID(),
      ts: Date.now(),
      t: "task.table.set",
      ticketId,
      rows,
    });
  }

  private updateTaskRow(
    ticketId: string,
    role: AgentRoleId,
    status: TaskTableRow["status"],
    outputPreview?: string,
    providerOverride?: ProviderId
  ): void {
    const effectiveProvider = providerOverride ?? this.state.activeProvider;
    const resolvedModel = resolveModelForRole({
      provider: effectiveProvider,
      roleId: role,
      activeModel: this.state.activeModel,
      roleModels: this.state.roleModels,
    });
    const updated = buildUpdatedTaskRow(
      this.state.taskTable,
      ticketId,
      role,
      effectiveProvider,
      status,
      outputPreview,
      resolvedModel
    );
    if (!updated) return;
    this.emit({
      id: crypto.randomUUID(),
      ts: Date.now(),
      t: "task.row.updated",
      row: updated,
    });
  }

  subscribe(listener: (event: AgentEvent) => void): () => void {
    this.subscribers.add(listener);
    return () => {
      this.subscribers.delete(listener);
    };
  }

  private bumpTicketCounterFromEvent(event: AgentEvent): void {
    if (event.t === "ticket.upsert") {
      const next = computeNextTicketCounter(this.state.tickets);
      if (next > this.ticketCounter) {
        this.ticketCounter = next;
      }
    }
  }

  emit(event: AgentEvent): void {
    if (this.shuttingDown) {
      this.state = officeReducer(this.state, event);
      return;
    }
    this.store.append(event);
    this.state = officeReducer(this.state, event);
    this.bumpTicketCounterFromEvent(event);
    for (const sub of this.subscribers) {
      sub(event);
    }
  }

  emitBatch(events: readonly AgentEvent[]): void {
    if (events.length === 0) return;
    if (this.shuttingDown) {
      for (const ev of events) {
        this.state = officeReducer(this.state, ev);
      }
      return;
    }
    if (this.store.appendBatch) {
      this.store.appendBatch(events);
    } else {
      for (const ev of events) {
        this.store.append(ev);
      }
    }
    for (const ev of events) {
      this.state = officeReducer(this.state, ev);
      this.bumpTicketCounterFromEvent(ev);
      for (const sub of this.subscribers) {
        sub(ev);
      }
    }
  }

  private getRole(roleId: AgentRoleId): RoleConfig {
    const found = this.config.roles.find((r) => r.id === roleId);
    if (!found) {
      throw new Error(`Role "${roleId}" not found in office.config.yaml`);
    }
    return found;
  }

  private getWorkflowLimits(): WorkflowLimits {
    return {
      reviewRounds: this.config.limits.reviewRounds,
      qaBounces: this.config.limits.qaBounces,
      ticketUsd: this.config.limits.ticketUsd,
    };
  }

  private createStageRunnerContext(): StageRunnerContext {
    return {
      config: this.config,
      store: this.store,
      workspace: this.workspace,
      runtimes: this.runtimes,
      obsidian: this.obsidian ?? undefined,
      getSnapshot: () => this.state,
      emit: (event) => this.emit(event),
      getRole: (roleId) => this.getRole(roleId),
      getWorkflowLimits: () => this.getWorkflowLimits(),
      updateTaskRow: (ticketId, role, status, outputPreview, providerOverride) =>
        this.updateTaskRow(ticketId, role, status, outputPreview, providerOverride),
      requestApproval: (agentId, runId, ticketId, req, signal) =>
        this.requestApproval(agentId, runId, ticketId, req, signal),
    };
  }

  requestApproval(
    agentId: AgentRoleId,
    runId: string,
    ticketId: string,
    req: ApprovalCallbackRequest,
    signal?: AbortSignal
  ): Promise<boolean> {
    if (signal?.aborted) {
      return Promise.resolve(false);
    }
    const reqId = `apr-${crypto.randomUUID().slice(0, 8)}`;
    return new Promise<boolean>((resolve) => {
      const cleanupAbort = () => {
        signal?.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        if (this.pendingApprovals.delete(reqId)) {
          this.emit({
            id: crypto.randomUUID(),
            ts: Date.now(),
            t: "approval.res",
            reqId,
            approved: false,
            resolvedBy: "director",
            note: "Approval timed out or stage aborted",
          });
          resolve(false);
        }
      };
      this.pendingApprovals.set(reqId, {
        reqId,
        ticketId,
        agentId,
        resolve: (approved) => {
          cleanupAbort();
          resolve(approved);
        },
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      this.emit({
        id: crypto.randomUUID(),
        ts: Date.now(),
        t: "approval.req",
        reqId,
        agentId,
        runId,
        ticketId,
        kind: req.kind,
        action: req.action,
        risk: req.risk,
        reason: req.reason,
      });
    });
  }

  resolveApproval(reqId: string, approved: boolean, note?: string): boolean {
    const pending = this.pendingApprovals.get(reqId);
    const existing = this.state.approvals[reqId];
    if (!pending && !existing) return false;
    if (pending) {
      this.pendingApprovals.delete(reqId);
    }
    this.emit({
      id: crypto.randomUUID(),
      ts: Date.now(),
      t: "approval.res",
      reqId,
      approved,
      resolvedBy: "director",
      note,
    });
    if (pending) {
      pending.resolve(approved);
    } else if (existing) {
      // Fixture or replayed approval without an active coroutine: settle agent cleanly.
      this.emit({
        id: crypto.randomUUID(),
        ts: Date.now(),
        t: "agent.status",
        agentId: existing.agentId,
        runId: existing.runId,
        ticketId: existing.ticketId,
        status: approved ? "done" : "error",
        detail: approved
          ? `Approved by Director: ${existing.action}`
          : `Denied by Director: ${existing.action}`,
      });
    }
    return true;
  }

  triggerStandup(): AgentEvent {
    const ev = buildStandupSummaryEvent(this.state.tickets);
    this.emit(ev);
    return ev;
  }

  async submitTicket(
    input: SubmitTicketInput
  ): Promise<{ ticket: Ticket; completion: Promise<Ticket> }> {
    const id = `T-${this.ticketCounter++}`;
    const now = Date.now();
    const size: TicketSize = input.size ?? "S";
    const authorRole: "fe" | "be" = input.authorRole ?? "fe";
    const mode = input.mode ?? "scripted";
    const pipelineProfile: PipelineProfile =
      input.pipelineProfile ?? "full-cloud-agent";

    let ticket: Ticket = {
      id,
      title: input.title,
      description: input.description,
      size,
      stage: "Triage",
      assignee: "em",
      authorRole,
      reviewRounds: 0,
      qaBounces: 0,
      spentUsd: 0,
      pipelineProfile,
      riskTier: input.riskTier,
      autonomyLevel: input.autonomyLevel,
      comments: [],
      createdAt: now,
      updatedAt: now,
    };

    const initialPipeline = buildInitialPipelineState(ticket, {
      profile: pipelineProfile,
      riskTier: input.riskTier,
      autonomyLevel: input.autonomyLevel,
      ticketBudgetUsd: this.config.limits.ticketUsd,
      now,
    });

    const shouldSyncObsidian =
      Boolean(this.obsidian) &&
      (input.syncObsidian === true ||
        (input.syncObsidian !== false &&
          mode === "live" &&
          this.config.obsidian?.autoSync !== false));

    if (shouldSyncObsidian && this.obsidian) {
      try {
        const primaryModel = resolveModelForRole({
          provider: this.state.activeProvider,
          roleId: authorRole,
          activeModel: this.state.activeModel,
          roleModels: this.state.roleModels,
        });
        const created = await this.obsidian.createRunNote({
          title: ticket.title,
          ticketId: ticket.id,
          profile: initialPipeline.profile,
          goal: ticket.description || ticket.title,
          riskTier: initialPipeline.riskTier,
          autonomyLevel: initialPipeline.autonomyLevel,
          modelPrimary: primaryModel,
          budgetCapUsd: this.config.limits.ticketUsd,
        });
        if (created) {
          initialPipeline.obsidianRunId = created.runId;
          initialPipeline.obsidianRunPath = created.filePath;
          ticket = {
            ...ticket,
            riskTier: initialPipeline.riskTier,
            autonomyLevel: initialPipeline.autonomyLevel,
            obsidianRunId: created.runId,
          };
        }
      } catch {
        // Obsidian vault errors should not block ticket submission.
      }
    } else {
      ticket = {
        ...ticket,
        riskTier: initialPipeline.riskTier,
        autonomyLevel: initialPipeline.autonomyLevel,
      };
    }

    const rows = this.buildTaskTableForTicket(ticket);
    this.emitBatch([
      {
        id: crypto.randomUUID(),
        ts: now,
        t: "ticket.upsert",
        ticket,
      },
      {
        id: crypto.randomUUID(),
        ts: now,
        t: "pipeline.upsert",
        pipeline: initialPipeline,
      },
      {
        id: crypto.randomUUID(),
        ts: now,
        t: "task.table.set",
        ticketId: ticket.id,
        rows,
      },
    ]);

    const completion = this.driveTicket(
      ticket.id,
      mode,
      input.autoApproveMerge ?? false
    );
    return { ticket, completion };
  }

  driveTicket(
    ticketId: string,
    mode: "scripted" | "live" = "scripted",
    autoApproveMerge: boolean = false
  ): Promise<Ticket> {
    const existingPromise = this.activeTicketPromises.get(ticketId);
    if (existingPromise) {
      return existingPromise;
    }
    const controller = new AbortController();
    this.activeTicketControllers.set(ticketId, controller);
    let runPromise!: Promise<Ticket>;
    runPromise = (async () => {
      let acquired = false;
      try {
        acquired = await this.acquireConcurrencySlot(controller.signal);
        return await runTicketWorkflow(
          this.createStageRunnerContext(),
          ticketId,
          mode,
          autoApproveMerge,
          controller.signal
        );
      } finally {
        if (this.activeTicketControllers.get(ticketId) === controller) {
          this.activeTicketControllers.delete(ticketId);
        }
        if (this.activeTicketPromises.get(ticketId) === runPromise) {
          this.activeTicketPromises.delete(ticketId);
        }
        if (acquired) {
          this.releaseConcurrencySlot();
        }
      }
    })();
    this.activeTicketPromises.set(ticketId, runPromise);
    return runPromise;
  }
}
