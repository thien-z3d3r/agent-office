import crypto from "node:crypto";
import {
  createInitialOfficeState,
  normalizeRoleModels,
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
  private readonly slotWaiters: Array<{
    resolve: (acquired: boolean) => void;
    signal: AbortSignal;
    onAbort: () => void;
  }> = [];
  private activeTicketSlots = 0;
  private state: OfficeStateSnapshot;
  private ticketCounter = 1;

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

    this.state = {
      ...createInitialOfficeState(),
      activeProvider: initialProvider,
      activeRuntime: initialRuntime,
      activeModel: initialModel,
      roleModels: initialRoleModels,
    };

    const existing = this.store.listAll();
    for (const ev of existing) {
      this.state = officeReducer(this.state, ev);
    }
    this.ticketCounter = computeNextTicketCounter(this.state.tickets);
    this.store.markInterruptedRunsOnStartup();

    if (
      Object.keys(this.state.tickets).length > 0 &&
      Object.keys(this.state.taskTable).length === 0
    ) {
      for (const ticketId of Object.keys(this.state.tickets)) {
        this.syncTaskTableForTicket(ticketId);
      }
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
        pending.resolve(false);
      }
    }
    return true;
  }

  shutdown(): void {
    for (const controller of this.activeTicketControllers.values()) {
      controller.abort();
    }
    for (const pending of this.pendingApprovals.values()) {
      pending.resolve(false);
    }
    this.pendingApprovals.clear();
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
    roleModels?: Partial<Record<AgentRoleId, string | null>>
  ): AgentEvent {
    const resolvedRuntime =
      runtime ?? PROVIDER_METADATA[provider].defaultRuntime;
    validateRuntimeForProvider(provider, resolvedRuntime);
    const providerChanged = provider !== this.state.activeProvider;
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
    const ev: AgentEvent = {
      id: crypto.randomUUID(),
      ts: Date.now(),
      t: "provider.changed",
      provider,
      runtime: resolvedRuntime,
      model: normalizedModel,
      roleModels: nextRoleModels,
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

    return this.setActiveProvider(
      this.state.activeProvider,
      this.state.activeRuntime,
      nextModel,
      nextRoleModels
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
    outputPreview?: string
  ): void {
    const resolvedModel = resolveModelForRole({
      provider: this.state.activeProvider,
      roleId: role,
      activeModel: this.state.activeModel,
      roleModels: this.state.roleModels,
    });
    const updated = buildUpdatedTaskRow(
      this.state.taskTable,
      ticketId,
      role,
      this.state.activeProvider,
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

  emit(event: AgentEvent): void {
    this.store.append(event);
    this.state = officeReducer(this.state, event);
    for (const sub of this.subscribers) {
      sub(event);
    }
  }

  emitBatch(events: readonly AgentEvent[]): void {
    if (events.length === 0) return;
    if (this.store.appendBatch) {
      this.store.appendBatch(events);
    } else {
      for (const ev of events) {
        this.store.append(ev);
      }
    }
    for (const ev of events) {
      this.state = officeReducer(this.state, ev);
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
      updateTaskRow: (ticketId, role, status, outputPreview) =>
        this.updateTaskRow(ticketId, role, status, outputPreview),
      requestApproval: (agentId, runId, ticketId, req) =>
        this.requestApproval(agentId, runId, ticketId, req),
    };
  }

  requestApproval(
    agentId: AgentRoleId,
    runId: string,
    ticketId: string,
    req: ApprovalCallbackRequest
  ): Promise<boolean> {
    const reqId = `apr-${crypto.randomUUID().slice(0, 8)}`;
    return new Promise<boolean>((resolve) => {
      this.pendingApprovals.set(reqId, {
        reqId,
        ticketId,
        agentId,
        resolve,
      });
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

  async driveTicket(
    ticketId: string,
    mode: "scripted" | "live" = "scripted",
    autoApproveMerge: boolean = false
  ): Promise<Ticket> {
    const controller = new AbortController();
    this.activeTicketControllers.set(ticketId, controller);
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
      this.activeTicketControllers.delete(ticketId);
      if (acquired) {
        this.releaseConcurrencySlot();
      }
    }
  }
}
