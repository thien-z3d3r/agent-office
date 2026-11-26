import React from "react";
import type { AgentRoleId } from "@agent-office/protocol";
import { TabList, Tab } from "@astryxdesign/core/TabList";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Icon } from "@astryxdesign/core/Icon";
import { Text } from "@astryxdesign/core/Text";
import { useOfficeStore } from "../store/office-store.ts";
import { WorkersPanel } from "./WorkersPanel.tsx";
import { PipelinePanel } from "./PipelinePanel.tsx";
import { TaskTablePanel } from "./TaskTablePanel.tsx";
import { SpendPanel } from "./SpendPanel.tsx";

export type DrawerTab = "workers" | "pipeline" | "tasks";

export interface SidePanelProps {
  open: boolean;
  activeTab: DrawerTab;
  onTabChange: (tab: DrawerTab) => void;
  onClose: () => void;
  onInspectRole: (roleId: AgentRoleId) => void;
  onOpenDispatch: () => void;
  onOpenPipeline: () => void;
}

export const SidePanel: React.FC<SidePanelProps> = React.memo(
  ({
    open,
    activeTab,
    onTabChange,
    onClose,
    onInspectRole,
    onOpenDispatch,
    onOpenPipeline,
  }) => {
    const rolesCount = useOfficeStore((s) => s.roles.length);
    const pipelineCount = useOfficeStore((s) => {
      let count = 0;
      for (const _ in s.snapshot.pipelines) count += 1;
      return count;
    });
    const taskCount = useOfficeStore((s) => {
      let count = 0;
      for (const _ in s.snapshot.taskTable) count += 1;
      return count;
    });

    if (!open) {
      return null;
    }

    return (
      <aside
        id="office-panels"
        tabIndex={-1}
        className="hud-surface hud-drawer hud-enter"
        aria-label="Office workspace inspector"
      >
        <div className="hud-drawer-header">
          <div className="hud-drawer-tabs">
            <TabList
              role="tablist"
              size="sm"
              layout="fill"
              value={activeTab}
              onChange={(val) => onTabChange(val as DrawerTab)}
            >
              <Tab
                value="workers"
                panelId="drawer-panel-workers"
                label="Workers"
                endContent={
                  <Text type="supporting" hasTabularNumbers>
                    {rolesCount}
                  </Text>
                }
              />
              <Tab
                value="pipeline"
                panelId="drawer-panel-pipeline"
                label="Pipeline"
                endContent={
                  pipelineCount > 0 ? (
                    <Text type="supporting" hasTabularNumbers>
                      {pipelineCount}
                    </Text>
                  ) : undefined
                }
              />
              <Tab
                value="tasks"
                panelId="drawer-panel-tasks"
                label="Tasks"
                endContent={
                  taskCount > 0 ? (
                    <Text type="supporting" hasTabularNumbers>
                      {taskCount}
                    </Text>
                  ) : undefined
                }
              />
            </TabList>
          </div>

          <IconButton
            size="sm"
            variant="ghost"
            icon={<Icon icon="close" size="xsm" />}
            label="Hide workspace panel"
            tooltip="Hide panel"
            onClick={onClose}
          />
        </div>

        <div className="hud-drawer-body">
          {activeTab === "workers" ? (
            <WorkersPanel onInspectRole={onInspectRole} />
          ) : activeTab === "pipeline" ? (
            <PipelinePanel
              onInspectRole={onInspectRole}
              onOpenBoard={onOpenPipeline}
            />
          ) : (
            <TaskTablePanel
              onOpenDispatch={onOpenDispatch}
              onInspectRole={onInspectRole}
            />
          )}
        </div>

        <SpendPanel />
      </aside>
    );
  }
);

SidePanel.displayName = "SidePanel";
