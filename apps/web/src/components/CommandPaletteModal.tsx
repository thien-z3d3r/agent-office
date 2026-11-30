import React, { useEffect, useMemo, useRef, useState } from "react";
import type { AgentRoleId } from "@agent-office/protocol";
import { Dialog } from "@astryxdesign/core/Dialog";
import { Kbd } from "@astryxdesign/core/Kbd";
import {
  Cpu,
  LayoutGrid,
  Moon,
  Play,
  Plus,
  Search,
  Settings,
  Sun,
  Telescope,
  Users,
  Workflow,
  Zap,
} from "lucide-react";
import { useOfficeStore } from "../store/office-store.ts";
import type { CameraPreset } from "../App.tsx";

export interface CommandPaletteModalProps {
  open: boolean;
  nightMode: boolean;
  onClose: () => void;
  onOpenDispatch: () => void;
  onOpenPipeline: () => void;
  onInspectRole: (roleId: AgentRoleId) => void;
  onSelectCameraPreset: (preset: CameraPreset) => void;
  onToggleNightMode: () => void;
  onToggleDrawer: () => void;
}

interface PaletteAction {
  id: string;
  group: "Workflows" | "Workspace" | "Inspect Agent";
  label: string;
  hint: string;
  keywords: string;
  icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
  tint?: string;
  shortcut?: string;
  run: () => void;
}

