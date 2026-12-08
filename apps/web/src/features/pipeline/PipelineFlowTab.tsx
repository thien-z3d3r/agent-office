import React from "react";
import {
  ALL_PIPELINE_STAGE_IDS,
  DEFAULT_PIPELINE_STAGES,
  type AgentRoleId,
  type PipelineRunState,
  type PipelineStageId,
  type PipelineStageSnapshot,
} from "@agent-office/protocol";
import { Badge } from "@astryxdesign/core/Badge";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { Text } from "@astryxdesign/core/Text";
import { VStack } from "@astryxdesign/core/VStack";
import { ExternalLink, ShieldAlert, ShieldCheck } from "lucide-react";
import type { ObsidianCanvasGraph } from "../../store/office-store.ts";
import { RingGauge } from "../../shared/ui/RingGauge.tsx";

interface ZoneSpec {
  id: "intake" | "finops" | "execution" | "verification";
  eyebrow: string;
  title: string;
  stages: PipelineStageId[];
}

const PIPELINE_ZONES: readonly ZoneSpec[] = [
  {
    id: "intake",
    eyebrow: "ZONE 1 · RPI-1",
    title: "Governance & Grounding",
    stages: ["S0", "S1", "S2"],
  },
  {
    id: "finops",
    eyebrow: "ZONE 2 · FINOPS",
    title: "Routing, Cache & FIC",
    stages: ["S3", "S4"],
  },
  {
    id: "execution",
    eyebrow: "ZONE 3 · RPI-2",
    title: "Slice Plan, TDD & Deploy",
    stages: ["S5", "S6", "S7"],
  },
  {
    id: "verification",
    eyebrow: "ZONE 4 · RPI-3",
    title: "Dual QA/QC & Compound",
    stages: ["S8A", "S8B", "S9"],
  },
];

export interface PipelineFlowTabProps {
  activePipeline: PipelineRunState | null;
  stagesMap: Partial<Record<PipelineStageId, PipelineStageSnapshot>>;
  selectedStageId: PipelineStageId;
  onSelectStage: (stageId: PipelineStageId) => void;
  roleTintMap: Partial<Record<AgentRoleId, string>>;
  effectiveCacheHitPct: number | null;
  pipelineCanvas: ObsidianCanvasGraph | null;
  onClose: () => void;
  onInspectRole: (roleId: AgentRoleId) => void;
}

