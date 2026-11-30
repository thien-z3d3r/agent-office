import React, { useMemo } from "react";
import type { AgentRoleId } from "@agent-office/protocol";
import {
  CommandPalette,
  CommandPaletteInput,
} from "@astryxdesign/core/CommandPalette";
import { HStack } from "@astryxdesign/core/HStack";
import { Kbd } from "@astryxdesign/core/Kbd";
import { Text } from "@astryxdesign/core/Text";
import {
  createStaticSource,
  type SearchableItem,
} from "@astryxdesign/core/Typeahead";
import { VStack } from "@astryxdesign/core/VStack";
import {
  Cpu,
  LayoutGrid,
  Moon,
  Play,
  Plus,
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

interface PaletteAuxData {
  group: "Workflows" | "Workspace" | "Inspect Agent";
  hint: string;
  keywords: string[];
  icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
  tint?: string;
  shortcut?: string;
  run: () => void;
}

type PaletteItem = SearchableItem<PaletteAuxData>;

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

  const items = useMemo<PaletteItem[]>(() => {
    const base: PaletteItem[] = [
      {
        id: "dispatch",
        label: "Dispatch New Task",
        auxiliaryData: {
          group: "Workflows",
          hint: "Assign ticket with Full AI Pipeline governance",
          keywords: ["ticket", "create", "new", "task", "dispatch", "submit"],
          icon: Plus,
          shortcut: "D",
          run: () => {
            onClose();
            onOpenDispatch();
          },
        },
      },
      {
        id: "pipeline-studio",
        label: "Open Full AI Pipeline Studio",
        auxiliaryData: {
          group: "Workflows",
          hint: "Inspect S0-S9 node canvas, Obsidian KPIs & Compound Lessons",
          keywords: ["pipeline", "studio", "board", "obsidian", "vault", "kpi", "compound"],
          icon: Workflow,
          shortcut: "P",
          run: () => {
            onClose();
            onOpenPipeline();
          },
        },
      },
      {
        id: "demo-full",
        label: "Replay Full AI Pipeline (S0-S9)",
        auxiliaryData: {
          group: "Workflows",
          hint: "Run complete v2.0 Pro RPI + FIC + Dual QA/QC showcase",
          keywords: ["demo", "replay", "full", "ai", "pipeline", "s0", "s9", "fixture"],
          icon: Play,
          run: () => {
            onClose();
            void replayFixture("full-ai-pipeline");
          },
        },
      },
      {
        id: "demo-s",
        label: "Replay Fast S-Ticket",
        auxiliaryData: {
          group: "Workflows",
          hint: "Single-engineer fix, review & ship",
          keywords: ["demo", "fast", "s-ticket", "fixture"],
          icon: Zap,
          run: () => {
            onClose();
            void replayFixture("s-ticket");
          },
        },
      },
      {
        id: "cam-office",
        label: "Camera: Office Overview",
        auxiliaryData: {
          group: "Workspace",
          hint: "Wide studio floor view across all 4 pods",
          keywords: ["camera", "office", "overview", "reset", "view"],
          icon: LayoutGrid,
          shortcut: "1",
          run: () => {
            onClose();
            onSelectCameraPreset("overview");
          },
        },
      },
      {
        id: "cam-standup",
        label: "Camera: Daily Standup",
        auxiliaryData: {
          group: "Workspace",
          hint: "Gather all 8 agents into the meeting room",
          keywords: ["camera", "standup", "meeting", "room", "sync"],
          icon: Users,
          shortcut: "2",
          run: () => {
            onClose();
            onSelectCameraPreset("meeting");
          },
        },
      },
      {
        id: "cam-loft",
        label: "Camera: Loft Telescope",
        auxiliaryData: {
          group: "Workspace",
          hint: "Elevated overlook above the studio",
          keywords: ["camera", "loft", "telescope", "overview"],
          icon: Telescope,
          shortcut: "3",
          run: () => {
            onClose();
            onSelectCameraPreset("telescope");
          },
        },
      },
      {
        id: "theme",
        label: nightMode ? "Switch to Day Studio Theme" : "Switch to Night Studio Theme",
        auxiliaryData: {
          group: "Workspace",
          hint: "Toggle warm porcelain daylight and twilight obsidian modes",
          keywords: ["theme", "dark", "light", "day", "night", "mode"],
          icon: nightMode ? Sun : Moon,
          shortcut: "N",
          run: () => {
            onClose();
            onToggleNightMode();
          },
        },
      },
      {
        id: "drawer",
        label: "Toggle Workspace Inspector Drawer",
        auxiliaryData: {
          group: "Workspace",
          hint: "Show or hide Squad, Pipeline & Queue side panel",
          keywords: ["drawer", "sidebar", "panel", "toggle", "hide", "show"],
          icon: LayoutGrid,
          shortcut: "B",
          run: () => {
            onClose();
            onToggleDrawer();
          },
        },
      },
      {
        id: "models",
        label: "Open Model Catalog & Overrides",
        auxiliaryData: {
          group: "Workspace",
          hint: "Assign models per role across active provider",
          keywords: ["models", "catalog", "override", "gemini", "claude", "openai", "kimi"],
          icon: Cpu,
          run: () => {
            onClose();
            openSettingsModal("models");
          },
        },
      },
      {
        id: "providers",
        label: "Open Providers & OAuth Settings",
        auxiliaryData: {
          group: "Workspace",
          hint: "Manage runtimes, jcode OAuth, and encrypted API keys",
          keywords: ["settings", "providers", "oauth", "keys", "credentials"],
          icon: Settings,
          run: () => {
            onClose();
            openSettingsModal("credentials");
          },
        },
      },
    ];

    for (const role of roles) {
      base.push({
        id: `role-${role.id}`,
        label: `${role.id.toUpperCase()} · ${role.title}`,
        auxiliaryData: {
          group: "Inspect Agent",
          hint: "Open laptop terminal stream & worktree diff",
          keywords: [role.id, role.title, "agent", "inspect", "terminal"],
          icon: Users,
          tint: role.tint,
          run: () => {
            onClose();
            onInspectRole(role.id);
          },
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

  const itemsById = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items]
  );

  const searchSource = useMemo(
    () =>
      createStaticSource(items, {
        keywords: (item) => [
          ...(item.auxiliaryData?.keywords ?? []),
          item.auxiliaryData?.hint ?? "",
        ],
      }),
    [items]
  );

  return (
    <CommandPalette
      isOpen
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      searchSource={searchSource}
      label="Agent Office commands"
      width={560}
      maxHeight="72dvh"
      emptySearchText="No matching studio commands."
      onValueChange={(id) => {
        itemsById.get(id)?.auxiliaryData?.run();
      }}
      input={
        <CommandPaletteInput
          placeholder="Jump to pipeline, agent, camera, or action..."
          label="Search Agent Office commands"
        />
      }
      renderItem={(item) => {
        const aux = item.auxiliaryData;
        if (!aux) return item.label;
        const IconComp = aux.icon;

        return (
          <HStack gap={2} vAlign="center" hAlign="between" width="100%">
            <HStack gap={2} vAlign="center" style={{ minWidth: 0, flex: 1 }}>
              <span
                className="palette-item-icon"
                style={
                  aux.tint
                    ? {
                        background: `${aux.tint}22`,
                        color: aux.tint,
                        borderColor: `${aux.tint}44`,
                      }
                    : undefined
                }
                aria-hidden="true"
              >
                <IconComp size={14} strokeWidth={2.2} />
              </span>
              <VStack gap={0.5} style={{ minWidth: 0, flex: 1 }}>
                <Text type="label" weight="medium">
                  {item.label}
                </Text>
                <Text type="supporting">{aux.hint}</Text>
              </VStack>
            </HStack>
            {aux.shortcut && <Kbd keys={aux.shortcut} />}
          </HStack>
        );
      }}
    />
  );
};

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = React.memo(
  ({ open, ...rest }) => {
    if (!open) return null;
    return <CommandPaletteContent {...rest} />;
  }
);

CommandPaletteModal.displayName = "CommandPaletteModal";
