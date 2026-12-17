import type {
  AgentEvent,
  AgentRoleId,
  AutonomyLevel,
  ModelCatalogEntry,
  ModelsCatalogResponse,
  ObsidianCanvasEdge,
  ObsidianCanvasGraph,
  ObsidianCanvasNode,
  ObsidianCompoundLesson,
  ObsidianRunSummary,
  ObsidianVaultKpis,
  ObsidianVaultStatus,
  OfficeLimits,
  OfficeStateSnapshot,
  PipelineProfile,
  PipelineStatusResponse,
  ProviderId,
  ProviderModelCatalog,
  RiskTier,
  RoleConfig,
  RuntimeKind,
  TicketSize,
} from "@agent-office/protocol";

export type {
  ObsidianCanvasEdge,
  ObsidianCanvasGraph,
  ObsidianCanvasNode,
  ObsidianCompoundLesson,
  ObsidianRunSummary,
  ObsidianVaultKpis,
  ObsidianVaultStatus,
  OfficeLimits,
  PipelineStatusResponse,
};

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
  roleRuntimes?: Partial<Record<AgentRoleId, RuntimeKind>>;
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

function readAccessToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const token =
      window.localStorage?.getItem("agent-office:access-token") ??
      window.sessionStorage?.getItem("agent-office:access-token");
    return token && token.trim().length > 0 ? token.trim() : null;
  } catch {
    return null;
  }
}

async function readApiError(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: unknown };
    if (typeof body?.error === "string" && body.error.trim().length > 0) {
      return body.error;
    }
  } catch {
    // Ignore non-JSON error bodies.
  }
  return `Request failed (${res.status}${res.statusText ? ` ${res.statusText}` : ""})`;
}

async function ensureOk(res: Response): Promise<Response> {
  if (!res.ok) {
    throw new Error(await readApiError(res));
  }
  return res;
}

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL ?? "")
  .trim()
  .replace(/\/+$/, "");

export function getServerDisplayHost(): string {
  if (API_BASE_URL) {
    try {
      return new URL(API_BASE_URL).host;
    } catch {
      return API_BASE_URL;
    }
  }
  return typeof window !== "undefined" && window.location.host
    ? window.location.host
    : "127.0.0.1:4173";
}

async function apiFetch(
  input: string,
  init: RequestInit = {}
): Promise<Response> {
  const token = readAccessToken();
  const headers = new Headers(init.headers);
  if (token && !headers.has("authorization")) {
    headers.set("authorization", `Bearer ${token}`);
  }
  const url =
    API_BASE_URL && input.startsWith("/") ? `${API_BASE_URL}${input}` : input;
  return ensureOk(await fetch(url, { ...init, headers }));
}

export async function fetchOfficeSettings(): Promise<OfficeSettingsResponse> {
  const res = await apiFetch("/api/settings");
  const data = (await res.json()) as Partial<OfficeSettingsResponse>;
  return {
    activeProvider: data.activeProvider,
    activeRuntime: data.activeRuntime,
    activeModel: data.activeModel ?? null,
    roleModels: data.roleModels ?? {},
    roleRuntimes: data.roleRuntimes ?? {},
    configuredKeys: data.configuredKeys ?? {},
    jcodeAuth: data.jcodeAuth ?? {},
  };
}

export async function fetchAllProviderModels(
  refresh = false
): Promise<ModelsCatalogResponse> {
  const res = await apiFetch(`/api/models${refresh ? "?refresh=1" : ""}`);
  return (await res.json()) as ModelsCatalogResponse;
}

export async function fetchProviderModels(
  providerId: ProviderId,
  refresh = false
): Promise<ProviderModelCatalog> {
  const res = await apiFetch(
    `/api/providers/${encodeURIComponent(providerId)}/models${
      refresh ? "?refresh=1" : ""
    }`
  );
  return (await res.json()) as ProviderModelCatalog;
}

export async function syncProviderModels(
  providerId: ProviderId
): Promise<ProviderModelCatalog> {
  const res = await apiFetch(
    `/api/providers/${encodeURIComponent(providerId)}/models/sync`,
    { method: "POST" }
  );
  return (await res.json()) as ProviderModelCatalog;
}

export async function postSecretKey(keyName: string, value: string): Promise<void> {
  await apiFetch("/api/settings/secrets", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ keyName, value }),
  });
}

export interface WorkspaceInfo {
  root: string;
  isGitRepo: boolean;
  isLocalMode: boolean;
  fileApprovalMode: "ask" | "auto";
  allowedRoots: string[];
}

export interface WorkspaceEntry {
  name: string;
  path: string;
  kind: "dir" | "file";
  size?: number;
}

export interface WorkspaceFilesResponse {
  root: string;
  dir: string;
  entries: WorkspaceEntry[];
}

