import React, { useCallback, useMemo, useState } from "react";
import type { AgentEvent, AgentRoleId } from "@agent-office/protocol";
import { Button } from "@astryxdesign/core/Button";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Icon } from "@astryxdesign/core/Icon";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@astryxdesign/core/SegmentedControl";
import { Text } from "@astryxdesign/core/Text";
import { Timestamp } from "@astryxdesign/core/Timestamp";
import { HStack } from "@astryxdesign/core/HStack";
import { VStack } from "@astryxdesign/core/VStack";
import { Activity, ChevronDown, ChevronUp } from "lucide-react";
import { useOfficeStore } from "../../store/office-store.ts";
import { formatEventLine } from "./format-event.ts";

export interface EventFeedProps {
  onInspectRole?: (roleId: AgentRoleId) => void;
}

type EventFilter = "all" | "pipeline" | "alerts";
type EventSeverity = "error" | "warning" | "success" | "info";

function getEventSeverity(ev: AgentEvent): EventSeverity {
  switch (ev.t) {
    case "tool.end":
      return ev.ok ? "success" : "error";
    case "approval.req":
      return "warning";
    case "approval.res":
      return ev.approved ? "success" : "error";
    case "agent.status":
      if (ev.status === "error") return "error";
      if (ev.status === "waiting_approval") return "warning";
      return "info";
    case "pipeline.stage":
      if (
        ev.status === "failed" ||
        ev.circuitBreakerTripped ||
        ev.qaVerdict === "MINOR_FAIL" ||
        ev.qaVerdict === "CRITICAL_FAIL"
      ) {
        return "error";
      }
      if (ev.status === "warn") return "warning";
      if (ev.status === "passed" || ev.qaVerdict === "PASS") return "success";
      return "info";
    case "task.row.updated":
      if (ev.row.status === "failed") return "error";
      if (ev.row.status === "waiting_approval") return "warning";
      if (ev.row.status === "done") return "success";
      return "info";
    default:
      return "info";
  }
}

function isPipelineEvent(ev: AgentEvent): boolean {
  return (
    ev.t === "pipeline.upsert" ||
    ev.t === "pipeline.stage" ||
    ev.t === "pipeline.lesson" ||
    ev.t === "ticket.upsert" ||
    ev.t === "handoff" ||
    ev.t === "task.table.set" ||
    ev.t === "task.row.updated"
  );
}

function getEventRoleId(ev: AgentEvent): AgentRoleId | null {
  switch (ev.t) {
    case "agent.status":
    case "agent.text":
    case "tool.start":
    case "tool.end":
    case "approval.req":
    case "usage":
      return ev.agentId;
    case "handoff":
      return ev.to;
    case "task.row.updated":
      return ev.row.role;
    default:
      return null;
  }
}

const FILTER_OPTIONS: { id: EventFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "pipeline", label: "Pipeline" },
  { id: "alerts", label: "Alerts" },
];

function filterEvents(
  events: readonly AgentEvent[],
  filter: EventFilter
): readonly AgentEvent[] {
  if (filter === "all") return events;
  if (filter === "pipeline") return events.filter(isPipelineEvent);
  return events.filter((ev) => {
    const sev = getEventSeverity(ev);
    return sev === "error" || sev === "warning";
  });
}

interface ActivityListProps {
  events: readonly AgentEvent[];
  totalCount: number;
  filter: EventFilter;
  onInspectRole: (roleId: AgentRoleId) => void;
  onResetFilter?: () => void;
  drawerVariant?: boolean;
}

const ActivityList: React.FC<ActivityListProps> = ({
  events,
  totalCount,
  filter,
  onInspectRole,
  onResetFilter,
  drawerVariant = false,
}) => (
  <ul
    className={
      drawerVariant
        ? "hud-activity-list hud-activity-list--drawer"
        : "hud-activity-list"
    }
  >
    {events.length === 0 ? (
      <li className="hud-activity-item">
        <span className="hud-activity-bullet" aria-hidden="true" />
        <span className="hud-activity-line">
          {totalCount === 0
            ? "No activity yet. Dispatch a ticket or replay a demo from the top bar to stream agent events."
            : filter === "alerts"
              ? "No warnings or errors recorded in recent activity."
              : "No pipeline events recorded in recent activity."}
        </span>
        {totalCount > 0 && onResetFilter && (
          <Button
            size="sm"
            variant="ghost"
            label="Show all"
            onClick={onResetFilter}
          />
        )}
      </li>
    ) : (
      events.map((ev) => {
        const severity = getEventSeverity(ev);
        const roleId = getEventRoleId(ev);
        const line = formatEventLine(ev);
        const bulletTone =
          severity === "info" && isPipelineEvent(ev)
            ? "pipeline"
            : severity === "info"
              ? undefined
              : severity;

        return (
          <li
            key={ev.id}
            className="hud-activity-item"
            data-severity={severity}
          >
            <span
              className="hud-activity-bullet"
              data-tone={bulletTone}
              aria-hidden="true"
            />
            <Timestamp
              value={Math.floor(ev.ts / 1000)}
              format="system_time"
              hasTooltip
            />
            {roleId ? (
              <button
                type="button"
                className="hud-activity-item-btn"
                onClick={() => onInspectRole(roleId)}
                title={`Inspect ${roleId.toUpperCase()}`}
              >
                {line}
              </button>
            ) : (
              <span className="hud-activity-line">{line}</span>
            )}
          </li>
        );
      })
    )}
  </ul>
);

