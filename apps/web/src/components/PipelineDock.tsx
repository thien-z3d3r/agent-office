import React, { useMemo } from "react";
import {
  ALL_PIPELINE_STAGE_IDS,
  type AgentRoleId,
  type PipelineRunState,
} from "@agent-office/protocol";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Icon } from "@astryxdesign/core/Icon";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import {
  Maximize2,
  Play,
  ShieldAlert,
  ShieldCheck,
  Workflow,
} from "lucide-react";
import { useOfficeStore } from "../store/office-store.ts";

export interface PipelineDockProps {
  onOpenBoard: () => void;
  onOpenCommandPalette: () => void;
  onInspectRole: (roleId: AgentRoleId) => void;
}

function pickActivePipeline(
  pipelines: Record<string, PipelineRunState>,
  selectedTicketId: string | null
): PipelineRunState | null {
  if (selectedTicketId && pipelines[selectedTicketId]) {
    return pipelines[selectedTicketId]!;
  }
  let latest: PipelineRunState | null = null;
  for (const id in pipelines) {
    const item = pipelines[id]!;
    if (!latest || item.updatedAt > latest.updatedAt) {
      latest = item;
    }
  }
  return latest;
}

export const PipelineDock: React.FC<PipelineDockProps> = React.memo(
  ({ onOpenBoard, onInspectRole }) => {
    const pipelines = useOfficeStore((s) => s.snapshot.pipelines);
    const selectedTicketId = useOfficeStore((s) => s.selectedTicketId);
    const vaultConnected = useOfficeStore((s) =>
      Boolean(s.vaultStatus?.connected)
    );
    const vaultVersion = useOfficeStore(
      (s) => s.vaultStatus?.workflowVersion ?? "2.0.0"
    );
    const replayFixture = useOfficeStore((s) => s.replayFixture);

    const activePipeline = useMemo(
      () => pickActivePipeline(pipelines, selectedTicketId),
      [pipelines, selectedTicketId]
    );

    const stagePills = useMemo(() => {
      if (!activePipeline) return [];
      return ALL_PIPELINE_STAGE_IDS.map((id) => activePipeline.stages[id]).filter(
        (s): s is NonNullable<typeof s> => Boolean(s)
      );
    }, [activePipeline]);

    return (
      <section
        className="hud-dock-wrap hud-enter"
        aria-label="Live Full AI Agent Pipeline Dock"
      >
        <div className="hud-surface studio-dock">
          {!activePipeline ? (
            <>
              <div className="studio-dock-lead">
                <span className="studio-dock-icon" aria-hidden="true">
                  <Workflow size={14} strokeWidth={2.2} />
                </span>
                <div className="studio-dock-meta">
                  <span className="studio-dock-title">Pipeline</span>
                  <span className="studio-dock-sub">
                    <StatusDot
                      variant={vaultConnected ? "success" : "neutral"}
                      label={vaultConnected ? "Vault synced" : "Local mode"}
                    />
                    {vaultConnected
                      ? `Obsidian v${vaultVersion} · S0-S9`
                      : "S0-S9 Ready"}
                  </span>
                </div>
              </div>

              <span className="hud-bar-divider" aria-hidden="true" />

              <div className="studio-dock-actions">
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Icon icon={Play} size="xsm" />}
                  label="Run S0-S9 Demo"
                  onClick={() => void replayFixture("full-ai-pipeline")}
                />
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Icon icon={Maximize2} size="xsm" />}
                  label="Studio"
                  onClick={onOpenBoard}
                />
              </div>
            </>
          ) : (
            <>
              <div className="studio-dock-meta">
                <span className="studio-dock-title">
                  {activePipeline.ticketId} ·{" "}
                  {activePipeline.qaVerdict === "PASS"
                    ? "QA PASS"
                    : activePipeline.currentStage}
                </span>
                <span className="studio-dock-sub">
                  {activePipeline.lethalTrifectaClear ? (
                    <ShieldCheck size={11} className="studio-ok-icon" />
                  ) : (
                    <ShieldAlert size={11} className="studio-err-icon" />
                  )}
                  <span>
                    {activePipeline.riskTier}/{activePipeline.autonomyLevel} ·{" "}
                    {activePipeline.cacheHitPct.toFixed(0)}% cache
                  </span>
                </span>
              </div>

              <Badge
                variant={
                  activePipeline.contextUsagePct > 65
                    ? "error"
                    : activePipeline.contextUsagePct > 40
                      ? "warning"
                      : "success"
                }
                label={`${activePipeline.contextUsagePct}% ctx`}
              />

              <div className="studio-dock-minimap" aria-label="Pipeline stages">
                <div className="studio-minimap-nodes">
                  {stagePills.map((st) => (
                    <button
                      key={st.id}
                      type="button"
                      className="studio-minimap-node"
                      data-status={st.status}
                      data-fic={st.ficBoundary ? "true" : undefined}
                      title={`${st.label} (${st.role.toUpperCase()}) · ${st.status.toUpperCase()}${
                        st.summary ? ` - ${st.summary}` : ""
                      }`}
                      onClick={() => onInspectRole(st.role)}
                    >
                      {st.id}
                    </button>
                  ))}
                </div>
              </div>

              <div className="studio-dock-actions">
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Icon icon={Maximize2} size="xsm" />}
                  label="Studio"
                  onClick={onOpenBoard}
                />
              </div>
            </>
          )}
        </div>
      </section>
    );
  }
);

PipelineDock.displayName = "PipelineDock";
