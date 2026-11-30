import React, { useCallback, useMemo, useState } from "react";
import type { AgentEvent, AgentRoleId } from "@agent-office/protocol";
import { IconButton } from "@astryxdesign/core/IconButton";
import { Icon } from "@astryxdesign/core/Icon";
import { Text } from "@astryxdesign/core/Text";
import { HStack } from "@astryxdesign/core/HStack";
import { Activity, ChevronDown, ChevronUp } from "lucide-react";
import { useOfficeStore } from "../store/office-store.ts";
import { formatEventLine } from "./format-event.ts";

export interface EventFeedProps {
  onInspectRole?: (roleId: AgentRoleId) => void;
}

type EventFilter = "all" | "pipeline" | "alerts";
type EventSeverity = "error" | "warning" | "success" | "info";

function formatEventTime(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  const ss = String(d.getSeconds()).padStart(2, "0");
  return `${hh}:${mm}:${ss}`;
}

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

export const EventFeed: React.FC<EventFeedProps> = React.memo(
  ({ onInspectRole }) => {
    const recentEvents = useOfficeStore((s) => s.recentEvents);
    const setSelectedRole = useOfficeStore((s) => s.setSelectedRole);
    const [expanded, setExpanded] = useState(false);
    const [filter, setFilter] = useState<EventFilter>("all");

    const filteredEvents = useMemo(() => {
      if (!expanded || filter === "all") return recentEvents;
      if (filter === "pipeline") return recentEvents.filter(isPipelineEvent);
      return recentEvents.filter((ev) => {
        const sev = getEventSeverity(ev);
        return sev === "error" || sev === "warning";
      });
    }, [recentEvents, expanded, filter]);

    const visibleEvents = useMemo(
      () => filteredEvents.slice(0, expanded ? 20 : 2),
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
        <div className="hud-surface hud-activity">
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
                <div
                  role="group"
                  aria-label="Filter activity events"
                  className="studio-filter-row"
                >
                  {FILTER_OPTIONS.map((opt) => {
                    const active = filter === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        className="studio-filter-chip"
                        data-active={active ? "true" : undefined}
                        aria-pressed={active}
                        onClick={() => setFilter(opt.id)}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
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

          <ul className="hud-activity-list">
            {visibleEvents.length === 0 ? (
              <li className="hud-activity-item">
                <span className="hud-activity-bullet" aria-hidden="true" />
                <span>
                  {recentEvents.length === 0
                    ? "Office ready. Click any 3D worker to inspect their laptop terminal, or pet Biscuit the office corgi."
                    : `No ${filter} events yet.`}
                </span>
              </li>
            ) : (
              visibleEvents.map((ev) => {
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
                    <span className="hud-activity-time">
                      {formatEventTime(ev.ts)}
                    </span>
                    {roleId ? (
                      <button
                        type="button"
                        className="hud-activity-item-btn"
                        onClick={() => handleInspectRole(roleId)}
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
        </div>
      </footer>
    );
  }
);

EventFeed.displayName = "EventFeed";
