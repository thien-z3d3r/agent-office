import React from "react";
import type { AgentRoleId, RoleConfig } from "@agent-office/protocol";
import { Avatar, AvatarStatusDot } from "@astryxdesign/core/Avatar";
import { Badge } from "@astryxdesign/core/Badge";
import { HStack } from "@astryxdesign/core/HStack";
import { ListItem } from "@astryxdesign/core/List";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { useOfficeStore } from "../../store/office-store.ts";
import { resolveModelForRole } from "../../store/provider-catalog.ts";

export interface WorkerRowProps {
  role: RoleConfig;
  isSelected: boolean;
  onInspect: (roleId: AgentRoleId) => void;
}

const ACTIVE_WORK_STATES = new Set([
  "thinking",
  "writing",
  "reading",
  "executing",
  "browsing",
  "testing",
  "web",
  "standup",
  "handoff",
]);

function formatCompactTokens(total: number): string {
  if (total >= 1_000_000) return `${(total / 1_000_000).toFixed(1)}M`;
  if (total >= 1_000) return `${(total / 1_000).toFixed(1)}k`;
  return String(total);
}

export const WorkerRow: React.FC<WorkerRowProps> = React.memo(
  ({ role, isSelected, onInspect }) => {
    const activeProvider = useOfficeStore((s) => s.snapshot.activeProvider);
    const activeModel = useOfficeStore((s) => s.snapshot.activeModel ?? null);
    const roleModel = useOfficeStore(
      (s) => s.snapshot.roleModels?.[role.id] ?? null
    );
    const catalogDefault = useOfficeStore(
      (s) =>
        s.modelCatalogByProvider[s.snapshot.activeProvider]?.defaultModel ??
        null
    );
    const catalogModels = useOfficeStore(
      (s) => s.modelCatalogByProvider[s.snapshot.activeProvider]?.models
    );
    const status = useOfficeStore(
      (s) => s.snapshot.agents[role.id]?.status ?? "idle"
    );
    const detail = useOfficeStore(
      (s) => s.snapshot.agents[role.id]?.detail ?? "Ready at desk"
    );
    const totalTokens = useOfficeStore((s) => {
      const ag = s.snapshot.agents[role.id];
      return ag ? ag.inTok + ag.outTok : 0;
    });
    const costUsd = useOfficeStore(
      (s) => s.snapshot.agents[role.id]?.costUsd ?? 0
    );

    const resolvedModel = resolveModelForRole({
      provider: activeProvider,
      roleId: role.id,
      activeModel,
      roleModels: roleModel ? { [role.id]: roleModel } : null,
      catalogDefault,
      catalogModels,
    });
    const isWaiting = status === "waiting_approval";
    const isError = status === "error";
    const isWorking = ACTIVE_WORK_STATES.has(status);
    const statusLabel = status.replace(/_/g, " ");

    return (
      <ListItem
        itemKey={role.id}
        align="first-line"
        isSelected={isSelected}
        onClick={() => onInspect(role.id)}
        startContent={
          <Avatar
            name={role.title}
            size="sm"
            tooltip={false}
            status={
              <AvatarStatusDot
                variant={
                  isWaiting || isError
                    ? "error"
                    : isWorking
                      ? "success"
                      : "neutral"
                }
                label={statusLabel}
              />
            }
          />
        }
        label={role.title}
        description={
          <VStack gap={0}>
            <HStack gap={2} vAlign="center" wrap="wrap">
              <Text type="supporting" hasTabularNumbers>
                {resolvedModel}
              </Text>
              {totalTokens > 0 && (
                <Text type="supporting" hasTabularNumbers>
                  {formatCompactTokens(totalTokens)} tok
                  {costUsd > 0 ? ` · $${costUsd.toFixed(3)}` : ""}
                </Text>
              )}
              {roleModel && <Text type="supporting">override</Text>}
            </HStack>
            <Text type="supporting">{detail}</Text>
          </VStack>
        }
        endContent={
          isWaiting ? (
            <Badge variant="error" label="Needs you" />
          ) : isError ? (
            <Badge variant="error" label="Error" />
          ) : (
            <Text type="supporting">{statusLabel}</Text>
          )
        }
      />
    );
  }
);

WorkerRow.displayName = "WorkerRow";
