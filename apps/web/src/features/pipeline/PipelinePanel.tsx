import React, { useMemo } from "react";
import {
  ALL_PIPELINE_STAGE_IDS,
  type AgentRoleId,
  type PipelineStageId,
} from "@agent-office/protocol";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Step, Stepper } from "@astryxdesign/core/Stepper";
import { Text } from "@astryxdesign/core/Text";
import {
  BookOpen,
  Maximize2,
  Play,
  ShieldAlert,
  ShieldCheck,
  Workflow,
} from "lucide-react";
import { useOfficeStore } from "../../store/office-store.ts";
import { selectActivePipeline } from "../../store/selectors.ts";
import { RingGauge } from "../../shared/ui/RingGauge.tsx";

export interface PipelinePanelProps {
  onInspectRole: (roleId: AgentRoleId) => void;
  onOpenBoard: () => void;
}

function stageStepStatus(
  status: string
): "success" | "accent" | "warning" | "error" | undefined {
  if (status === "passed") return "success";
  if (status === "active") return "accent";
  if (status === "warn") return "warning";
  if (status === "failed") return "error";
  return undefined;
}

export const PipelinePanel: React.FC<PipelinePanelProps> = React.memo(
  ({ onInspectRole, onOpenBoard }) => {
    const activePipeline = useOfficeStore(selectActivePipeline);
    const vaultStatus = useOfficeStore((s) => s.vaultStatus);
    const pipelineError = useOfficeStore((s) => s.pipelineError);
    const fetchPipelineStatus = useOfficeStore((s) => s.fetchPipelineStatus);
    const replayFixture = useOfficeStore((s) => s.replayFixture);

    const orderedStages = useMemo(() => {
      if (!activePipeline) return [];
      return ALL_PIPELINE_STAGE_IDS.map((id) => activePipeline.stages[id]).filter(
        (s): s is NonNullable<typeof s> => Boolean(s)
      );
    }, [activePipeline]);

    const activeStepIndex = useMemo(() => {
      if (!activePipeline || orderedStages.length === 0) return 0;
      const activeIdx = orderedStages.findIndex((s) => s.status === "active");
      if (activeIdx >= 0) return activeIdx;
      const allDone = orderedStages.every(
        (s) => s.status === "passed" || s.status === "skipped"
      );
      if (allDone) return orderedStages.length;
      const currentIdx = orderedStages.findIndex(
        (s) => s.id === activePipeline.currentStage
      );
      return currentIdx >= 0 ? currentIdx : 0;
    }, [activePipeline, orderedStages]);

    return (
      <section
        id="drawer-panel-pipeline"
        role="tabpanel"
        className="hud-drawer-body"
        aria-label="Full AI Agent Pipeline progress"
      >
        <div className="hud-task-context">
          <HStack gap={1.5} vAlign="center">
            <StatusDot
              variant={vaultStatus?.connected ? "success" : "neutral"}
              label={
                vaultStatus?.connected
                  ? "Obsidian Vault connected"
                  : "Local pipeline mode"
              }
            />
            <span>
              {vaultStatus?.connected
                ? `Obsidian v${vaultStatus.workflowVersion}`
                : "Pipeline v2.0"}
            </span>
          </HStack>

          <Button
            size="sm"
            variant="ghost"
            icon={<Icon icon={Maximize2} size="xsm" />}
            label="Board"
            tooltip="Open Full AI Agent Pipeline Board"
            onClick={onOpenBoard}
          />
        </div>

        <div className="hud-drawer-scroll">
          {pipelineError && (
            <div style={{ marginBottom: "var(--spacing-2)" }}>
              <Banner
                status="error"
                title="Pipeline sync failed"
                description={pipelineError}
                endContent={
                  <Button
                    size="sm"
                    variant="secondary"
                    label="Retry"
                    onClick={() => void fetchPipelineStatus()}
                  />
                }
              />
            </div>
          )}

          {!activePipeline ? (
            <EmptyState
              isCompact
              icon={<Icon icon={Workflow} size="lg" />}
              title="Full AI Pipeline ready"
              description="Run the 10-stage v2.0 Pro pipeline (RPI, FinOps FIC, Dual QA/QC & Compound Loop) or inspect live Obsidian KPIs."
              actions={
                <HStack gap={2} vAlign="center" wrap="wrap">
                  <Button
                    size="sm"
                    variant="primary"
                    icon={<Icon icon={Play} size="xsm" />}
                    label="Demo S0-S9"
                    onClick={() => void replayFixture("full-ai-pipeline")}
                  />
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Icon icon={Maximize2} size="xsm" />}
                    label="Open Board"
                    onClick={onOpenBoard}
                  />
                </HStack>
              }
            />
          ) : (
            <div className="pipeline-drawer-stack">
              <div className="pipeline-telemetry-card">
                <div className="studio-telemetry-top">
                  <RingGauge
                    value={activePipeline.contextUsagePct}
                    size={54}
                    strokeWidth={4.5}
                    tone={
                      activePipeline.contextUsagePct > 65
                        ? "error"
                        : activePipeline.contextUsagePct > 40
                          ? "warning"
                          : "success"
                    }
                    centerLabel={`${activePipeline.contextUsagePct}%`}
                    ariaLabel={`Smart Zone context ${activePipeline.contextUsagePct}%`}
                  />

                  <div className="studio-telemetry-details">
                    <div className="pipeline-telemetry-head">
                      <HStack gap={1.5} vAlign="center">
                        <Text type="label" weight="semibold">
                          {activePipeline.ticketId}
                        </Text>
                        <span className="hud-mono-tag">
                          {activePipeline.riskTier}/{activePipeline.autonomyLevel}
                        </span>
                      </HStack>

                      {activePipeline.qaVerdict === "PASS" ? (
                        <Badge variant="success" label="QA PASS" />
                      ) : activePipeline.qaVerdict === "CRITICAL_FAIL" ? (
                        <Badge variant="error" label="CRITICAL" />
                      ) : activePipeline.qaVerdict === "MINOR_FAIL" ? (
                        <Badge variant="warning" label="MINOR FAIL" />
                      ) : (
                        <Badge variant="orange" label={activePipeline.currentStage} />
                      )}
                    </div>

                    <span className="pipeline-meter-val">
                      Smart Zone &lt;40% · Cache {activePipeline.cacheHitPct.toFixed(1)}%
                    </span>

                    <div className="pipeline-shield-line">
                      <Icon
                        icon={
                          activePipeline.lethalTrifectaClear
                            ? ShieldCheck
                            : ShieldAlert
                        }
                        size="xsm"
                        color={
                          activePipeline.lethalTrifectaClear ? "success" : "error"
                        }
                      />
                      <span>
                        {activePipeline.lethalTrifectaClear
                          ? "Trifecta CLEAR"
                          : "Trifecta GUARDED"}
                      </span>
                      {activePipeline.obsidianRunId && (
                        <span className="hud-mono-tag">
                          {activePipeline.obsidianRunId}
                        </span>
                      )}
                    </div>
                  </div>
                </div>

                {activePipeline.routedSkills.length > 0 && (
                  <div className="pipeline-skill-strip">
                    <Icon icon={BookOpen} size="xsm" color="accent" />
                    <span className="hud-row-sub">
                      {activePipeline.routedSkills.join(" · ")}
                    </span>
                  </div>
                )}
              </div>

              <div className="pipeline-stepper-wrap">
                <Stepper
                  activeStep={activeStepIndex}
                  orientation="vertical"
                  indicatorPosition="on-track"
                  density="compact"
                  label="Full AI Agent Pipeline stages"
                  onStepClick={(idx) => {
                    const st = orderedStages[idx];
                    if (st) onInspectRole(st.role);
                  }}
                >
                  {orderedStages.map((stage, idx) => (
                    <Step
                      key={stage.id as PipelineStageId}
                      step={idx}
                      label={`${stage.id} · ${stage.shortLabel}`}
                      description={
                        stage.summary ?? stage.artifact ?? stage.label
                      }
                      status={stageStepStatus(stage.status)}
                      isOptional={stage.status === "skipped"}
                      endContent={
                        <span className="pipeline-role-pill">
                          {stage.role.toUpperCase()}
                        </span>
                      }
                    />
                  ))}
                </Stepper>
              </div>
            </div>
          )}
        </div>
      </section>
    );
  }
);

PipelinePanel.displayName = "PipelinePanel";
