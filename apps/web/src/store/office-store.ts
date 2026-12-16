import { create } from "zustand";
import {
  createInitialOfficeState,
  normalizeRoleModels,
  officeReducer,
  type AgentEvent,
  type AgentRoleId,
  type OfficeLimits,
  type OfficeStateSnapshot,
  type ProviderId,
  type ProviderModelCatalog,
  type RoleConfig,
  type RuntimeKind,
} from "@agent-office/protocol";
import { DEFAULT_ROLES } from "./default-roles.ts";
import {
  connectOfficeSocket,
  fetchOfficeSettings,
  fetchPipelineCanvas,
  fetchPipelineStatus,
  fetchProviderModels as fetchProviderModelsApi,
  postActiveProvider,
  postApproval,
  postCompoundLesson,
  postFixture,
  postProviderModels,
  postSecretKey,
  postStandup,
  postTicket,
  syncProviderModels as syncProviderModelsApi,
  type FixtureName,
  type JcodeAuthInfo,
  type ObsidianCanvasGraph,
  type ObsidianVaultStatus,
  type SubmitTicketInput,
} from "./office-transport.ts";
import type { SettingsTab } from "./provider-catalog.ts";

export type {
  JcodeAuthInfo,
  ObsidianCanvasGraph,
  ObsidianVaultStatus,
} from "./office-transport.ts";

const DEFAULT_OFFICE_LIMITS: OfficeLimits = {
  reviewRounds: 2,
  qaBounces: 2,
  askAgentPerStage: 2,
  maxTurnsPerStage: 12,
  dailyUsd: 15,
  ticketUsd: 2,
  concurrency: { total: 4 },
  stageTimeoutMs: 180_000,
};

export interface OfficeStoreState {
  snapshot: OfficeStateSnapshot;
  roles: RoleConfig[];
  limits: OfficeLimits;
  connected: boolean;
  selectedRoleId: AgentRoleId;
  selectedTicketId: string | null;
  reducedMotion: boolean;
  performanceMode: boolean;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  configuredKeys: Record<string, boolean>;
  jcodeAuth: Record<string, JcodeAuthInfo>;
  modelCatalogByProvider: Partial<Record<ProviderId, ProviderModelCatalog>>;
  modelCatalogLoading: boolean;
  modelCatalogError: string | null;
  vaultStatus: ObsidianVaultStatus | null;
  pipelineCanvas: ObsidianCanvasGraph | null;
  pipelineLoading: boolean;
  pipelineError: string | null;
  recentEvents: AgentEvent[];
  lastError: string | null;
  modelsError: string | null;
  setSelectedRole: (id: AgentRoleId) => void;
  setSelectedTicket: (id: string | null) => void;
  toggleReducedMotion: () => void;
  togglePerformanceMode: () => void;
  setSettingsOpen: (open: boolean) => void;
  setSettingsTab: (tab: SettingsTab) => void;
  openSettingsModal: (tab?: SettingsTab) => void;
  clearError: () => void;
  setModelsError: (error: string | null) => void;
  connectSocket: () => () => void;
  fetchSettings: () => Promise<void>;
  fetchPipelineStatus: () => Promise<void>;
  fetchPipelineCanvas: (profile?: "cloud" | "local") => Promise<void>;
  recordCompoundLesson: (input: {
    ticketId?: string;
    runId?: string;
    category: string;
    lesson: string;
  }) => Promise<boolean>;
  fetchProviderModels: (
    providerId?: ProviderId,
    refresh?: boolean
  ) => Promise<void>;
  syncProviderModels: (providerId?: ProviderId) => Promise<void>;
  saveSecretKey: (keyName: string, value: string) => Promise<void>;
  submitTicket: (input: SubmitTicketInput) => Promise<void>;
  resolveApproval: (reqId: string, approved: boolean) => Promise<void>;
  triggerStandup: () => Promise<void>;
  replayFixture: (name: FixtureName) => Promise<void>;
  setActiveProvider: (
    provider: ProviderId,
    runtime?: RuntimeKind,
    model?: string | null,
    roleModels?: Partial<Record<AgentRoleId, string | null>>,
    roleRuntimes?: Partial<Record<AgentRoleId, RuntimeKind | null>>
  ) => Promise<void>;
  updateProviderModels: (input: {
    model?: string | null;
    roleModels?: Partial<Record<AgentRoleId, string | null>>;
    roleRuntimes?: Partial<Record<AgentRoleId, RuntimeKind | null>>;
    resetRoles?: boolean;
  }) => Promise<void>;
}

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const PERFORMANCE_MODE_STORAGE_KEY = "agent-office:performance-mode";
const EVENT_BATCH_WINDOW_MS = 56;
const MAX_RECENT_EVENTS = 60;
const MAX_SEEN_EVENT_IDS = 120;

