import React, { useMemo, useState } from "react";
import type { AgentRoleId, RoleConfig } from "@agent-office/protocol";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { HStack } from "@astryxdesign/core/HStack";
import { List } from "@astryxdesign/core/List";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { useShallow } from "zustand/react/shallow";
import { useOfficeStore } from "../../store/office-store.ts";
import { WorkerRow } from "./WorkerRow.tsx";

function sortRolesNeedingApprovalFirst(
  roles: RoleConfig[],
  waitingIdsKey: string
): RoleConfig[] {
  if (!waitingIdsKey) return roles;
  const waiting = new Set(waitingIdsKey.split(","));
  return [...roles].sort(
    (a, b) => (waiting.has(a.id) ? 0 : 1) - (waiting.has(b.id) ? 0 : 1)
  );
}

export interface WorkersPanelProps {
  onInspectRole: (roleId: AgentRoleId) => void;
}

export const WorkersPanel: React.FC<WorkersPanelProps> = React.memo(
  ({ onInspectRole }) => {
    const roles = useOfficeStore((s) => s.roles);
    const selectedRoleId = useOfficeStore((s) => s.selectedRoleId);

    // Subscribe only to primitive status/token fields so streaming agent.text deltas never trigger drawer re-renders.
    const squadMetrics = useOfficeStore(
      useShallow((s) => {
        let active = 0;
        let done = 0;
        let tokens = 0;
        let waitingIdsKey = "";
        let activeIdsKey = "";

        for (const role of s.roles) {
          const ag = s.snapshot.agents[role.id];
          if (!ag) continue;
          tokens += ag.inTok + ag.outTok;
          if (ag.status === "waiting_approval") {
            waitingIdsKey = waitingIdsKey ? `${waitingIdsKey},${role.id}` : role.id;
          }
          if (ag.status === "done") {
            done += 1;
          } else if (ag.status !== "idle") {
            active += 1;
            activeIdsKey = activeIdsKey ? `${activeIdsKey},${role.id}` : role.id;
          }
        }

        let approvalsCount = 0;
        let firstWaitingAgentId: AgentRoleId | null = null;
        for (const id in s.snapshot.approvals) {
          approvalsCount += 1;
          if (!firstWaitingAgentId) {
            firstWaitingAgentId = s.snapshot.approvals[id]?.agentId ?? null;
          }
        }

        return {
          active,
          done,
          tokens,
          waitingIdsKey,
          activeIdsKey,
          approvalsCount,
          firstWaitingAgentId,
        };
      })
    );

    const [filterMode, setFilterMode] = useState<"all" | "active">("all");

    const sortedRoles = useMemo(
      () => sortRolesNeedingApprovalFirst(roles, squadMetrics.waitingIdsKey),
      [roles, squadMetrics.waitingIdsKey]
    );

    const visibleRoles = useMemo(() => {
      if (filterMode === "all") return sortedRoles;
      if (!squadMetrics.activeIdsKey) return [];
      const activeSet = new Set(squadMetrics.activeIdsKey.split(","));
      return sortedRoles.filter((role) => activeSet.has(role.id));
    }, [sortedRoles, squadMetrics.activeIdsKey, filterMode]);

    return (
      <section
        id="drawer-panel-workers"
        role="tabpanel"
        className="hud-drawer-body"
        aria-label="Workers in the office"
      >
        <VStack gap={2} className="studio-task-controls">
          <HStack gap={2} vAlign="center" hAlign="between">
            <Text type="supporting" weight="semibold">
              {squadMetrics.active > 0
                ? `${squadMetrics.active} running`
                : squadMetrics.done > 0
                  ? `${squadMetrics.done}/${roles.length} shipped`
                  : `${roles.length} seats ready`}
            </Text>
            <Text type="supporting" hasTabularNumbers>
              {squadMetrics.tokens > 0
                ? `${(squadMetrics.tokens / 1000).toFixed(1)}k tok`
                : "Standby"}
            </Text>
          </HStack>

          <SegmentedControl
            size="sm"
            layout="fill"
            label="Filter workers"
            value={filterMode}
            onChange={(value) => setFilterMode(value as "all" | "active")}
          >
            <SegmentedControlItem value="all" label={`All (${roles.length})`} />
            <SegmentedControlItem
              value="active"
              label={`Active (${squadMetrics.active})`}
            />
          </SegmentedControl>
        </VStack>

        <div className="hud-drawer-scroll">
          <VStack gap={2}>
            {squadMetrics.approvalsCount > 0 && squadMetrics.firstWaitingAgentId && (
              <Banner
                status="error"
                title={`${squadMetrics.approvalsCount} waiting on Director`}
                endContent={
                  <Button
                    size="sm"
                    variant="secondary"
                    label="Inspect"
                    onClick={() =>
                      onInspectRole(squadMetrics.firstWaitingAgentId!)
                    }
                  />
                }
              />
            )}

            {visibleRoles.length === 0 ? (
              <EmptyState
                isCompact
                title="No active workers right now."
                actions={
                  <Button
                    size="sm"
                    variant="secondary"
                    label="Show all workers"
                    onClick={() => setFilterMode("all")}
                  />
                }
              />
            ) : (
              <List density="compact" hasDividers>
                {visibleRoles.map((role) => (
                  <WorkerRow
                    key={role.id}
                    role={role}
                    isSelected={role.id === selectedRoleId}
                    onInspect={onInspectRole}
                  />
                ))}
              </List>
            )}
          </VStack>
        </div>
      </section>
    );
  }
);

WorkersPanel.displayName = "WorkersPanel";
