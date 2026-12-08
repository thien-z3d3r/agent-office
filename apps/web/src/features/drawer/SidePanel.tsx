import React from "react";
import type { AgentRoleId } from "@agent-office/protocol";
import { TabList, Tab } from "@astryxdesign/core/TabList";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Icon } from "@astryxdesign/core/Icon";
import { Text } from "@astryxdesign/core/Text";
import { useOfficeStore } from "../../store/office-store.ts";
import type { DrawerTab } from "../../types/ui.ts";
import { ActivityPanel } from "../activity/EventFeed.tsx";
import { PipelinePanel } from "../pipeline/PipelinePanel.tsx";
import { WorkersPanel } from "./WorkersPanel.tsx";
import { TaskTablePanel } from "./TaskTablePanel.tsx";
import { SpendPanel } from "./SpendPanel.tsx";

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
        className="hud-surface hud-drawer"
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
              <Tab
                value="activity"
                panelId="drawer-panel-activity"
                label="Feed"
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
          ) : activeTab === "activity" ? (
            <ActivityPanel onInspectRole={onInspectRole} />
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
