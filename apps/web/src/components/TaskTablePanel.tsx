import React, { useMemo, useState } from "react";
import type { AgentRoleId } from "@agent-office/protocol";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Icon } from "@astryxdesign/core/Icon";
import { ListChecks, Plus, Search, X } from "lucide-react";
import { useOfficeStore } from "../store/office-store.ts";
import {
  PROVIDER_META_BY_ID,
  resolveEffectiveDefaultModel,
  resolveModelForRole,
} from "../store/provider-catalog.ts";

export interface TaskTablePanelProps {
  onOpenDispatch: () => void;
  onInspectRole: (roleId: AgentRoleId) => void;
}

export const TaskTablePanel: React.FC<TaskTablePanelProps> = React.memo(
  ({ onOpenDispatch, onInspectRole }) => {
    const activeProvider = useOfficeStore((s) => s.snapshot.activeProvider);
    const activeRuntime = useOfficeStore((s) => s.snapshot.activeRuntime);
    const activeModel = useOfficeStore((s) => s.snapshot.activeModel ?? null);
    const roleModels = useOfficeStore((s) => s.snapshot.roleModels);
    const catalogDefault = useOfficeStore(
      (s) =>
        s.modelCatalogByProvider[s.snapshot.activeProvider]?.defaultModel ??
        null
    );
    const taskTable = useOfficeStore((s) => s.snapshot.taskTable);
    const selectedRoleId = useOfficeStore((s) => s.selectedRoleId);
    const setSelectedTicket = useOfficeStore((s) => s.setSelectedTicket);

    const [statusFilter, setStatusFilter] = useState<
      "all" | "running" | "done" | "failed"
    >("all");
    const [searchQuery, setSearchQuery] = useState("");

    const taskTableRows = useMemo(
      () => Object.values(taskTable).sort((a, b) => a.order - b.order),
      [taskTable]
    );

    const taskStats = useMemo(() => {
      let running = 0;
      let done = 0;
      let failed = 0;
      for (const row of taskTableRows) {
        if (row.status === "running") running += 1;
        else if (row.status === "done") done += 1;
        else if (row.status === "failed") failed += 1;
      }
      const total = taskTableRows.length;
      const pct = total > 0 ? Math.round((done / total) * 100) : 0;
      return { total, running, done, failed, pct };
    }, [taskTableRows]);

    const filteredRows = useMemo(() => {
      const q = searchQuery.trim().toLowerCase();
      return taskTableRows.filter((row) => {
        if (statusFilter !== "all" && row.status !== statusFilter) {
          return false;
        }
        if (!q) return true;
        return (
          row.title.toLowerCase().includes(q) ||
          row.role.toLowerCase().includes(q) ||
          row.artifactOrCmd.toLowerCase().includes(q) ||
          `#${row.order}`.includes(q) ||
          (row.model ? row.model.toLowerCase().includes(q) : false)
        );
      });
    }, [taskTableRows, statusFilter, searchQuery]);

    const effectiveDefaultModel = resolveEffectiveDefaultModel(
      activeProvider,
      activeModel,
      catalogDefault
    );

    const hasActiveFilters =
      statusFilter !== "all" || searchQuery.trim().length > 0;

    return (
      <section
        id="drawer-panel-tasks"
        role="tabpanel"
        className="hud-drawer-body"
        aria-label="Task table and sub-agent spawner"
      >
        <div className="hud-task-context">
          <span>
            {PROVIDER_META_BY_ID[activeProvider].shortLabel} ({activeRuntime})
          </span>
          <span className="hud-mono-tag">{effectiveDefaultModel}</span>
        </div>

        {taskStats.total > 0 && (
          <div className="studio-task-controls">
            <div className="studio-task-progress-row">
              <span className="studio-squad-count">
                {taskStats.done}/{taskStats.total} done ({taskStats.pct}%)
              </span>
              <span>
                {taskStats.running > 0 ? `${taskStats.running} running` : ""}
                {taskStats.running > 0 && taskStats.failed > 0 ? " · " : ""}
                {taskStats.failed > 0 ? `${taskStats.failed} failed` : ""}
              </span>
            </div>
            <div
              role="progressbar"
              aria-label="Task completion progress"
              aria-valuenow={taskStats.pct}
              aria-valuemin={0}
              aria-valuemax={100}
              className="studio-task-progress-track"
            >
              {taskStats.done > 0 && (
                <div
                  className="studio-task-progress-fill"
                  data-tone="success"
                  style={{ width: `${(taskStats.done / taskStats.total) * 100}%` }}
                />
              )}
              {taskStats.running > 0 && (
                <div
                  className="studio-task-progress-fill"
                  data-tone="warning"
                  style={{ width: `${(taskStats.running / taskStats.total) * 100}%` }}
                />
              )}
              {taskStats.failed > 0 && (
                <div
                  className="studio-task-progress-fill"
                  data-tone="error"
                  style={{ width: `${(taskStats.failed / taskStats.total) * 100}%` }}
                />
              )}
            </div>

            <div
              role="group"
              aria-label="Filter tasks by status"
              className="studio-filter-row"
            >
              {(
                [
                  { id: "all", label: `All (${taskStats.total})` },
                  { id: "running", label: `Running (${taskStats.running})` },
                  { id: "done", label: `Done (${taskStats.done})` },
                  { id: "failed", label: `Failed (${taskStats.failed})` },
                ] as const
              ).map((chip) => {
                const isActive = statusFilter === chip.id;
                return (
                  <button
                    key={chip.id}
                    type="button"
                    className="studio-filter-chip"
                    data-active={isActive ? "true" : undefined}
                    aria-pressed={isActive}
                    onClick={() => setStatusFilter(chip.id)}
                  >
                    {chip.label}
                  </button>
                );
              })}
            </div>

            <div className="studio-search-wrap">
              <span aria-hidden="true" className="studio-search-icon">
                <Search size={12} />
              </span>
              <input
                type="search"
                className="studio-search-input"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search tasks, role, or command..."
                aria-label="Search tasks"
              />
              {searchQuery && (
                <button
                  type="button"
                  className="studio-search-clear"
                  aria-label="Clear search"
                  onClick={() => setSearchQuery("")}
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>
        )}

        <div className="hud-drawer-scroll">
          {taskTableRows.length === 0 ? (
            <EmptyState
              isCompact
              icon={<Icon icon={ListChecks} size="lg" />}
              title="No active sub-agent tasks"
              description={`Dispatch a ticket or run a demo workflow so ${PROVIDER_META_BY_ID[activeProvider].shortLabel} spawns role sub-agents.`}
              actions={
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Icon icon={Plus} />}
                  label="Dispatch First Task"
                  onClick={onOpenDispatch}
                />
              }
            />
          ) : filteredRows.length === 0 ? (
            <div className="studio-empty-filter">
              <span>No tasks match the current filter.</span>
              {hasActiveFilters && (
                <Button
                  size="sm"
                  variant="secondary"
                  label="Clear filters"
                  onClick={() => {
                    setStatusFilter("all");
                    setSearchQuery("");
                  }}
                />
              )}
            </div>
          ) : (
            <ul className="hud-list">
              {filteredRows.map((row) => {
                const isSelected = selectedRoleId === row.role;
                const rowModel =
                  row.model ??
                  resolveModelForRole({
                    provider: row.provider,
                    roleId: row.role,
                    activeModel,
                    roleModels,
                    catalogDefault,
                  });

                return (
                  <li key={row.id}>
                    <button
                      type="button"
                      className="hud-list-row"
                      data-selected={isSelected ? "true" : undefined}
                      aria-current={isSelected ? "true" : undefined}
                      onClick={() => {
                        setSelectedTicket(row.ticketId);
                        onInspectRole(row.role);
                      }}
                    >
                      <span className="hud-row-main">
                        <span className="hud-row-head">
                          <span className="hud-row-title" title={row.title}>
                            #{row.order} [{row.role.toUpperCase()}] {row.title}
                          </span>
                          <span className="hud-row-status">
                            {row.status === "failed" ? (
                              <Badge variant="error" label="Failed" />
                            ) : row.status === "running" ? (
                              <Badge variant="orange" label="Running" />
                            ) : (
                              <span
                                className="hud-status-quiet"
                                data-state={
                                  row.status === "done" ? "done" : undefined
                                }
                              >
                                {row.status}
                              </span>
                            )}
                          </span>
                        </span>

                        <span className="hud-row-meta">
                          <span className="hud-mono-tag">{rowModel}</span>
                          <span className="hud-row-sub">
                            {row.artifactOrCmd}
                          </span>
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>
    );
  }
);

TaskTablePanel.displayName = "TaskTablePanel";
