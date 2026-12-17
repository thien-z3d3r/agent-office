import {
  ALL_PIPELINE_STAGE_IDS,
  ALL_PROVIDER_IDS,
  ALL_ROLE_IDS,
  PROVIDER_DEFAULT_MODELS,
} from "./constants/index.ts";
import type {
  AgentRoleId,
  AgentStatus,
  CompoundLessonEntry,
  ModelCatalogEntry,
  ModelTier,
  PipelineRunState,
  ProviderId,
  RuntimeKind,
  TaskTableRow,
  Ticket,
} from "./schemas/index.ts";

export {
  ALL_PIPELINE_STAGE_IDS,
  ALL_PROVIDER_IDS,
  ALL_ROLE_IDS,
  PROVIDER_DEFAULT_MODELS,
};

export interface AgentLiveState {
  id: AgentRoleId;
  status: AgentStatus;
  detail: string;
  currentTicketId: string | null;
  targetZone: string | null;
  streamBuffer: string;
  activeTool: { callId: string; tool: string; summary: string } | null;
  inTok: number;
  outTok: number;
  costUsd: number;
  subAgentId?: string | null;
  model?: string | null;
}

export interface PendingApproval {
  reqId: string;
  agentId: AgentRoleId;
  runId: string;
  ticketId: string;
  kind: "command" | "merge" | "escalation" | "file_write";
  action: string;
  risk: "low" | "medium" | "high";
  reason: string;
  ts: number;
}

export interface OfficeStateSnapshot {
  activeProvider: ProviderId;
  activeRuntime: RuntimeKind;
  activeModel: string | null;
  roleModels: Partial<Record<AgentRoleId, string>>;
  roleRuntimes: Partial<Record<AgentRoleId, RuntimeKind>>;
  agents: Record<AgentRoleId, AgentLiveState>;
  tickets: Record<string, Ticket>;
  taskTable: Record<string, TaskTableRow>;
  pipelines: Record<string, PipelineRunState>;
  compoundLessons: CompoundLessonEntry[];
  approvals: Record<string, PendingApproval>;
  lastStandup: { summary: string; ts: number; activeTickets: number } | null;
  totalCostUsd: number;
  eventCount: number;
}

export function normalizeRoleModels(
  input?: Partial<Record<AgentRoleId, string | null>> | null
): Partial<Record<AgentRoleId, string>> {
  const normalized: Partial<Record<AgentRoleId, string>> = {};
  if (!input) {
    return normalized;
  }
  for (const roleId of ALL_ROLE_IDS) {
    const raw = input[roleId];
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed.length > 0) {
        normalized[roleId] = trimmed;
      }
    }
  }
  return normalized;
}

export function normalizeRoleRuntimes(
  input?: Partial<Record<AgentRoleId, RuntimeKind | null>> | null
): Partial<Record<AgentRoleId, RuntimeKind>> {
  const normalized: Partial<Record<AgentRoleId, RuntimeKind>> = {};
  if (!input) {
    return normalized;
  }
  for (const roleId of ALL_ROLE_IDS) {
    const raw = input[roleId];
    if (raw) {
      normalized[roleId] = raw;
    }
  }
  return normalized;
}

export function resolveRuntimeForRole(args: {
  roleId: AgentRoleId;
  activeRuntime: RuntimeKind;
  roleRuntimes?: Partial<Record<AgentRoleId, RuntimeKind | null>> | null;
}): RuntimeKind {
  return args.roleRuntimes?.[args.roleId] ?? args.activeRuntime;
}

function resolveTierAliasFromCatalog(
  value: string,
  catalogModels?: readonly ModelCatalogEntry[]
): string | null {
  if (!value.startsWith("auto:") || !catalogModels?.length) {
    return null;
  }
  const tier = value.slice(5) as ModelTier;
  const availableMatch = catalogModels.find(
    (m) => m.available && m.tier === tier
  );
  if (availableMatch) return availableMatch.id;
  const anyAvailable = catalogModels.find((m) => m.available);
  return anyAvailable?.id ?? null;
}

export function resolveModelForRole(args: {
  provider: ProviderId;
  roleId: AgentRoleId;
  activeModel?: string | null;
  roleModels?: Partial<Record<AgentRoleId, string | null>> | null;
  defaultModel?: string | null;
  catalogModels?: readonly ModelCatalogEntry[];
}): string {
  const explicitDefault = args.defaultModel?.trim();
  const fallback = explicitDefault || PROVIDER_DEFAULT_MODELS[args.provider];
  const roleOverride = args.roleModels?.[args.roleId]?.trim();
  if (roleOverride) {
    if (roleOverride.startsWith("auto:")) {
      return (
        resolveTierAliasFromCatalog(roleOverride, args.catalogModels) ??
        (args.catalogModels ? fallback : roleOverride)
      );
    }
    return roleOverride;
  }
  const activeOverride = args.activeModel?.trim();
  if (activeOverride) {
    if (activeOverride.startsWith("auto:")) {
      return (
        resolveTierAliasFromCatalog(activeOverride, args.catalogModels) ??
        (args.catalogModels ? fallback : activeOverride)
      );
    }
    return activeOverride;
  }
  return fallback;
}

export function createInitialOfficeState(): OfficeStateSnapshot {
  const agents = {} as Record<AgentRoleId, AgentLiveState>;
  for (const id of ALL_ROLE_IDS) {
    agents[id] = {
      id,
      status: "idle",
      detail: "Ready at workstation",
      currentTicketId: null,
      targetZone: null,
      streamBuffer: "",
      activeTool: null,
      inTok: 0,
      outTok: 0,
      costUsd: 0,
      subAgentId: null,
      model: null,
    };
  }
  return {
    activeProvider: "antigravity",
    activeRuntime: "default-harness",
    activeModel: null,
    roleModels: {},
    roleRuntimes: {},
    agents,
    tickets: {},
    taskTable: {},
    pipelines: {},
    compoundLessons: [],
    approvals: {},
    lastStandup: null,
    totalCostUsd: 0,
    eventCount: 0,
  };
}
