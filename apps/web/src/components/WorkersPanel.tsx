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
import { useOfficeStore } from "../store/office-store.ts";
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
    const agents = useOfficeStore((s) => s.snapshot.agents);
    const approvalsCount = useOfficeStore((s) => {
      let count = 0;
      for (const _ in s.snapshot.approvals) count += 1;
      return count;
    });
    const firstWaitingAgentId = useOfficeStore((s) => {
      for (const id in s.snapshot.approvals) {
        return s.snapshot.approvals[id]?.agentId ?? null;
      }
      return null;
    });
    const waitingIdsKey = useOfficeStore((s) => {
      let key = "";
      for (const role of s.roles) {
        if (s.snapshot.agents[role.id]?.status === "waiting_approval") {
          key = key ? `${key},${role.id}` : role.id;
        }
      }
      return key;
    });

    const [filterMode, setFilterMode] = useState<"all" | "active">("all");

    const sortedRoles = useMemo(
      () => sortRolesNeedingApprovalFirst(roles, waitingIdsKey),
      [roles, waitingIdsKey]
    );

    const squadSummary = useMemo(() => {
      let active = 0;
      let done = 0;
      let tokens = 0;
      for (const role of roles) {
        const ag = agents[role.id];
        if (!ag) continue;
        tokens += ag.inTok + ag.outTok;
        if (ag.status === "done") done += 1;
        else if (ag.status !== "idle") active += 1;
      }
      return { active, done, tokens };
    }, [roles, agents]);

    const visibleRoles = useMemo(() => {
      if (filterMode === "all") return sortedRoles;
      return sortedRoles.filter((role) => {
        const st = agents[role.id]?.status ?? "idle";
        return st !== "idle" && st !== "done";
      });
    }, [sortedRoles, agents, filterMode]);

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
              {squadSummary.active > 0
                ? `${squadSummary.active} running`
                : squadSummary.done > 0
                  ? `${squadSummary.done}/${roles.length} shipped`
                  : `${roles.length} seats ready`}
            </Text>
            <Text type="supporting" hasTabularNumbers>
              {squadSummary.tokens > 0
                ? `${(squadSummary.tokens / 1000).toFixed(1)}k tok`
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
              label={`Active (${squadSummary.active})`}
            />
          </SegmentedControl>
        </VStack>

        <div className="hud-drawer-scroll">
          <VStack gap={2}>
            {approvalsCount > 0 && firstWaitingAgentId && (
              <Banner
                status="error"
                title={`${approvalsCount} waiting on Director`}
                endContent={
                  <Button
                    size="sm"
                    variant="secondary"
                    label="Inspect"
                    onClick={() => onInspectRole(firstWaitingAgentId)}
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
