import React, {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { AgentRoleId } from "@agent-office/protocol";
import { Theme } from "@astryxdesign/core/theme";
import "./styles/index.css";
import { themes, defaultThemeSlug } from "./themes/astryx-themes.ts";
import { useOfficeStore } from "./store/office-store.ts";
import type { CameraPreset, DrawerTab } from "./types/ui.ts";
import { OfficeCanvas } from "./scene/OfficeCanvas.tsx";
import { onModelsProgress } from "./scene/models.ts";
import { LoadingOverlay } from "./features/hud/LoadingOverlay.tsx";
import { TelescopeOverlay } from "./features/hud/TelescopeOverlay.tsx";
import { TopBar } from "./features/hud/TopBar.tsx";
import { ErrorBanner } from "./features/hud/ErrorBanner.tsx";
import { SidePanel } from "./features/drawer/SidePanel.tsx";
import { EventFeed } from "./features/activity/EventFeed.tsx";
import { ApprovalDock } from "./features/approvals/ApprovalDock.tsx";
import { PipelineDock } from "./features/pipeline/PipelineDock.tsx";
import { ErrorBoundary } from "./shared/ui/ErrorBoundary.tsx";

const DispatchTicketModal = lazy(() =>
  import("./features/dispatch/DispatchTicketModal.tsx").then((m) => ({
    default: m.DispatchTicketModal,
  }))
);
const AgentInspectorModal = lazy(() =>
  import("./features/inspector/AgentInspectorModal.tsx").then((m) => ({
    default: m.AgentInspectorModal,
  }))
);
const PipelineBoardModal = lazy(() =>
  import("./features/pipeline/PipelineBoardModal.tsx").then((m) => ({
    default: m.PipelineBoardModal,
  }))
);
const ProvidersModal = lazy(() =>
  import("./features/providers/ProvidersModal.tsx").then((m) => ({
    default: m.ProvidersModal,
  }))
);
const CommandPaletteModal = lazy(() =>
  import("./features/command-palette/CommandPaletteModal.tsx").then((m) => ({
    default: m.CommandPaletteModal,
  }))
);
const WorkspaceModal = lazy(() =>
  import("./features/workspace/WorkspaceModal.tsx").then((m) => ({
    default: m.WorkspaceModal,
  }))
);

const THEME_STORAGE_KEY = "agent-office:night-mode";
const DRAWER_TAB_STORAGE_KEY = "agent-office:drawer-tab";

function loadInitialNightMode(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.localStorage.getItem(THEME_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function loadInitialDrawerTab(): DrawerTab {
  if (typeof window === "undefined") return "workers";
  try {
    const saved = window.localStorage.getItem(DRAWER_TAB_STORAGE_KEY);
    if (
      saved === "workers" ||
      saved === "pipeline" ||
      saved === "tasks" ||
      saved === "activity"
    ) {
      return saved;
    }
  } catch {
  }
  return "workers";
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return true;
  if (target.isContentEditable) return true;
  return Boolean(
    target.closest(
      "[contenteditable='true'], [role='textbox'], [role='combobox']"
    )
  );
}

export const App: React.FC = () => {
  const reducedMotion = useOfficeStore((s) => s.reducedMotion);
  const performanceMode = useOfficeStore((s) => s.performanceMode);
  const settingsOpen = useOfficeStore((s) => s.settingsOpen);
  const setSettingsOpen = useOfficeStore((s) => s.setSettingsOpen);
  const setSelectedRole = useOfficeStore((s) => s.setSelectedRole);
  const connectSocket = useOfficeStore((s) => s.connectSocket);
  const triggerStandup = useOfficeStore((s) => s.triggerStandup);

  const [sceneReady, setSceneReady] = useState(false);
  const [loadPct, setLoadPct] = useState(20);
  const [nightMode, setNightMode] = useState<boolean>(loadInitialNightMode);
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>("overview");
  const [isCompactViewport, setIsCompactViewport] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth <= 1024 : false
  );

  const [drawerOpen, setDrawerOpen] = useState(() =>
    typeof window !== "undefined" ? window.innerWidth >= 900 : true
  );
  const [drawerTab, setDrawerTab] = useState<DrawerTab>(loadInitialDrawerTab);

  const [dispatchModalOpen, setDispatchModalOpen] = useState(false);
  const [inspectorModalOpen, setInspectorModalOpen] = useState(false);
  const [pipelineModalOpen, setPipelineModalOpen] = useState(false);
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const stageMainRef = useRef<HTMLElement>(null);
  const hudRef = useRef<HTMLDivElement>(null);

  const anyModalOpen =
    dispatchModalOpen ||
    inspectorModalOpen ||
    pipelineModalOpen ||
    workspaceModalOpen ||
    paletteOpen ||
    settingsOpen;
  const stageInert = anyModalOpen || !sceneReady;
  const hudInert = stageInert || cameraPreset === "telescope";

  useEffect(() => {
    return connectSocket();
  }, [connectSocket]);

  useEffect(() => {
    const mq =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(max-width: 1024px)")
        : null;
    if (!mq) return;
    setIsCompactViewport(mq.matches);
    const onChange = (e: MediaQueryListEvent) => setIsCompactViewport(e.matches);
    mq.addEventListener?.("change", onChange);
    return () => mq.removeEventListener?.("change", onChange);
  }, []);

  useEffect(() => {
    return onModelsProgress(({ asked, done }) => {
      if (asked > 0) {
        setLoadPct(Math.min(100, Math.round((done / asked) * 100)));
      }
    });
  }, []);

  useLayoutEffect(() => {
    const stageMain = stageMainRef.current;
    const hud = hudRef.current;
    if (stageMain) stageMain.inert = stageInert;
    if (hud) hud.inert = hudInert;
    return () => {
      if (stageMain) stageMain.inert = false;
      if (hud) hud.inert = false;
    };
  }, [stageInert, hudInert]);

  useEffect(() => {
    document.documentElement.dataset.theme = nightMode ? "dark" : "light";
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, String(nightMode));
    } catch {
    }
  }, [nightMode]);

  useEffect(() => {
    try {
      window.localStorage.setItem(DRAWER_TAB_STORAGE_KEY, drawerTab);
    } catch {
    }
  }, [drawerTab]);

  useEffect(() => {
    const onGlobalKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((prev) => !prev);
        return;
      }
      if (e.key === "Escape" && cameraPreset === "telescope" && !anyModalOpen) {
        setCameraPreset("overview");
        return;
      }
      if (anyModalOpen || e.metaKey || e.ctrlKey || e.altKey) return;
      if (isEditableTarget(e.target)) return;

      const key = e.key.toLowerCase();
      if (key === "d") {
        e.preventDefault();
        setDispatchModalOpen(true);
      } else if (key === "p") {
        e.preventDefault();
        setPipelineModalOpen(true);
      } else if (key === "b") {
        e.preventDefault();
        setDrawerOpen((open) => !open);
      } else if (key === "n") {
        e.preventDefault();
        setNightMode((n) => !n);
      } else if (key === "1") {
        e.preventDefault();
        setCameraPreset("overview");
      } else if (key === "2") {
        e.preventDefault();
        if (cameraPreset !== "meeting") {
          void triggerStandup();
        }
        setCameraPreset("meeting");
      } else if (key === "3") {
        e.preventDefault();
        setCameraPreset("telescope");
      } else if (e.key === "?") {
        e.preventDefault();
        setPaletteOpen(true);
      }
    };
    window.addEventListener("keydown", onGlobalKey);
    return () => window.removeEventListener("keydown", onGlobalKey);
  }, [cameraPreset, anyModalOpen, triggerStandup]);

  const openAgentInspector = useCallback(
    (roleId: AgentRoleId) => {
      setSelectedRole(roleId);
      setInspectorModalOpen(true);
    },
    [setSelectedRole]
  );

  const handleSceneReady = useCallback(() => {
    setSceneReady(true);
  }, []);

  const handleSelectCameraPreset = useCallback(
    (preset: CameraPreset) => {
      if (preset === "meeting" && cameraPreset !== "meeting") {
        void triggerStandup();
      }
      setCameraPreset(preset);
    },
    [cameraPreset, triggerStandup]
  );

  const handleExitTelescope = useCallback(() => {
    setCameraPreset("overview");
  }, []);

  const handleToggleNightMode = useCallback(() => {
    setNightMode((n) => !n);
  }, []);

  const handleToggleDrawer = useCallback(() => {
    setDrawerOpen((open) => !open);
  }, []);

  const handleOpenDrawerTab = useCallback((tab: DrawerTab) => {
    setDrawerTab(tab);
    setDrawerOpen(true);
  }, []);

  const handleCloseDrawer = useCallback(() => {
    setDrawerOpen(false);
  }, []);

  const handleOpenDispatch = useCallback(() => {
    setDispatchModalOpen(true);
  }, []);

  const handleCloseDispatch = useCallback(() => {
    setDispatchModalOpen(false);
  }, []);

  const handleCloseInspector = useCallback(() => {
    setInspectorModalOpen(false);
  }, []);

  const handleCloseSettings = useCallback(() => {
    setSettingsOpen(false);
  }, [setSettingsOpen]);

  const handleOpenPipeline = useCallback(() => {
    setPipelineModalOpen(true);
  }, []);

  const handleClosePipeline = useCallback(() => {
    setPipelineModalOpen(false);
  }, []);

  const handleOpenWorkspace = useCallback(() => {
    setWorkspaceModalOpen(true);
  }, []);

  const handleCloseWorkspace = useCallback(() => {
    setWorkspaceModalOpen(false);
  }, []);

  const handleOpenPalette = useCallback(() => {
    setPaletteOpen(true);
  }, []);

  const handleClosePalette = useCallback(() => {
    setPaletteOpen(false);
  }, []);

  const skipHref = drawerOpen
    ? "#office-panels"
    : isCompactViewport
      ? "#stage-main"
      : "#office-events";
  const skipLabel = drawerOpen
    ? "Skip to office panels"
    : isCompactViewport
      ? "Skip to workspace stage"
      : "Skip to recent events";

  return (
    <Theme theme={themes[defaultThemeSlug]} mode={nightMode ? "dark" : "light"}>
      <ErrorBoundary title="Agent Office UI error">
        <div
          id="app"
        className={reducedMotion ? "hud-root reduced-motion" : "hud-root"}
        data-theme={nightMode ? "night" : "day"}
        data-reduced-motion={reducedMotion ? "true" : "false"}
        data-performance-mode={performanceMode ? "true" : "false"}
      >
        {!sceneReady && <LoadingOverlay loadPct={loadPct} />}

        <main
          ref={stageMainRef}
          id="stage-main"
          tabIndex={-1}
          aria-hidden={stageInert || undefined}
        >
          <ErrorBoundary
            title="3D workspace paused"
            description="WebGL rendering interrupted cleanly. Reload the viewport to continue."
          >
            <OfficeCanvas
              nightMode={nightMode}
              cameraPreset={cameraPreset}
              onReady={handleSceneReady}
              onSelectAgentModal={openAgentInspector}
            />
          </ErrorBoundary>

          {cameraPreset === "telescope" && (
            <TelescopeOverlay onExit={handleExitTelescope} />
          )}
        </main>

        <div
          ref={hudRef}
          id="hud"
          className={[
            drawerOpen ? "" : "no-side",
            cameraPreset === "telescope" ? "hud-telescope-hidden" : "",
          ]
            .filter(Boolean)
            .join(" ") || undefined}
          aria-hidden={hudInert || undefined}
        >
          <a href={skipHref} className="skip-link">
            {skipLabel}
          </a>

          <TopBar
            nightMode={nightMode}
            onToggleNightMode={handleToggleNightMode}
            cameraPreset={cameraPreset}
            onSelectCameraPreset={handleSelectCameraPreset}
            drawerOpen={drawerOpen}
            onToggleDrawer={handleToggleDrawer}
            onOpenDrawerTab={handleOpenDrawerTab}
            onOpenDispatch={handleOpenDispatch}
            onOpenPipeline={handleOpenPipeline}
            onOpenWorkspace={handleOpenWorkspace}
            onOpenCommandPalette={handleOpenPalette}
            onInspectRole={openAgentInspector}
          />

          <ErrorBanner />

          <SidePanel
            open={drawerOpen}
            activeTab={drawerTab}
            onTabChange={setDrawerTab}
            onClose={handleCloseDrawer}
            onInspectRole={openAgentInspector}
            onOpenDispatch={handleOpenDispatch}
            onOpenPipeline={handleOpenPipeline}
          />

          <EventFeed onInspectRole={openAgentInspector} />

          <PipelineDock
            onOpenBoard={handleOpenPipeline}
            onInspectRole={openAgentInspector}
          />

          <ApprovalDock onInspectRole={openAgentInspector} />
        </div>

        <Suspense fallback={null}>
          {dispatchModalOpen && (
            <DispatchTicketModal open onClose={handleCloseDispatch} />
          )}

          {inspectorModalOpen && (
            <AgentInspectorModal open onClose={handleCloseInspector} />
          )}

          {pipelineModalOpen && (
            <PipelineBoardModal
              open
              onClose={handleClosePipeline}
              onInspectRole={openAgentInspector}
            />
          )}

          {settingsOpen && (
            <ProvidersModal open onClose={handleCloseSettings} />
          )}

          {workspaceModalOpen && (
            <WorkspaceModal open onClose={handleCloseWorkspace} />
          )}

          {paletteOpen && (
            <CommandPaletteModal
              open
              nightMode={nightMode}
              onClose={handleClosePalette}
              onOpenDispatch={handleOpenDispatch}
              onOpenPipeline={handleOpenPipeline}
              onInspectRole={openAgentInspector}
              onSelectCameraPreset={handleSelectCameraPreset}
              onToggleNightMode={handleToggleNightMode}
              onToggleDrawer={handleToggleDrawer}
            />
          )}
        </Suspense>
      </div>
      </ErrorBoundary>
    </Theme>
  );
};
