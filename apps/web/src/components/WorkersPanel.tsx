import React, { useMemo, useState } from "react";
import type { AgentRoleId, RoleConfig } from "@agent-office/protocol";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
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
        <div className="studio-squad-header">
          <div className="studio-squad-stats">
            <span className="studio-squad-count">
              {squadSummary.active > 0
                ? `${squadSummary.active} running`
                : squadSummary.done > 0
                  ? `${squadSummary.done}/${roles.length} shipped`
                  : `${roles.length} seats ready`}
            </span>
            <span className="studio-squad-tok">
              {squadSummary.tokens > 0
                ? `${(squadSummary.tokens / 1000).toFixed(1)}k tok`
                : "Standby"}
            </span>
          </div>
          <div
            className="studio-squad-segments"
            role="group"
            aria-label="Squad status bar"
          >
            {roles.map((r) => {
              const st = agents[r.id]?.status ?? "idle";
              const isLit = st !== "idle";
              const isSelected = r.id === selectedRoleId;
              const statusLabel = st.replace(/_/g, " ");
              return (
                <button
                  key={r.id}
                  type="button"
                  className="studio-squad-seg"
                  data-state={st}
                  data-selected={isSelected ? "true" : undefined}
                  title={`${r.title} (${r.id.toUpperCase()}) - ${statusLabel}`}
                  aria-label={`Inspect ${r.title} (${statusLabel})`}
                  aria-pressed={isSelected}
                  onClick={() => onInspectRole(r.id)}
                  style={{
                    background: isLit ? r.tint : undefined,
                    opacity: isSelected
                      ? 1
                      : st === "done"
                        ? 0.55
                        : isLit
                          ? 1
                          : 0.28,
                    boxShadow: isSelected ? `0 0 0 1px ${r.tint}` : undefined,
                  }}
                />
              );
            })}
          </div>
          <div
            role="group"
            aria-label="Filter workers"
            className="studio-filter-row"
          >
            {(
              [
                { id: "all", label: `All (${roles.length})` },
                { id: "active", label: `Active (${squadSummary.active})` },
              ] as const
            ).map((chip) => {
              const isActive = filterMode === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  className="studio-filter-chip"
                  data-active={isActive ? "true" : undefined}
                  aria-pressed={isActive}
                  onClick={() => setFilterMode(chip.id)}
                >
                  {chip.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="hud-drawer-scroll">
          {approvalsCount > 0 && firstWaitingAgentId && (
            <div style={{ marginBottom: "var(--spacing-2)" }}>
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
            </div>
          )}

          {visibleRoles.length === 0 ? (
            <div
              style={{
                padding: "18px 12px",
                textAlign: "center",
                fontSize: "0.75rem",
                color: "var(--color-text-secondary)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "8px",
              }}
            >
              <span>No active workers right now.</span>
              <Button
                size="sm"
                variant="secondary"
                label="Show all workers"
                onClick={() => setFilterMode("all")}
              />
            </div>
          ) : (
            <ul className="hud-list">
              {visibleRoles.map((role) => (
                <WorkerRow
                  key={role.id}
                  role={role}
                  isSelected={role.id === selectedRoleId}
                  onInspect={onInspectRole}
                />
              ))}
            </ul>
          )}
        </div>
      </section>
    );
  }
);

WorkersPanel.displayName = "WorkersPanel";