export const PipelineFlowTab: React.FC<PipelineFlowTabProps> = ({
  activePipeline,
  stagesMap,
  selectedStageId,
  onSelectStage,
  roleTintMap,
  effectiveCacheHitPct,
  pipelineCanvas,
  onClose,
  onInspectRole,
}) => {
  const selectedStage =
    stagesMap[selectedStageId] ?? DEFAULT_PIPELINE_STAGES[selectedStageId];

  // Pulse the flow rail only while a stage is actively executing.
  const hasActiveFlow = Boolean(
    activePipeline &&
      ALL_PIPELINE_STAGE_IDS.some((id) => stagesMap[id]?.status === "active")
  );

  return (
    <div id="pipeline-panel-flow" role="tabpanel">
      <VStack gap={3}>
        <div className="pipeline-kpi-strip">
          <div className="pipeline-kpi-tile studio-kpi-with-ring">
            <RingGauge
              value={activePipeline ? activePipeline.contextUsagePct : 0}
              size={44}
              strokeWidth={4}
              tone={
                (activePipeline?.contextUsagePct ?? 0) > 65
                  ? "error"
                  : (activePipeline?.contextUsagePct ?? 0) > 40
                    ? "warning"
                    : "success"
              }
              centerLabel={
                activePipeline ? `${activePipeline.contextUsagePct}%` : "--"
              }
              ariaLabel="Smart Zone context percentage"
            />
            <div className="studio-kpi-copy">
              <span className="inspector-meta-label">Smart Zone</span>
              <span className="pipeline-kpi-value">
                {activePipeline ? `${activePipeline.contextUsagePct}%` : "--"}
              </span>
              <span className="hud-row-sub">Target &lt; 40%</span>
            </div>
          </div>

          <div className="pipeline-kpi-tile studio-kpi-with-ring">
            <RingGauge
              value={effectiveCacheHitPct ?? 0}
              size={44}
              strokeWidth={4}
              tone="accent"
              centerLabel={
                effectiveCacheHitPct !== null
                  ? `${Math.round(effectiveCacheHitPct)}%`
                  : "--"
              }
              ariaLabel="Prompt cache hit percentage"
            />
            <div className="studio-kpi-copy">
              <span className="inspector-meta-label">Cache Hit</span>
              <span className="pipeline-kpi-value">
                {effectiveCacheHitPct !== null
                  ? `${effectiveCacheHitPct.toFixed(1)}%`
                  : "--"}
              </span>
              <span className="hud-row-sub">Static prefix</span>
            </div>
          </div>

          <div className="pipeline-kpi-tile">
            <span className="inspector-meta-label">Lethal Trifecta</span>
            <HStack gap={1.5} vAlign="center">
              <Icon
                icon={
                  activePipeline?.lethalTrifectaClear === false
                    ? ShieldAlert
                    : ShieldCheck
                }
                size="sm"
                color={
                  activePipeline?.lethalTrifectaClear === false
                    ? "error"
                    : "success"
                }
              />
              <span className="pipeline-kpi-value">
                {activePipeline?.lethalTrifectaClear === false
                  ? "GUARDED"
                  : "CLEAR"}
              </span>
            </HStack>
            <span className="hud-row-sub">
              {activePipeline
                ? `${activePipeline.riskTier} / ${activePipeline.autonomyLevel}`
                : "L0-L3 Karpathy Slider"}
            </span>
          </div>

          <div className="pipeline-kpi-tile">
            <span className="inspector-meta-label">Dual QA/QC</span>
            <span className="pipeline-kpi-value">
              {activePipeline?.qaVerdict ?? "STANDBY"}
            </span>
            <span className="hud-row-sub">
              {pipelineCanvas
                ? `${pipelineCanvas.nodes.length} nodes · ${pipelineCanvas.edges.length} edges`
                : "Stage 8A QC + 8B QA"}
            </span>
          </div>
        </div>

        <div
          className="pipeline-flow-board"
          data-live-pulse={hasActiveFlow ? "true" : "false"}
        >
          <svg
            className="pipeline-flow-rail"
            viewBox="0 0 840 16"
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            <path
              d="M 24 8 C 140 8, 160 8, 280 8 S 440 8, 560 8 S 700 8, 816 8"
              fill="none"
              className="pipeline-rail-base"
            />
            <circle cx="110" cy="8" r="3.5" className="pipeline-rail-node" />
            <circle cx="320" cy="8" r="3.5" className="pipeline-rail-node" />
            <circle cx="530" cy="8" r="3.5" className="pipeline-rail-node" />
            <circle cx="740" cy="8" r="3.5" className="pipeline-rail-node" />
            {hasActiveFlow && (
              <path
                d="M 24 8 C 140 8, 160 8, 280 8 S 440 8, 560 8 S 700 8, 816 8"
                fill="none"
                className="pipeline-rail-pulse"
              />
            )}
          </svg>

          <div className="pipeline-zones-grid">
            {PIPELINE_ZONES.map((zone) => (
              <section
                key={zone.id}
                className="pipeline-zone-col"
                aria-label={zone.title}
              >
                <header className="pipeline-zone-head">
                  <span className="pipeline-zone-eyebrow">{zone.eyebrow}</span>
                  <span className="pipeline-zone-title">{zone.title}</span>
                </header>

                <div className="pipeline-zone-nodes">
                  {zone.stages.map((stageId) => {
                    const stage =
                      stagesMap[stageId] ?? DEFAULT_PIPELINE_STAGES[stageId];
                    const isSelected = selectedStageId === stageId;
                    const roleTint = roleTintMap[stage.role] ?? "#d64e24";

                    return (
                      <button
                        key={stageId}
                        type="button"
                        className="pipeline-node-card"
                        data-status={stage.status}
                        data-selected={isSelected ? "true" : undefined}
                        onClick={() => onSelectStage(stageId)}
                      >
                        <div className="pipeline-node-top">
                          <span className="pipeline-node-id">{stage.id}</span>
                          <span className="pipeline-node-role">
                            <span
                              className="pipeline-node-dot"
                              style={{ background: roleTint }}
                              aria-hidden="true"
                            />
                            {stage.role.toUpperCase()}
                          </span>
                        </div>

                        <div className="pipeline-node-label">
                          {stage.shortLabel}
                        </div>

                        <div className="pipeline-node-foot">
                          <span
                            className="pipeline-node-state"
                            data-status={stage.status}
                          >
                            {stage.status}
                          </span>
                          {stage.ficBoundary && (
                            <span className="pipeline-fic-tag">FIC</span>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </section>
            ))}
          </div>
        </div>

        <div className="pipeline-safety-strip">
          <HStack gap={1.5} vAlign="center" wrap="wrap">
            <Text type="label" weight="semibold">
              Zone 5 Guardrails:
            </Text>
            <span className="tool-chip">Lethal Trifecta Shield</span>
            <span className="tool-chip">FIC @ 40-65%</span>
            <span className="tool-chip">80% Burn Breaker</span>
            <span className="tool-chip">3x Escalation</span>
            <span className="tool-chip">Git SHA Rollback</span>
          </HStack>
        </div>

        <Card padding={3}>
          <HStack gap={3} vAlign="center" hAlign="between" wrap="wrap">
            <VStack gap={1} style={{ flex: "1 1 360px", minWidth: 0 }}>
              <HStack gap={2} vAlign="center" wrap="wrap">
                <Heading level={3}>{selectedStage.label}</Heading>
                <Badge
                  variant={
                    selectedStage.status === "passed"
                      ? "success"
                      : selectedStage.status === "failed"
                        ? "error"
                        : selectedStage.status === "active"
                          ? "orange"
                          : selectedStage.status === "warn"
                            ? "warning"
                            : "neutral"
                  }
                  label={selectedStage.status.toUpperCase()}
                />
                {selectedStage.ficBoundary && (
                  <Badge variant="orange" label="FIC Compaction Boundary" />
                )}
              </HStack>
              <Text type="supporting">
                {selectedStage.summary ??
                  DEFAULT_PIPELINE_STAGES[selectedStage.id].summary}
              </Text>
              <HStack gap={2} vAlign="center" wrap="wrap">
                <span className="hud-mono-tag">
                  Owner: {selectedStage.role.toUpperCase()}
                </span>
                {selectedStage.artifact && (
                  <span className="hud-mono-tag">{selectedStage.artifact}</span>
                )}
              </HStack>
            </VStack>

            <Button
              size="sm"
              variant="secondary"
              icon={<Icon icon={ExternalLink} size="xsm" />}
              label={`Inspect ${selectedStage.role.toUpperCase()}`}
              onClick={() => {
                onClose();
                onInspectRole(selectedStage.role);
              }}
            />
          </HStack>
        </Card>
      </VStack>
    </div>
  );
};
