import type {
  AgentEvent,
  AgentRoleId,
  AutonomyLevel,
  CompoundLessonEntry,
  ModelsCatalogResponse,
  OfficeStateSnapshot,
  PipelineProfile,
  PipelineRunState,
  ProviderId,
  ProviderModelCatalog,
  RiskTier,
  RoleConfig,
  RuntimeKind,
  TicketSize,
} from "@agent-office/protocol";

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

export interface PipelineStatusResponse {
  vault: ObsidianVaultStatus;
  pipelines: Record<string, PipelineRunState>;
  compoundLessons: CompoundLessonEntry[];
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

export interface JcodeAuthInfo {
  provider: string;
  status: string;
  authKind: string;
  detail: string;
}

export interface OfficeSettingsResponse {
  activeProvider?: ProviderId;
  activeRuntime?: RuntimeKind;
  activeModel?: string | null;
  roleModels?: Partial<Record<AgentRoleId, string>>;
  configuredKeys: Record<string, boolean>;
  jcodeAuth: Record<string, JcodeAuthInfo>;
}

export interface SubmitTicketInput {
  title: string;
  description: string;
  size: TicketSize;
  authorRole: "fe" | "be";
  mode: "scripted" | "live";
  pipelineProfile?: PipelineProfile;
  riskTier?: RiskTier;
  autonomyLevel?: AutonomyLevel;
  syncObsidian?: boolean;
}

export type FixtureName =
  | "s-ticket"
  | "l-ticket-handoff"
  | "escalation"
  | "full-ai-pipeline";

async function readApiError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body?.error === "string" && body.error.trim().length > 0) {
      return body.error;
    }
  } catch {
  }
  return `Request failed (${res.status}${res.statusText ? ` ${res.statusText}` : ""})`;
}

async function ensureOk(res: Response): Promise<Response> {
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return res;
}

export async function fetchOfficeSettings(): Promise<OfficeSettingsResponse> {
  const res = await ensureOk(await fetch("/api/settings"));
  const data = (await res.json()) as Partial<OfficeSettingsResponse>;
  return {
    activeProvider: data.activeProvider,
    activeRuntime: data.activeRuntime,
    activeModel: data.activeModel ?? null,
    roleModels: data.roleModels ?? {},
    configuredKeys: data.configuredKeys ?? {},
    jcodeAuth: data.jcodeAuth ?? {},
  };
}

export async function fetchAllProviderModels(
  refresh = false
): Promise<ModelsCatalogResponse> {
  const res = await ensureOk(
    await fetch(`/api/models${refresh ? "?refresh=1" : ""}`)
  );
  return (await res.json()) as ModelsCatalogResponse;
}

export async function fetchProviderModels(
  providerId: ProviderId,
  refresh = false
): Promise<ProviderModelCatalog> {
  const res = await ensureOk(
    await fetch(
      `/api/providers/${encodeURIComponent(providerId)}/models${
        refresh ? "?refresh=1" : ""
      }`
    )
  );
  return (await res.json()) as ProviderModelCatalog;
}

export async function postSecretKey(keyName: string, value: string): Promise<void> {
  await ensureOk(
    await fetch("/api/settings/secrets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ keyName, value }),
    })
  );
}

export async function postTicket(input: SubmitTicketInput): Promise<string | null> {
  const res = await ensureOk(
    await fetch("/api/tickets", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    })
  );
  const data = (await res.json()) as { ticket?: { id?: string } };
  return typeof data.ticket?.id === "string" ? data.ticket.id : null;
}

