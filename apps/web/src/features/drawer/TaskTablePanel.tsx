import React, { useMemo, useState } from "react";
import type { AgentRoleId } from "@agent-office/protocol";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { List, ListItem } from "@astryxdesign/core/List";
import { ProgressBar } from "@astryxdesign/core/ProgressBar";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { Selector } from "@astryxdesign/core/Selector";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { ListChecks, Plus, Search } from "lucide-react";
import { useOfficeStore } from "../../store/office-store.ts";
import {
  PROVIDER_META_BY_ID,
  resolveEffectiveDefaultModel,
  resolveModelForRole,
} from "../../store/provider-catalog.ts";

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

    const [ticketFilter, setTicketFilter] = useState<string>("all");
    const [statusFilter, setStatusFilter] = useState<
      "all" | "running" | "done" | "failed"
    >("all");
    const [searchQuery, setSearchQuery] = useState("");

    const allTaskRows = useMemo(
      () =>
        Object.values(taskTable).sort((a, b) => {
          if (a.ticketId !== b.ticketId) {
            return b.ticketId.localeCompare(a.ticketId, undefined, {
              numeric: true,
            });
          }
          return a.order - b.order;
        }),
      [taskTable]
    );

    const ticketIds = useMemo(() => {
      const seen = new Set<string>();
      for (const row of allTaskRows) {
        seen.add(row.ticketId);
      }
      return Array.from(seen);
    }, [allTaskRows]);

    const effectiveTicketFilter =
      ticketFilter !== "all" && ticketIds.includes(ticketFilter)
        ? ticketFilter
        : "all";

    const ticketScopedRows = useMemo(() => {
      if (effectiveTicketFilter === "all") return allTaskRows;
      return allTaskRows.filter((row) => row.ticketId === effectiveTicketFilter);
    }, [allTaskRows, effectiveTicketFilter]);

    const taskStats = useMemo(() => {
      let running = 0;
      let done = 0;
      let failed = 0;
      for (const row of ticketScopedRows) {
        if (row.status === "running") running += 1;
        else if (row.status === "done") done += 1;
        else if (row.status === "failed") failed += 1;
      }
      const total = ticketScopedRows.length;
      const pct = total > 0 ? Math.round((done / total) * 100) : 0;
      return { total, running, done, failed, pct };
    }, [ticketScopedRows]);

    const filteredRows = useMemo(() => {
      const q = searchQuery.trim().toLowerCase();
      return ticketScopedRows.filter((row) => {
        if (statusFilter !== "all" && row.status !== statusFilter) {
          return false;
        }
        if (!q) return true;
        return (
          row.title.toLowerCase().includes(q) ||
          row.role.toLowerCase().includes(q) ||
          row.ticketId.toLowerCase().includes(q) ||
          row.artifactOrCmd.toLowerCase().includes(q) ||
          `#${row.order}`.includes(q) ||
          (row.model ? row.model.toLowerCase().includes(q) : false)
        );
      });
    }, [ticketScopedRows, statusFilter, searchQuery]);

    const effectiveDefaultModel = resolveEffectiveDefaultModel(
      activeProvider,
      activeModel,
      catalogDefault
    );

    const hasActiveFilters =
      effectiveTicketFilter !== "all" ||
      statusFilter !== "all" ||
      searchQuery.trim().length > 0;

    return (
      <section
        id="drawer-panel-tasks"
        role="tabpanel"
        className="hud-drawer-body"
        aria-label="Task table and sub-agent spawner"
      >
        <HStack gap={2} vAlign="center" hAlign="between" className="hud-task-context">
          <Text type="supporting">
            {PROVIDER_META_BY_ID[activeProvider].shortLabel} ({activeRuntime})
          </Text>
          <Text type="supporting" hasTabularNumbers>
            {effectiveDefaultModel}
          </Text>
        </HStack>

        {allTaskRows.length > 0 && (
          <VStack gap={2} className="studio-task-controls">
            {ticketIds.length > 1 && (
              <Selector
                label="Filter by ticket"
                isLabelHidden
                size="sm"
                width="100%"
                value={effectiveTicketFilter}
                options={[
                  { value: "all", label: `All tickets (${ticketIds.length})` },
                  ...ticketIds.map((id) => ({ value: id, label: id })),
                ]}
                onChange={setTicketFilter}
              />
            )}

            <HStack gap={2} vAlign="center" hAlign="between">
              <Text type="supporting" weight="semibold" hasTabularNumbers>
                {taskStats.done}/{taskStats.total} done ({taskStats.pct}%)
              </Text>
              <Text type="supporting" hasTabularNumbers>
                {taskStats.running > 0 ? `${taskStats.running} running` : ""}
                {taskStats.running > 0 && taskStats.failed > 0 ? " · " : ""}
                {taskStats.failed > 0 ? `${taskStats.failed} failed` : ""}
              </Text>
            </HStack>

            <ProgressBar
              label="Task completion progress"
              isLabelHidden
              value={taskStats.pct}
              max={100}
              variant={
                taskStats.failed > 0
                  ? "error"
                  : taskStats.done === taskStats.total
                    ? "success"
                    : "accent"
              }
            />

            <SegmentedControl
              size="sm"
              layout="fill"
              label="Filter tasks by status"
              value={statusFilter}
              onChange={(value) =>
                setStatusFilter(value as "all" | "running" | "done" | "failed")
              }
            >
              <SegmentedControlItem value="all" label={`All (${taskStats.total})`} />
              <SegmentedControlItem
                value="running"
                label={`Run (${taskStats.running})`}
              />
              <SegmentedControlItem value="done" label={`Done (${taskStats.done})`} />
              <SegmentedControlItem
                value="failed"
                label={`Fail (${taskStats.failed})`}
              />
            </SegmentedControl>

            <TextInput
              type="search"
              size="sm"
              label="Search tasks"
              isLabelHidden
              startIcon={<Icon icon={Search} size="sm" />}
              value={searchQuery}
              onChange={setSearchQuery}
              placeholder="Search tasks, role, or command..."
              hasClear
            />
          </VStack>
        )}

        <div className="hud-drawer-scroll">
          {allTaskRows.length === 0 ? (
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
            <EmptyState
              isCompact
              title="No tasks match the current filter."
              actions={
                hasActiveFilters ? (
                  <Button
                    size="sm"
                    variant="secondary"
                    label="Clear filters"
                    onClick={() => {
                      setTicketFilter("all");
                      setStatusFilter("all");
                      setSearchQuery("");
                    }}
                  />
                ) : undefined
              }
            />
          ) : (
            <List density="compact" hasDividers>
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
                  <ListItem
                    key={row.id}
                    itemKey={row.id}
                    align="first-line"
                    isSelected={isSelected}
                    onClick={() => {
                      setSelectedTicket(row.ticketId);
                      onInspectRole(row.role);
                    }}
                    label={`${ticketIds.length > 1 ? `${row.ticketId} ` : ""}#${row.order} [${row.role.toUpperCase()}] ${row.title}`}
                    description={
                      <VStack gap={0}>
                        <Text type="supporting" hasTabularNumbers>
                          {rowModel}
                        </Text>
                        <Text type="supporting">{row.artifactOrCmd}</Text>
                      </VStack>
                    }
                    endContent={
                      row.status === "failed" ? (
                        <Badge variant="error" label="Failed" />
                      ) : (
                        <Text type="supporting">{row.status}</Text>
                      )
                    }
                  />
                );
              })}
            </List>
          )}
        </div>
      </section>
    );
  }
);

TaskTablePanel.displayName = "TaskTablePanel";
