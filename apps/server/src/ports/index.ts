import type {
  AgentEvent,
  AgentRoleId,
  AutonomyLevel,
  PipelineProfile,
  ProviderId,
  QaVerdict,
  RiskTier,
  RoleConfig,
  RuntimeKind,
  Ticket,
} from "@agent-office/protocol";

export interface ApprovalCallbackRequest {
  kind: "command" | "merge" | "escalation";
  action: string;
  risk: "low" | "medium" | "high";
  reason: string;
}

export interface AgentRunRequest {
  runId: string;
  ticket: Ticket;
  role: RoleConfig;
  provider: ProviderId;
  runtime?: RuntimeKind;
  model?: string;
  prompt: string;
  worktreePath: string;
  signal: AbortSignal;
  requestApproval: (req: ApprovalCallbackRequest) => Promise<boolean>;
  askColleague?: (targetRole: AgentRoleId, question: string) => Promise<string>;
}

export interface AgentRuntimePort {
  readonly kind: RuntimeKind;
  run(req: AgentRunRequest): AsyncIterable<AgentEvent>;
}

export interface EventStorePort {
  append(event: AgentEvent): void;
  listAll(limit?: number): AgentEvent[];
  saveTicket(ticket: Ticket): void;
  getTicket(id: string): Ticket | null;
  listTickets(): Ticket[];
  saveStageRun(run: {
    runId: string;
    ticketId: string;
    roleId: AgentRoleId;
    stage: string;
    status: "running" | "completed" | "failed" | "interrupted";
    startedAt: number;
    endedAt?: number;
  }): void;
  markInterruptedRunsOnStartup(): number;
}

export interface WorkspaceSummary {
  files: string[];
  statusShort: string[];
  diffStat?: string;
  scripts: Record<string, string>;
  referencedFiles?: Array<{ path: string; content: string }>;
}

export interface WorkspacePort {
  ensureWorktree(
    ticketId: string,
    roleId: AgentRoleId
  ): Promise<{ worktreePath: string; branch: string }>;
  getDiff(worktreePath: string): Promise<string>;
  getWorkspaceSummary?(
    worktreePath: string,
    hintText?: string
  ): Promise<WorkspaceSummary>;
  mergeBranchToMain(branch: string, commitMessage: string): Promise<string>;
  runShellCommand(
    worktreePath: string,
    command: string,
    timeoutMs?: number
  ): Promise<{ exitCode: number; stdout: string; stderr: string }>;
}

export interface SecretStorePort {
  setSecret(keyName: string, plaintext: string): void;
  getSecret(keyName: string): string | null;
  listConfiguredKeys(): Record<string, boolean>;
}

export interface ModelDiscoveryResult {
  source: "curated" | "live";
  discoveredIds: string[];
  discoveredAt: string;
}

export interface ModelDiscoveryPort {
  discoverModels(
    provider: ProviderId,
    options?: { forceRefresh?: boolean }
  ): Promise<ModelDiscoveryResult>;
  clearCache(provider?: ProviderId): void;
}

export interface ObsidianRunSummary {
  runId: string;
  title: string;
  file: string;
  profile: PipelineProfile;
  status: string;
  riskTier: string;
  autonomyLevel: string;
  modelPrimary: string;
  tokensTotal: number;
  cacheHitPct: number;
  smartZoneOk: boolean;
  costUsd: number;
  qaVerdict: string;
  updated: string;
}

export interface ObsidianVaultKpis {
  totalRuns: number;
  cloudRuns: number;
  localRuns: number;
  firstPassQaRatePct: number;
  cloudAvgCacheHitPct: number;
  localOffloadRatioPct: number;
  smartZoneCompliancePct: number;
  totalCostUsd: number;
}

export interface ObsidianCompoundLesson {
  date: string;
  category: string;
  runId?: string;
  lesson: string;
}

export interface ObsidianCanvasNode {
  id: string;
  type: string;
  summary: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
}

export interface ObsidianCanvasEdge {
  id: string;
  fromNode: string;
  toNode: string;
  label?: string;
}

export interface ObsidianCanvasGraph {
  name: string;
  path: string;
  nodes: ObsidianCanvasNode[];
  edges: ObsidianCanvasEdge[];
}

export interface ObsidianVaultStatus {
  connected: boolean;
  workflowDir: string;
  workflowVersion: string;
  canvasCount: number;
  moduleCount: number;
  kpis: ObsidianVaultKpis;
  recentRuns: ObsidianRunSummary[];
  recentLessons: ObsidianCompoundLesson[];
}

export interface CreateObsidianRunInput {
  title: string;
  ticketId: string;
  profile: PipelineProfile;
  goal: string;
  riskTier: RiskTier;
  autonomyLevel: AutonomyLevel;
  modelPrimary: string;
  budgetCapUsd: number;
  gitCheckpoint?: string;
}

export interface UpdateObsidianRunInput {
  status?: string;
  tokensInput?: number;
  tokensCached?: number;
  tokensOutput?: number;
  cacheHitPct?: number;
  costUsd?: number;
  durationMin?: number;
  retries?: number;
  qaVerdict?: QaVerdict;
  smartZoneOk?: boolean;
}

export interface ObsidianPipelinePort {
  getVaultStatus(): Promise<ObsidianVaultStatus>;
  getPipelineCanvas(profile?: "cloud" | "local"): Promise<ObsidianCanvasGraph | null>;
  createRunNote(
    input: CreateObsidianRunInput
  ): Promise<{ runId: string; filePath: string } | null>;
  updateRunNote(
    runId: string,
    updates: UpdateObsidianRunInput,
    appendMarkdown?: string
  ): Promise<boolean>;
  appendCompoundLesson(input: {
    lesson: string;
    category: string;
    runId?: string;
  }): Promise<boolean>;
}