export interface WorkspaceFileResponse {
  path: string;
  size: number;
  truncated: boolean;
  content: string;
}

export interface OAuthSsoStatus {
  configured: boolean;
  connected: boolean;
  hasRefreshToken: boolean;
  expiresAt: number | null;
  redirectUri: string;
  authUrl: string;
}

export async function fetchWorkspaceInfo(): Promise<WorkspaceInfo> {
  const res = await apiFetch("/api/workspace");
  return (await res.json()) as WorkspaceInfo;
}

export async function selectWorkspaceFolder(
  folderPath: string,
  fileApprovalMode?: "ask" | "auto"
): Promise<WorkspaceInfo> {
  const res = await apiFetch("/api/workspace/select", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ path: folderPath, fileApprovalMode }),
  });
  const data = (await res.json()) as { workspace: WorkspaceInfo };
  return data.workspace;
}

export async function pickWorkspaceFolder(): Promise<
  { cancelled: true } | { cancelled: false; workspace: WorkspaceInfo }
> {
  const res = await apiFetch("/api/workspace/pick-folder", { method: "POST" });
  return (await res.json()) as
    | { cancelled: true }
    | { cancelled: false; workspace: WorkspaceInfo };
}

export async function setWorkspaceApprovalMode(
  fileApprovalMode: "ask" | "auto"
): Promise<"ask" | "auto"> {
  const res = await apiFetch("/api/workspace/mode", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ fileApprovalMode }),
  });
  const data = (await res.json()) as { fileApprovalMode: "ask" | "auto" };
  return data.fileApprovalMode;
}

export async function listWorkspaceFiles(
  dir: string = "."
): Promise<WorkspaceFilesResponse> {
  const res = await apiFetch(
    `/api/workspace/files?dir=${encodeURIComponent(dir || ".")}`
  );
  return (await res.json()) as WorkspaceFilesResponse;
}

export async function readWorkspaceFile(
  filePath: string
): Promise<WorkspaceFileResponse> {
  const res = await apiFetch(
    `/api/workspace/file?path=${encodeURIComponent(filePath)}`
  );
  return (await res.json()) as WorkspaceFileResponse;
}

export async function fetchOAuthStatus(): Promise<OAuthSsoStatus> {
  const res = await apiFetch("/api/auth/oauth/status");
  return (await res.json()) as OAuthSsoStatus;
}

export async function startOAuthLogin(): Promise<{
  authorizeUrl: string;
  state: string;
  redirectUri: string;
}> {
  const res = await apiFetch("/api/auth/oauth/start", { method: "POST" });
  return (await res.json()) as {
    authorizeUrl: string;
    state: string;
    redirectUri: string;
  };
}

export async function disconnectOAuth(): Promise<OAuthSsoStatus> {
  const res = await apiFetch("/api/auth/oauth/disconnect", { method: "POST" });
  const data = (await res.json()) as { status: OAuthSsoStatus };
  return data.status;
}

