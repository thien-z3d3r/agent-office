import React from "react";
import type { AgentRoleId } from "@agent-office/protocol";
import { Badge } from "@astryxdesign/core/Badge";
import { Kbd } from "@astryxdesign/core/Kbd";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Boxes, Search, Workflow } from "lucide-react";
import { useOfficeStore } from "../store/office-store.ts";
import { HudDock, type HudDockProps } from "./HudDock.tsx";

export interface TopBarProps extends HudDockProps {
  onOpenCommandPalette: () => void;
  onInspectRole?: (roleId: AgentRoleId) => void;
}

export const TopBar: React.FC<TopBarProps> = React.memo((props) => {
  const connected = useOfficeStore((s) => s.connected);
  const rolesCount = useOfficeStore((s) => s.roles.length);
  const setSelectedRole = useOfficeStore((s) => s.setSelectedRole);
  const vaultConnected = useOfficeStore((s) =>
    Boolean(s.vaultStatus?.connected)
  );
  const latestPipelineStage = useOfficeStore((s) => {
    let latestStage: string | null = null;
    let latestTs = -1;
    for (const id in s.snapshot.pipelines) {
      const p = s.snapshot.pipelines[id]!;
      if (p.updatedAt > latestTs) {
        latestTs = p.updatedAt;
        latestStage = p.qaVerdict === "PASS" ? "S9 PASS" : p.currentStage;
      }
    }
    return latestStage;
  });
  const approvalsCount = useOfficeStore((s) => {
    let count = 0;
    for (const _ in s.snapshot.approvals) count += 1;
    return count;
  });
  const firstWaitingRoleId = useOfficeStore((s) => {
    for (const id in s.snapshot.approvals) {
      return s.snapshot.approvals[id]!.agentId;
    }
    return null;
  });
  const activeWorkersCount = useOfficeStore((s) => {
    let count = 0;
    for (const id in s.snapshot.agents) {
      if (s.snapshot.agents[id as AgentRoleId]?.status !== "idle") count += 1;
    }
    return count;
  });

  return (
    <header className="hud-topbar hud-enter">
      <div className="hud-surface hud-brand">
        <span className="hud-brand-mark" aria-hidden="true">
          <Boxes size={15} strokeWidth={2.2} />
        </span>

        <h1 className="hud-brand-title">Agent Office</h1>

        <StatusDot
          variant={connected ? "success" : "error"}
          label={connected ? "Connected to local event stream" : "Disconnected"}
          tooltip={
            connected
              ? "Live connection to local Agent Office server"
              : "Reconnecting to local server"
          }
        />

        <span className="hud-brand-meta" title="Active sub-agents in office">
          {activeWorkersCount}/{rolesCount}
        </span>

        <button
          type="button"
          className="hud-pipeline-pill"
          data-connected={vaultConnected ? "true" : "false"}
          title="Open Full AI Agent Pipeline Studio & Obsidian Vault KPIs"
          onClick={props.onOpenPipeline}
        >
          <Workflow size={12} strokeWidth={2.2} aria-hidden="true" />
          <span>
            {latestPipelineStage ?? (vaultConnected ? "Vault v2" : "Pipeline")}
          </span>
        </button>

        {approvalsCount > 0 && (
          <button
            type="button"
            className="hud-approval-pill-btn"
            onClick={() => {
              if (!firstWaitingRoleId) return;
              if (props.onInspectRole) {
                props.onInspectRole(firstWaitingRoleId);
              } else {
                setSelectedRole(firstWaitingRoleId);
                props.onOpenDrawerTab("workers");
              }
            }}
            title={
              firstWaitingRoleId
                ? `Inspect ${firstWaitingRoleId.toUpperCase()} (waiting for approval)`
                : "Inspect waiting worker"
            }
            aria-label={`${approvalsCount} approval${approvalsCount === 1 ? "" : "s"} waiting, inspect worker`}
          >
            <Badge variant="error" label={`${approvalsCount} waiting`} />
          </button>
        )}
      </div>

      <button
        type="button"
        className="hud-surface studio-spotlight-pill"
        onClick={props.onOpenCommandPalette}
        title="Open Studio Command Palette (Ctrl+K / Cmd+K)"
      >
        <Search size={13} strokeWidth={2.2} aria-hidden="true" />
        <span>Commands &amp; Agents</span>
        <Kbd keys="⌘K" />
      </button>

      <HudDock {...props} />
    </header>
  );
});

TopBar.displayName = "TopBar";