export const ActivityPanel: React.FC<EventFeedProps> = React.memo(
  ({ onInspectRole }) => {
    const recentEvents = useOfficeStore((s) => s.recentEvents);
    const setSelectedRole = useOfficeStore((s) => s.setSelectedRole);
    const [filter, setFilter] = useState<EventFilter>("all");

    const filteredEvents = useMemo(
      () => filterEvents(recentEvents, filter),
      [recentEvents, filter]
    );

    const handleInspectRole = useCallback(
      (roleId: AgentRoleId) => {
        if (onInspectRole) {
          onInspectRole(roleId);
        } else {
          setSelectedRole(roleId);
        }
      },
      [onInspectRole, setSelectedRole]
    );

    return (
      <section
        id="drawer-panel-activity"
        role="tabpanel"
        className="hud-drawer-body"
        aria-label="Recent office activity log"
      >
        <VStack gap={2} className="studio-task-controls">
          <HStack gap={2} vAlign="center" hAlign="between">
            <Text type="supporting" weight="semibold">
              Activity Log
            </Text>
            <Text type="supporting" hasTabularNumbers>
              {filter === "all"
                ? `${recentEvents.length} events`
                : `${filteredEvents.length}/${recentEvents.length}`}
            </Text>
          </HStack>

          <SegmentedControl
            size="sm"
            layout="fill"
            label="Filter activity events"
            value={filter}
            onChange={(val) => setFilter(val as EventFilter)}
          >
            {FILTER_OPTIONS.map((opt) => (
              <SegmentedControlItem
                key={opt.id}
                value={opt.id}
                label={opt.label}
              />
            ))}
          </SegmentedControl>
        </VStack>

        <div className="hud-drawer-scroll">
          <ActivityList
            events={filteredEvents}
            totalCount={recentEvents.length}
            filter={filter}
            onInspectRole={handleInspectRole}
            onResetFilter={() => setFilter("all")}
            drawerVariant
          />
        </div>
      </section>
    );
  }
);

ActivityPanel.displayName = "ActivityPanel";

export const EventFeed: React.FC<EventFeedProps> = React.memo(
  ({ onInspectRole }) => {
    const recentEvents = useOfficeStore((s) => s.recentEvents);
    const setSelectedRole = useOfficeStore((s) => s.setSelectedRole);
    const [expanded, setExpanded] = useState(false);
    const [filter, setFilter] = useState<EventFilter>("all");

    const filteredEvents = useMemo(
      () => (expanded ? filterEvents(recentEvents, filter) : recentEvents),
      [recentEvents, expanded, filter]
    );

    const visibleEvents = useMemo(
      () => filteredEvents.slice(0, expanded ? 20 : 1),
      [filteredEvents, expanded]
    );

    const handleInspectRole = useCallback(
      (roleId: AgentRoleId) => {
        if (onInspectRole) {
          onInspectRole(roleId);
        } else {
          setSelectedRole(roleId);
        }
      },
      [onInspectRole, setSelectedRole]
    );

    return (
      <footer
        id="office-events"
        tabIndex={-1}
        className="hud-bottom"
        aria-label="Recent office events"
      >
        <div
          className="hud-surface hud-activity"
          data-expanded={expanded ? "true" : "false"}
        >
          <div className="hud-activity-header">
            <HStack gap={1.5} vAlign="center">
              <Icon icon={Activity} size="xsm" color="accent" />
              <Text type="label" weight="semibold">
                Activity
              </Text>
              {recentEvents.length > 0 && (
                <Text type="supporting" hasTabularNumbers>
                  {expanded && filter !== "all"
                    ? `${filteredEvents.length}/${recentEvents.length}`
                    : recentEvents.length}
                </Text>
              )}
            </HStack>

            <HStack gap={1.5} vAlign="center">
              {expanded && (
                <SegmentedControl
                  size="sm"
                  label="Filter activity events"
                  value={filter}
                  onChange={(val) => setFilter(val as EventFilter)}
                >
                  {FILTER_OPTIONS.map((opt) => (
                    <SegmentedControlItem
                      key={opt.id}
                      value={opt.id}
                      label={opt.label}
                    />
                  ))}
                </SegmentedControl>
              )}

              <IconButton
                size="sm"
                variant="ghost"
                icon={
                  <Icon icon={expanded ? ChevronDown : ChevronUp} size="xsm" />
                }
                label={
                  expanded ? "Collapse activity log" : "Expand activity log"
                }
                tooltip={expanded ? "Show fewer events" : "Show more events"}
                onClick={() => setExpanded((v) => !v)}
              />
            </HStack>
          </div>

          {(expanded || visibleEvents.length > 0) && (
            <ActivityList
              events={visibleEvents}
              totalCount={recentEvents.length}
              filter={filter}
              onInspectRole={handleInspectRole}
              onResetFilter={() => setFilter("all")}
            />
          )}
        </div>
      </footer>
    );
  }
);

EventFeed.displayName = "EventFeed";