const CommandPaletteContent: React.FC<Omit<CommandPaletteModalProps, "open">> = ({
  nightMode,
  onClose,
  onOpenDispatch,
  onOpenPipeline,
  onInspectRole,
  onSelectCameraPreset,
  onToggleNightMode,
  onToggleDrawer,
}) => {
  const roles = useOfficeStore((s) => s.roles);
  const replayFixture = useOfficeStore((s) => s.replayFixture);
  const openSettingsModal = useOfficeStore((s) => s.openSettingsModal);

  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const actions = useMemo<PaletteAction[]>(() => {
    const base: PaletteAction[] = [
      {
        id: "dispatch",
        group: "Workflows",
        label: "Dispatch New Task",
        hint: "Assign ticket with Full AI Pipeline governance",
        keywords: "ticket create new task dispatch submit",
        icon: Plus,
        shortcut: "D",
        run: () => {
          onClose();
          onOpenDispatch();
        },
      },
      {
        id: "pipeline-studio",
        group: "Workflows",
        label: "Open Full AI Pipeline Studio",
        hint: "Inspect S0-S9 node canvas, Obsidian KPIs & Compound Lessons",
        keywords: "pipeline studio board obsidian vault kpi compound",
        icon: Workflow,
        shortcut: "P",
        run: () => {
          onClose();
          onOpenPipeline();
        },
      },
      {
        id: "demo-full",
        group: "Workflows",
        label: "Replay Full AI Pipeline (S0-S9)",
        hint: "Run complete v2.0 Pro RPI + FIC + Dual QA/QC showcase",
        keywords: "demo replay full ai pipeline s0 s9 fixture",
        icon: Play,
        run: () => {
          onClose();
          void replayFixture("full-ai-pipeline");
        },
      },
      {
        id: "demo-s",
        group: "Workflows",
        label: "Replay Fast S-Ticket",
        hint: "Single-engineer fix, review & ship",
        keywords: "demo fast s-ticket fixture",
        icon: Zap,
        run: () => {
          onClose();
          void replayFixture("s-ticket");
        },
      },
      {
        id: "cam-office",
        group: "Workspace",
        label: "Camera: Office Overview",
        hint: "Wide studio floor view across all 4 pods",
        keywords: "camera office overview reset view",
        icon: LayoutGrid,
        shortcut: "1",
        run: () => {
          onClose();
          onSelectCameraPreset("overview");
        },
      },
      {
        id: "cam-standup",
        group: "Workspace",
        label: "Camera: Daily Standup",
        hint: "Gather all 8 agents into the meeting room",
        keywords: "camera standup meeting room sync",
        icon: Users,
        shortcut: "2",
        run: () => {
          onClose();
          onSelectCameraPreset("meeting");
        },
      },
      {
        id: "cam-loft",
        group: "Workspace",
        label: "Camera: Loft Telescope",
        hint: "Elevated overlook above the studio",
        keywords: "camera loft telescope overview",
        icon: Telescope,
        shortcut: "3",
        run: () => {
          onClose();
          onSelectCameraPreset("telescope");
        },
      },
      {
        id: "theme",
        group: "Workspace",
        label: nightMode ? "Switch to Day Studio Theme" : "Switch to Night Studio Theme",
        hint: "Toggle warm porcelain daylight and twilight obsidian modes",
        keywords: "theme dark light day night mode",
        icon: nightMode ? Sun : Moon,
        shortcut: "N",
        run: () => {
          onClose();
          onToggleNightMode();
        },
      },
      {
        id: "drawer",
        group: "Workspace",
        label: "Toggle Workspace Inspector Drawer",
        hint: "Show or hide Squad, Pipeline & Queue side panel",
        keywords: "drawer sidebar panel toggle hide show",
        icon: LayoutGrid,
        shortcut: "B",
        run: () => {
          onClose();
          onToggleDrawer();
        },
      },
      {
        id: "models",
        group: "Workspace",
        label: "Open Model Catalog & Overrides",
        hint: "Assign models per role across active provider",
        keywords: "models catalog override gemini claude openai kimi",
        icon: Cpu,
        run: () => {
          onClose();
          openSettingsModal("models");
        },
      },
      {
        id: "providers",
        group: "Workspace",
        label: "Open Providers & OAuth Settings",
        hint: "Manage runtimes, jcode OAuth, and encrypted API keys",
        keywords: "settings providers oauth keys credentials",
        icon: Settings,
        run: () => {
          onClose();
          openSettingsModal("credentials");
        },
      },
    ];

    for (const role of roles) {
      base.push({
        id: `role-${role.id}`,
        group: "Inspect Agent",
        label: `${role.id.toUpperCase()} · ${role.title}`,
        hint: `Open laptop terminal stream & worktree diff`,
        keywords: `${role.id} ${role.title} agent inspect terminal`,
        icon: Users,
        tint: role.tint,
        run: () => {
          onClose();
          onInspectRole(role.id);
        },
      });
    }

    return base;
  }, [
    nightMode,
    onClose,
    onInspectRole,
    onOpenDispatch,
    onOpenPipeline,
    onSelectCameraPreset,
    onToggleDrawer,
    onToggleNightMode,
    openSettingsModal,
    replayFixture,
    roles,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return actions;
    return actions.filter(
      (a) =>
        a.label.toLowerCase().includes(q) ||
        a.hint.toLowerCase().includes(q) ||
        a.keywords.toLowerCase().includes(q)
    );
  }, [actions, query]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setSelectedIndex((i) =>
        filtered.length > 0 ? (i + 1) % filtered.length : 0
      );
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setSelectedIndex((i) =>
        filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0
      );
    } else if (e.key === "Enter") {
      e.preventDefault();
      filtered[selectedIndex]?.run();
    } else if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
  };

  return (
    <Dialog
      isOpen
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      width={560}
      maxHeight="72dvh"
      padding={0}
      purpose="info"
    >
      <div className="palette-shell" onKeyDown={handleKeyDown}>
        <div className="palette-search-bar">
          <Search size={16} className="palette-search-icon" aria-hidden="true" />
          <input
            ref={inputRef}
            type="text"
            className="palette-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Jump to pipeline, agent, camera, or action..."
            aria-label="Search Agent Office commands"
          />
          <Kbd keys="Esc" />
        </div>

        <div className="palette-results" role="listbox" aria-label="Commands">
          {filtered.length === 0 ? (
            <div className="palette-empty">
              No matching studio commands for &ldquo;{query}&rdquo;.
            </div>
          ) : (
            filtered.map((item, idx) => {
              const IconComp = item.icon;
              const prevGroup = idx > 0 ? filtered[idx - 1]?.group : null;
              const showGroup = item.group !== prevGroup;
              const isSelected = idx === selectedIndex;

              return (
                <React.Fragment key={item.id}>
                  {showGroup && (
                    <div className="palette-group-label">{item.group}</div>
                  )}
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    className="palette-item"
                    data-selected={isSelected ? "true" : undefined}
                    onMouseEnter={() => setSelectedIndex(idx)}
                    onClick={item.run}
                  >
                    <span
                      className="palette-item-icon"
                      style={
                        item.tint
                          ? {
                              background: `${item.tint}22`,
                              color: item.tint,
                              borderColor: `${item.tint}44`,
                            }
                          : undefined
                      }
                      aria-hidden="true"
                    >
                      <IconComp size={14} strokeWidth={2.2} />
                    </span>
                    <span className="palette-item-text">
                      <span className="palette-item-label">{item.label}</span>
                      <span className="palette-item-hint">{item.hint}</span>
                    </span>
                    {item.shortcut && <Kbd keys={item.shortcut} />}
                  </button>
                </React.Fragment>
              );
            })
          )}
        </div>

        <footer className="palette-footer">
          <span>
            <Kbd keys="↑" /> <Kbd keys="↓" /> navigate
          </span>
          <span>
            <Kbd keys="↵" /> run
          </span>
          <span>Agent Office Spatial Studio</span>
        </footer>
      </div>
    </Dialog>
  );
};

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = React.memo(
  ({ open, ...rest }) => {
    if (!open) return null;
    return <CommandPaletteContent {...rest} />;
  }
);

CommandPaletteModal.displayName = "CommandPaletteModal";