export async function postApproval(reqId: string, approved: boolean): Promise<void> {
  await ensureOk(
    await fetch(`/api/approvals/${encodeURIComponent(reqId)}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ approved }),
    })
  );
}

export async function postStandup(): Promise<void> {
  await ensureOk(await fetch("/api/standup", { method: "POST" }));
}

export async function postFixture(name: FixtureName): Promise<void> {
  await ensureOk(await fetch(`/api/fixtures/${name}`, { method: "POST" }));
}

export async function fetchPipelineStatus(): Promise<PipelineStatusResponse> {
  const res = await ensureOk(await fetch("/api/pipeline/status"));
  return (await res.json()) as PipelineStatusResponse;
}

export async function fetchPipelineCanvas(
  profile: "cloud" | "local" = "cloud"
): Promise<{
  connected: boolean;
  profile: "cloud" | "local";
  canvas: ObsidianCanvasGraph | null;
}> {
  const res = await ensureOk(
    await fetch(`/api/pipeline/canvas?profile=${profile}`)
  );
  return (await res.json()) as {
    connected: boolean;
    profile: "cloud" | "local";
    canvas: ObsidianCanvasGraph | null;
  };
}

export async function postCompoundLesson(input: {
  ticketId?: string;
  runId?: string;
  category: string;
  lesson: string;
}): Promise<{ ok: boolean; syncedToObsidian: boolean }> {
  const res = await ensureOk(
    await fetch("/api/pipeline/lessons", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    })
  );
  return (await res.json()) as { ok: boolean; syncedToObsidian: boolean };
}

export type ProviderChangedEvent = Extract<
  AgentEvent,
  { t: "provider.changed" }
>;

export async function postActiveProvider(
  provider: ProviderId,
  runtime?: RuntimeKind,
  model?: string | null,
  roleModels?: Partial<Record<AgentRoleId, string | null>>
): Promise<ProviderChangedEvent | null> {
  const body: {
    provider: ProviderId;
    runtime?: RuntimeKind;
    model?: string | null;
    roleModels?: Partial<Record<AgentRoleId, string | null>>;
  } = { provider };
  if (runtime !== undefined) body.runtime = runtime;
  if (model !== undefined) body.model = model;
  if (roleModels !== undefined) body.roleModels = roleModels;
  const res = await ensureOk(
    await fetch("/api/provider", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  );
  try {
    const data = (await res.json()) as { event?: unknown };
    const ev = data?.event as Partial<ProviderChangedEvent> | undefined;
    if (ev && ev.t === "provider.changed" && ev.provider && ev.runtime) {
      return ev as ProviderChangedEvent;
    }
  } catch {
  }
  return null;
}

export async function postProviderModels(input: {
  model?: string | null;
  roleModels?: Partial<Record<AgentRoleId, string | null>>;
  resetRoles?: boolean;
}): Promise<{
  activeModel: string | null;
  roleModels: Partial<Record<AgentRoleId, string>>;
  event: ProviderChangedEvent | null;
}> {
  const res = await ensureOk(
    await fetch("/api/provider/models", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    })
  );
  const data = (await res.json()) as {
    activeModel?: string | null;
    roleModels?: Partial<Record<AgentRoleId, string>>;
    event?: Partial<ProviderChangedEvent>;
  };
  const ev = data.event;
  const validEvent =
    ev && ev.t === "provider.changed" && ev.provider && ev.runtime
      ? (ev as ProviderChangedEvent)
      : null;
  return {
    activeModel: data.activeModel ?? null,
    roleModels: data.roleModels ?? {},
    event: validEvent,
  };
}

type ServerMessage =
  | { type: "snapshot"; state: OfficeStateSnapshot; roles?: RoleConfig[] }
  | { type: "event"; event: AgentEvent };

function parseServerMessage(raw: unknown): ServerMessage | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ServerMessage> | null;
    if (!parsed || typeof parsed !== "object") return null;
    if (parsed.type === "snapshot" && parsed.state && typeof parsed.state === "object") {
      return parsed as ServerMessage;
    }
    if (parsed.type === "event" && parsed.event && typeof parsed.event === "object") {
      return parsed as ServerMessage;
    }
  } catch {
  }
  return null;
}

export interface SocketHandlers {
  onOpen: () => void;
  onClose: () => void;
  onSnapshot: (state: OfficeStateSnapshot, roles?: RoleConfig[]) => void;
  onEvent: (event: AgentEvent) => void;
}

const WS_BASE_RECONNECT_MS = 1000;
const WS_MAX_RECONNECT_MS = 15_000;

export function connectOfficeSocket(handlers: SocketHandlers): () => void {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  const wsUrl = `${protocol}//${window.location.host}/ws`;
  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let attempt = 0;

  const scheduleReconnect = () => {
    if (closed || reconnectTimer !== null) return;
    const exp = Math.min(WS_MAX_RECONNECT_MS, WS_BASE_RECONNECT_MS * 2 ** attempt);
    attempt = Math.min(attempt + 1, 6);
    const jittered = Math.round(exp * (0.85 + Math.random() * 0.3));
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      connect();
    }, jittered);
  };

  const connect = () => {
    if (closed) return;
    const socket = new WebSocket(wsUrl);
    ws = socket;

    socket.onopen = () => {
      if (closed || ws !== socket) return;
      attempt = 0;
      handlers.onOpen();
    };

    socket.onclose = () => {
      if (ws === socket) ws = null;
      if (closed) return;
      handlers.onClose();
      scheduleReconnect();
    };

    socket.onmessage = (msg) => {
      if (closed || ws !== socket) return;
      const data = parseServerMessage(msg.data);
      if (!data) return;
      if (data.type === "snapshot") {
        handlers.onSnapshot(data.state, data.roles);
      } else {
        handlers.onEvent(data.event);
      }
    };
  };

  connect();

  return () => {
    closed = true;
    if (reconnectTimer !== null) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (ws) {
      // Detach handlers before closing so StrictMode cleanup cannot mutate the next mount's state.
      ws.onopen = null;
      ws.onclose = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.close();
      ws = null;
    }
  };
}