export async function postTicket(input: SubmitTicketInput): Promise<string | null> {
  const res = await apiFetch("/api/tickets", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = (await res.json()) as { ticket?: { id?: string } };
  return typeof data.ticket?.id === "string" ? data.ticket.id : null;
}

export async function postApproval(reqId: string, approved: boolean): Promise<void> {
  await apiFetch(`/api/approvals/${encodeURIComponent(reqId)}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ approved }),
  });
}

export async function postStandup(): Promise<void> {
  await apiFetch("/api/standup", { method: "POST" });
}

export async function postFixture(name: FixtureName): Promise<void> {
  await apiFetch(`/api/fixtures/${name}`, { method: "POST" });
}

export async function fetchPipelineStatus(): Promise<PipelineStatusResponse> {
  const res = await apiFetch("/api/pipeline/status");
  return (await res.json()) as PipelineStatusResponse;
}

export async function fetchPipelineCanvas(
  profile: "cloud" | "local" = "cloud"
): Promise<{
  connected: boolean;
  profile: "cloud" | "local";
  canvas: ObsidianCanvasGraph | null;
}> {
  const res = await apiFetch(`/api/pipeline/canvas?profile=${profile}`);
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
  const res = await apiFetch("/api/pipeline/lessons", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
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
  roleModels?: Partial<Record<AgentRoleId, string | null>>,
  roleRuntimes?: Partial<Record<AgentRoleId, RuntimeKind | null>>
): Promise<ProviderChangedEvent | null> {
  const body: {
    provider: ProviderId;
    runtime?: RuntimeKind;
    model?: string | null;
    roleModels?: Partial<Record<AgentRoleId, string | null>>;
    roleRuntimes?: Partial<Record<AgentRoleId, RuntimeKind | null>>;
  } = { provider };
  if (runtime !== undefined) body.runtime = runtime;
  if (model !== undefined) body.model = model;
  if (roleModels !== undefined) body.roleModels = roleModels;
  if (roleRuntimes !== undefined) body.roleRuntimes = roleRuntimes;
  const res = await apiFetch("/api/provider", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  try {
    const data = (await res.json()) as { event?: unknown };
    const ev = data?.event as Partial<ProviderChangedEvent> | undefined;
    if (ev && ev.t === "provider.changed" && ev.provider && ev.runtime) {
      return ev as ProviderChangedEvent;
    }
  } catch {
    // Ignore empty response bodies.
  }
  return null;
}

export async function postProviderModels(input: {
  model?: string | null;
  roleModels?: Partial<Record<AgentRoleId, string | null>>;
  roleRuntimes?: Partial<Record<AgentRoleId, RuntimeKind | null>>;
  resetRoles?: boolean;
}): Promise<{
  activeModel: string | null;
  roleModels: Partial<Record<AgentRoleId, string>>;
  roleRuntimes: Partial<Record<AgentRoleId, RuntimeKind>>;
  event: ProviderChangedEvent | null;
}> {
  const res = await apiFetch("/api/provider/models", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(input),
  });
  const data = (await res.json()) as {
    activeModel?: string | null;
    roleModels?: Partial<Record<AgentRoleId, string>>;
    roleRuntimes?: Partial<Record<AgentRoleId, RuntimeKind>>;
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
    roleRuntimes: data.roleRuntimes ?? {},
    event: validEvent,
  };
}

type ServerMessage =
  | {
      type: "snapshot";
      state: OfficeStateSnapshot;
      roles?: RoleConfig[];
      limits?: OfficeLimits;
    }
  | { type: "event"; event: AgentEvent }
  | { type: "models.updated"; catalog: ProviderModelCatalog }
  | { type: "auth.updated"; jcodeAuth: Record<string, JcodeAuthInfo> };

function parseServerMessage(raw: unknown): ServerMessage | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ServerMessage> | null;
    if (!parsed || typeof parsed !== "object") return null;
    if (
      parsed.type === "snapshot" &&
      parsed.state &&
      typeof parsed.state === "object"
    ) {
      return parsed as ServerMessage;
    }
    if (
      parsed.type === "event" &&
      parsed.event &&
      typeof parsed.event === "object"
    ) {
      return parsed as ServerMessage;
    }
    if (
      parsed.type === "models.updated" &&
      parsed.catalog &&
      typeof parsed.catalog === "object"
    ) {
      return parsed as ServerMessage;
    }
    if (
      parsed.type === "auth.updated" &&
      parsed.jcodeAuth &&
      typeof parsed.jcodeAuth === "object"
    ) {
      return parsed as ServerMessage;
    }
  } catch {
    // Drop unparseable WS frames.
  }
  return null;
}

export interface SocketHandlers {
  onOpen: () => void;
  onClose: () => void;
  onSnapshot: (
    state: OfficeStateSnapshot,
    roles?: RoleConfig[],
    limits?: OfficeLimits
  ) => void;
  onEvent: (event: AgentEvent) => void;
  onModelsUpdated?: (catalog: ProviderModelCatalog) => void;
  onAuthUpdated?: (jcodeAuth: Record<string, JcodeAuthInfo>) => void;
}

const WS_BASE_RECONNECT_MS = 1000;
const WS_MAX_RECONNECT_MS = 15_000;

export function connectOfficeSocket(handlers: SocketHandlers): () => void {
  const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let attempt = 0;

  const buildWsUrl = () => {
    let base: string;
    if (API_BASE_URL) {
      try {
        const parsed = new URL(API_BASE_URL);
        const wsProtocol = parsed.protocol === "https:" ? "wss:" : "ws:";
        base = `${wsProtocol}//${parsed.host}/ws`;
      } catch {
        base = `${protocol}//${window.location.host}/ws`;
      }
    } else {
      base = `${protocol}//${window.location.host}/ws`;
    }
    const token = readAccessToken();
    return token ? `${base}?token=${encodeURIComponent(token)}` : base;
  };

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
    const socket = new WebSocket(buildWsUrl());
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

    socket.onerror = () => {
      // Close handler triggers reconnect cleanly.
    };

    socket.onmessage = (msg) => {
      if (closed || ws !== socket) return;
      const data = parseServerMessage(msg.data);
      if (!data) return;
      if (data.type === "snapshot") {
        handlers.onSnapshot(data.state, data.roles, data.limits);
      } else if (data.type === "event") {
        handlers.onEvent(data.event);
      } else if (data.type === "models.updated") {
        handlers.onModelsUpdated?.(data.catalog);
      } else if (data.type === "auth.updated") {
        handlers.onAuthUpdated?.(data.jcodeAuth);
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