function getReducedMotionMediaQuery(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return null;
  }
  return window.matchMedia(REDUCED_MOTION_QUERY);
}

function loadPerformanceMode(): boolean {
  try {
    if (
      typeof window === "undefined" ||
      typeof window.localStorage === "undefined"
    ) {
      return false;
    }
    return window.localStorage.getItem(PERFORMANCE_MODE_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function savePerformanceMode(enabled: boolean): void {
  try {
    if (
      typeof window === "undefined" ||
      typeof window.localStorage === "undefined"
    ) {
      return;
    }
    window.localStorage.setItem(
      PERFORMANCE_MODE_STORAGE_KEY,
      enabled ? "true" : "false"
    );
  } catch {
    // Ignore storage quota or private-browsing errors.
  }
}

function isActivityFeedEvent(ev: AgentEvent): boolean {
  return ev.t !== "agent.text";
}

function prependRecentEvents(
  prev: readonly AgentEvent[],
  batch: readonly AgentEvent[],
  immediate?: AgentEvent,
  limit = MAX_RECENT_EVENTS
): AgentEvent[] {
  const filteredBatch: AgentEvent[] = [];
  for (let i = 0; i < batch.length; i++) {
    const ev = batch[i]!;
    if (isActivityFeedEvent(ev)) {
      filteredBatch.push(ev);
    }
  }
  const nextImmediate =
    immediate && isActivityFeedEvent(immediate) ? immediate : undefined;

  const incomingCount = filteredBatch.length + (nextImmediate ? 1 : 0);
  if (incomingCount === 0) return prev as AgentEvent[];

  const total = Math.min(limit, prev.length + incomingCount);
  const out = new Array<AgentEvent>(total);
  let writeIdx = 0;

  if (nextImmediate && writeIdx < limit) {
    out[writeIdx++] = nextImmediate;
  }
  for (let i = filteredBatch.length - 1; i >= 0 && writeIdx < limit; i--) {
    out[writeIdx++] = filteredBatch[i]!;
  }
  for (let i = 0; i < prev.length && writeIdx < limit; i++) {
    out[writeIdx++] = prev[i]!;
  }
  return out;
}

function enqueueCoalescedEvent(
  pending: AgentEvent[],
  event: Extract<AgentEvent, { t: "agent.text" | "usage" }>
): void {
  if (event.t === "agent.text") {
    for (let i = pending.length - 1; i >= 0; i--) {
      const existing = pending[i]!;
      if (
        existing.t === "agent.text" &&
        existing.agentId === event.agentId &&
        existing.runId === event.runId
      ) {
        pending[i] = {
          ...event,
          delta: (existing.delta + event.delta).slice(-1200),
        };
        return;
      }
    }
    pending.push({ ...event, delta: event.delta.slice(-1200) });
    return;
  }

  for (let i = pending.length - 1; i >= 0; i--) {
    const existing = pending[i]!;
    if (
      existing.t === "usage" &&
      existing.agentId === event.agentId &&
      existing.provider === event.provider &&
      existing.runId === event.runId
    ) {
      pending[i] = {
        ...event,
        inTok: existing.inTok + event.inTok,
        outTok: existing.outTok + event.outTok,
        cachedTok: (existing.cachedTok ?? 0) + (event.cachedTok ?? 0),
        costUsd: existing.costUsd + event.costUsd,
      };
      return;
    }
  }
  pending.push(event);
}

function toErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export const useOfficeStore = create<OfficeStoreState>((set, get) => {
  let reducedMotionUserOverride = false;
  let modelCatalogRequestSeq = 0;
  // Track applied event IDs across both WS and HTTP mutation responses so an event is never reduced twice regardless of arrival order.
  const seenEventIds = new Set<string>();

  const markEventSeen = (eventId: string | undefined): boolean => {
    if (!eventId) return false;
    if (seenEventIds.has(eventId)) return true;
    seenEventIds.add(eventId);
    if (seenEventIds.size > MAX_SEEN_EVENT_IDS) {
      const oldest = seenEventIds.values().next().value;
      if (oldest) seenEventIds.delete(oldest);
    }
    return false;
  };

  return {
    snapshot: createInitialOfficeState(),
    roles: DEFAULT_ROLES,
    limits: DEFAULT_OFFICE_LIMITS,
    connected: false,
    selectedRoleId: "be",
    selectedTicketId: null,
    reducedMotion: getReducedMotionMediaQuery()?.matches ?? false,
    performanceMode: loadPerformanceMode(),
    settingsOpen: false,
    settingsTab: "credentials",
    configuredKeys: {},
    jcodeAuth: {},
    modelCatalogByProvider: {},
    modelCatalogLoading: false,
    modelCatalogError: null,
    vaultStatus: null,
    pipelineCanvas: null,
    pipelineLoading: false,
    pipelineError: null,
    recentEvents: [],
    lastError: null,
    modelsError: null,

    setSelectedRole: (id) => set({ selectedRoleId: id }),
    setSelectedTicket: (id) => set({ selectedTicketId: id }),
    toggleReducedMotion: () => {
      reducedMotionUserOverride = true;
      set((s) => ({ reducedMotion: !s.reducedMotion }));
    },
    togglePerformanceMode: () => {
      set((s) => {
        const next = !s.performanceMode;
        savePerformanceMode(next);
        return { performanceMode: next };
      });
    },
    setSettingsOpen: (open) => set({ settingsOpen: open }),
    setSettingsTab: (tab) => set({ settingsTab: tab }),
    openSettingsModal: (tab = "credentials") =>
      set({ settingsOpen: true, settingsTab: tab }),
    clearError: () => set({ lastError: null }),
    setModelsError: (error) => set({ modelsError: error }),

    connectSocket: () => {
      const mql = getReducedMotionMediaQuery();
      if (mql && !reducedMotionUserOverride) {
        set({ reducedMotion: mql.matches });
      }
      const onMotionChange = (e: MediaQueryListEvent) => {
        if (!reducedMotionUserOverride) {
          set({ reducedMotion: e.matches });
        }
      };
      mql?.addEventListener?.("change", onMotionChange);

      let pendingBatch: AgentEvent[] = [];
      let batchTimerId: ReturnType<typeof setTimeout> | null = null;

      const clearBatchTimer = () => {
        if (batchTimerId !== null) {
          clearTimeout(batchTimerId);
          batchTimerId = null;
        }
      };

      const commitEvents = (immediateEvent?: AgentEvent) => {
        clearBatchTimer();
        const batch = pendingBatch;
        if (batch.length === 0 && !immediateEvent) return;
        pendingBatch = [];

        set((prev) => {
          let nextSnapshot = prev.snapshot;
          for (let i = 0; i < batch.length; i++) {
            nextSnapshot = officeReducer(nextSnapshot, batch[i]!);
          }
          if (immediateEvent) {
            nextSnapshot = officeReducer(nextSnapshot, immediateEvent);
          }
          const nextRecent = prependRecentEvents(
            prev.recentEvents,
            batch,
            immediateEvent,
            MAX_RECENT_EVENTS
          );
          if (nextRecent === prev.recentEvents) {
            return { snapshot: nextSnapshot };
          }
          return {
            snapshot: nextSnapshot,
            recentEvents: nextRecent,
          };
        });
      };

      const disconnectSocket = connectOfficeSocket({
        onOpen: () => {
          set({ connected: true, lastError: null });
          void get().fetchSettings();
          void get().fetchPipelineStatus();
          void get().fetchProviderModels();
        },
        onModelsUpdated: (catalog) => {
          set((prev) => ({
            modelCatalogByProvider: {
              ...prev.modelCatalogByProvider,
              [catalog.provider]: catalog,
            },
          }));
        },
        onAuthUpdated: (jcodeAuth) => {
          set({ jcodeAuth });
        },
        onClose: () => {
          commitEvents();
          set({ connected: false });
        },
        onSnapshot: (state, roles, limits) => {
          clearBatchTimer();
          pendingBatch = [];
          seenEventIds.clear();
          set({
            snapshot: {
              ...createInitialOfficeState(),
              ...state,
              taskTable: state.taskTable ?? {},
              pipelines: state.pipelines ?? {},
              compoundLessons: state.compoundLessons ?? [],
              activeProvider: state.activeProvider ?? "antigravity",
              activeRuntime: state.activeRuntime ?? "jcode",
              activeModel: state.activeModel ?? null,
              roleModels: normalizeRoleModels(state.roleModels),
            },
            roles: roles?.length ? roles : get().roles,
            limits: limits ?? get().limits,
          });
        },
        onEvent: (event) => {
          if (markEventSeen(event.id)) {
            set((prev) => {
              const alreadyInFeed = prev.recentEvents.some(
                (existing) => existing.id === event.id
              );
              if (alreadyInFeed) return prev;
              const nextRecent = prependRecentEvents(
                prev.recentEvents,
                [],
                event,
                MAX_RECENT_EVENTS
              );
              return nextRecent === prev.recentEvents
                ? prev
                : { recentEvents: nextRecent };
            });
            return;
          }
          if (event.t === "agent.text" || event.t === "usage") {
            enqueueCoalescedEvent(pendingBatch, event);
            if (batchTimerId === null) {
              batchTimerId = setTimeout(() => {
                batchTimerId = null;
                commitEvents();
              }, EVENT_BATCH_WINDOW_MS);
            }
            return;
          }
          commitEvents(event);
        },
      });

      return () => {
        clearBatchTimer();
        pendingBatch = [];
        mql?.removeEventListener?.("change", onMotionChange);
        disconnectSocket();
      };
    },

    fetchSettings: async () => {
      try {
        const data = await fetchOfficeSettings();
        set({
          configuredKeys: data.configuredKeys,
          jcodeAuth: data.jcodeAuth,
          lastError: null,
        });
      } catch (err) {
        set({ lastError: toErrorMessage(err) });
      }
    },

    fetchPipelineStatus: async () => {
      set({ pipelineLoading: true, pipelineError: null });
      try {
        const data = await fetchPipelineStatus();
        set({
          vaultStatus: data.vault,
          pipelineLoading: false,
          pipelineError: null,
        });
      } catch (err) {
        set({
          pipelineLoading: false,
          pipelineError: toErrorMessage(err),
        });
      }
    },

    fetchPipelineCanvas: async (profile = "cloud") => {
      try {
        const data = await fetchPipelineCanvas(profile);
        set({ pipelineCanvas: data.canvas, pipelineError: null });
      } catch (err) {
        set({ pipelineError: toErrorMessage(err) });
      }
    },

    recordCompoundLesson: async (input) => {
      try {
        const res = await postCompoundLesson(input);
        void get().fetchPipelineStatus();
        return res.ok;
      } catch (err) {
        set({ lastError: toErrorMessage(err) });
        return false;
      }
    },

    fetchProviderModels: async (providerId, refresh = false) => {
      const target = providerId ?? get().snapshot.activeProvider;
      const reqSeq = ++modelCatalogRequestSeq;
      set({ modelCatalogLoading: true, modelCatalogError: null });
      try {
        const catalog = await fetchProviderModelsApi(target, refresh);
        set((prev) => ({
          ...(reqSeq === modelCatalogRequestSeq
            ? { modelCatalogLoading: false, modelCatalogError: null }
            : {}),
          modelCatalogByProvider: {
            ...prev.modelCatalogByProvider,
            [target]: catalog,
          },
        }));
      } catch (err) {
        if (reqSeq !== modelCatalogRequestSeq) return;
        set({
          modelCatalogLoading: false,
          modelCatalogError: toErrorMessage(err),
        });
      }
    },

    syncProviderModels: async (providerId) => {
      const target = providerId ?? get().snapshot.activeProvider;
      const reqSeq = ++modelCatalogRequestSeq;
      set({ modelCatalogLoading: true, modelCatalogError: null });
      try {
        const catalog = await syncProviderModelsApi(target);
        set((prev) => ({
          ...(reqSeq === modelCatalogRequestSeq
            ? { modelCatalogLoading: false, modelCatalogError: null }
            : {}),
          modelCatalogByProvider: {
            ...prev.modelCatalogByProvider,
            [target]: catalog,
          },
        }));
      } catch (err) {
        if (reqSeq !== modelCatalogRequestSeq) return;
        set({
          modelCatalogLoading: false,
          modelCatalogError: toErrorMessage(err),
        });
      }
    },

    saveSecretKey: async (keyName, value) => {
      try {
        await postSecretKey(keyName, value);
        const data = await fetchOfficeSettings();
        set({
          configuredKeys: data.configuredKeys,
          jcodeAuth: data.jcodeAuth,
          modelCatalogByProvider: {},
          lastError: null,
        });
        void get().fetchProviderModels(get().snapshot.activeProvider, true);
      } catch (err) {
        set({ lastError: toErrorMessage(err) });
      }
    },

    submitTicket: async (input) => {
      try {
        const ticketId = await postTicket(input);
        set(ticketId ? { selectedTicketId: ticketId, lastError: null } : { lastError: null });
      } catch (err) {
        set({ lastError: toErrorMessage(err) });
      }
    },

    resolveApproval: async (reqId, approved) => {
      try {
        await postApproval(reqId, approved);
        set({ lastError: null });
      } catch (err) {
        set({ lastError: toErrorMessage(err) });
      }
    },

    triggerStandup: async () => {
      try {
        await postStandup();
        set({ lastError: null });
      } catch (err) {
        set({ lastError: toErrorMessage(err) });
      }
    },

    replayFixture: async (name) => {
      try {
        await postFixture(name);
        set({ lastError: null });
      } catch (err) {
        set({ lastError: toErrorMessage(err) });
      }
    },

    setActiveProvider: async (provider, runtime, model, roleModels, roleRuntimes) => {
      try {
        const event = await postActiveProvider(
          provider,
          runtime,
          model,
          roleModels,
          roleRuntimes
        );
        const alreadyReduced = event ? markEventSeen(event.id) : false;
        set((prev) => {
          const nextSnapshot =
            event && !alreadyReduced
              ? officeReducer(prev.snapshot, event)
              : prev.snapshot;
          const cached = prev.modelCatalogByProvider[nextSnapshot.activeProvider];
          return {
            lastError: null,
            snapshot: nextSnapshot,
            modelCatalogByProvider: cached
              ? {
                  ...prev.modelCatalogByProvider,
                  [nextSnapshot.activeProvider]: {
                    ...cached,
                    activeModel: nextSnapshot.activeModel,
                    roleModels: nextSnapshot.roleModels,
                  },
                }
              : prev.modelCatalogByProvider,
          };
        });
      } catch (err) {
        set({ lastError: toErrorMessage(err) });
      }
    },

    updateProviderModels: async (input) => {
      try {
        const res = await postProviderModels(input);
        const alreadyReduced = res.event ? markEventSeen(res.event.id) : false;
        set((prev) => {
          const nextSnapshot = res.event
            ? alreadyReduced
              ? prev.snapshot
              : officeReducer(prev.snapshot, res.event)
            : {
                ...prev.snapshot,
                activeModel: res.activeModel,
                roleModels: res.roleModels,
                roleRuntimes: res.roleRuntimes,
              };
          const cached = prev.modelCatalogByProvider[nextSnapshot.activeProvider];
          return {
            lastError: null,
            snapshot: nextSnapshot,
            modelCatalogByProvider: cached
              ? {
                  ...prev.modelCatalogByProvider,
                  [nextSnapshot.activeProvider]: {
                    ...cached,
                    activeModel: nextSnapshot.activeModel,
                    roleModels: nextSnapshot.roleModels,
                  },
                }
              : prev.modelCatalogByProvider,
          };
        });
      } catch (err) {
        set({ lastError: toErrorMessage(err) });
      }
    },
  };
});
