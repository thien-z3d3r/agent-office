import React from "react";
import type { AgentRoleId, RoleConfig } from "@agent-office/protocol";
import { Badge } from "@astryxdesign/core/Badge";
import { useOfficeStore } from "../store/office-store.ts";
import { resolveModelForRole } from "../store/provider-catalog.ts";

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

const ROLE_MONOGRAM: Record<AgentRoleId, string> = {
  em: "EM",
  pm: "PM",
  tl: "TL",
  fe: "FE",
  be: "BE",
  qa: "QA",
  reviewer: "RV",
  devops: "DO",
};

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
    });
    const isWaiting = status === "waiting_approval";
    const isError = status === "error";
    const isWorking = ACTIVE_WORK_STATES.has(status);
    const monogram = ROLE_MONOGRAM[role.id] ?? role.id.slice(0, 2).toUpperCase();

    return (
      <li>
        <button
          type="button"
          className="hud-list-row studio-worker-row"
          data-selected={isSelected ? "true" : undefined}
          data-attention={isWaiting || isError ? "true" : undefined}
          data-active={isWorking ? "true" : undefined}
          aria-current={isSelected ? "true" : undefined}
          onClick={() => onInspect(role.id)}
        >
          <span
            className="studio-avatar"
            data-working={isWorking ? "true" : undefined}
            style={{
              background: `${role.tint}1f`,
              borderColor: `${role.tint}55`,
              color: role.tint,
            }}
            aria-hidden="true"
          >
            {monogram}
            {isWorking && (
              <span
                className="studio-avatar-pulse"
                style={{ background: role.tint }}
              />
            )}
          </span>

          <span className="hud-row-main">
            <span className="hud-row-head">
              <span className="hud-row-title">{role.title}</span>

              <span className="hud-row-status">
                {isWaiting ? (
                  <Badge variant="error" label="Needs you" />
                ) : isError ? (
                  <Badge variant="error" label="Error" />
                ) : isWorking ? (
                  <Badge variant="orange" label={status} />
                ) : (
                  <span
                    className="hud-status-quiet"
                    data-state={status === "done" ? "done" : undefined}
                  >
                    {status}
                  </span>
                )}
              </span>
            </span>

            <span className="hud-row-meta">
              <span className="hud-mono-tag">{resolvedModel}</span>
              {totalTokens > 0 && (
                <span className="studio-tok-chip">
                  {formatCompactTokens(totalTokens)} tok
                  {costUsd > 0 ? ` · $${costUsd.toFixed(3)}` : ""}
                </span>
              )}
              {roleModel && <span className="studio-override-dot">override</span>}
            </span>

            <span className="hud-row-sub" title={detail}>
              {detail}
            </span>
          </span>
        </button>
      </li>
    );
  }
);

WorkerRow.displayName = "WorkerRow";
