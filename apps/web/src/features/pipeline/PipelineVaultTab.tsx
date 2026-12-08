import React from "react";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { VStack } from "@astryxdesign/core/VStack";
import { Layers } from "lucide-react";
import type { ObsidianVaultStatus } from "../../store/office-store.ts";
import { RingGauge } from "../../shared/ui/RingGauge.tsx";

export interface PipelineVaultTabProps {
  vaultStatus: ObsidianVaultStatus | null;
}

export const PipelineVaultTab: React.FC<PipelineVaultTabProps> = ({
  vaultStatus,
}) => (
  <div id="pipeline-panel-vault" role="tabpanel">
    <VStack gap={4}>
      <Banner
        status={vaultStatus?.connected ? "success" : "info"}
        title={
          vaultStatus?.connected
            ? `Connected to Obsidian Agentic Workflows (v${vaultStatus.workflowVersion})`
            : "Obsidian Vault not detected at configured path"
        }
        description={
          vaultStatus?.connected
            ? `${vaultStatus.workflowDir} · ${vaultStatus.canvasCount} canvases · ${vaultStatus.moduleCount} M1-M7 modules synced with Agent Runs Dashboard.base`
            : "Set obsidian.workflowDir in office.config.yaml or OBSIDIAN_WORKFLOW_DIR to sync Run Notes and Compound Lessons."
        }
      />

      {vaultStatus?.connected && (
        <>
          <div className="pipeline-kpi-strip">
            <div className="pipeline-kpi-tile studio-kpi-with-ring">
              <RingGauge
                value={vaultStatus.kpis.firstPassQaRatePct ?? 0}
                size={44}
                strokeWidth={4}
                tone="success"
                centerLabel={
                  vaultStatus.kpis.firstPassQaRatePct !== null
                    ? `${Math.round(vaultStatus.kpis.firstPassQaRatePct)}%`
                    : "--"
                }
                ariaLabel="First-pass QA rate"
              />
              <div className="studio-kpi-copy">
                <span className="inspector-meta-label">First-Pass QA</span>
                <span className="pipeline-kpi-value">
                  {vaultStatus.kpis.firstPassQaRatePct !== null
                    ? `${vaultStatus.kpis.firstPassQaRatePct.toFixed(0)}%`
                    : "--"}
                </span>
                <span className="hud-row-sub">Target &gt;= 85%</span>
              </div>
            </div>

            <div className="pipeline-kpi-tile studio-kpi-with-ring">
              <RingGauge
                value={vaultStatus.kpis.cloudAvgCacheHitPct ?? 0}
                size={44}
                strokeWidth={4}
                tone="accent"
                centerLabel={
                  vaultStatus.kpis.cloudAvgCacheHitPct !== null
                    ? `${Math.round(vaultStatus.kpis.cloudAvgCacheHitPct)}%`
                    : "--"
                }
                ariaLabel="Cloud cache hit percentage"
              />
              <div className="studio-kpi-copy">
                <span className="inspector-meta-label">Cloud Cache</span>
                <span className="pipeline-kpi-value">
                  {vaultStatus.kpis.cloudAvgCacheHitPct !== null
                    ? `${vaultStatus.kpis.cloudAvgCacheHitPct.toFixed(1)}%`
                    : "--"}
                </span>
                <span className="hud-row-sub">Target &gt;= 70%</span>
              </div>
            </div>

            <div className="pipeline-kpi-tile studio-kpi-with-ring">
              <RingGauge
                value={vaultStatus.kpis.smartZoneCompliancePct ?? 0}
                size={44}
                strokeWidth={4}
                tone="success"
                centerLabel={
                  vaultStatus.kpis.smartZoneCompliancePct !== null
                    ? `${Math.round(vaultStatus.kpis.smartZoneCompliancePct)}%`
                    : "--"
                }
                ariaLabel="Smart Zone compliance"
              />
              <div className="studio-kpi-copy">
                <span className="inspector-meta-label">Smart Zone</span>
                <span className="pipeline-kpi-value">
                  {vaultStatus.kpis.smartZoneCompliancePct !== null
                    ? `${vaultStatus.kpis.smartZoneCompliancePct.toFixed(0)}%`
                    : "--"}
                </span>
                <span className="hud-row-sub">&lt; 40% target</span>
              </div>
            </div>

            <div className="pipeline-kpi-tile">
              <span className="inspector-meta-label">Vault Runs</span>
              <span className="pipeline-kpi-value">
                {vaultStatus.kpis.totalRuns}
              </span>
              <span className="hud-row-sub">
                ${vaultStatus.kpis.totalCostUsd.toFixed(2)} total spend
              </span>
            </div>
          </div>

          <VStack gap={2}>
            <Heading level={3}>Recent Obsidian Run Notes</Heading>
            {vaultStatus.recentRuns.length === 0 ? (
              <EmptyState
                isCompact
                icon={<Icon icon={Layers} size="md" />}
                title="No run notes yet"
                description="Dispatch a live ticket with Obsidian sync enabled to log a Run Note."
              />
            ) : (
              <ul className="hud-list">
                {vaultStatus.recentRuns.map((run) => (
                  <li key={run.runId} className="pipeline-run-row">
                    <div className="hud-row-main">
                      <div className="hud-row-head">
                        <span className="hud-row-title">
                          {run.runId} · {run.title}
                        </span>
                        <HStack gap={1.5} vAlign="center">
                          <Badge
                            variant={
                              run.qaVerdict === "PASS"
                                ? "success"
                                : run.qaVerdict === "CRITICAL_FAIL"
                                  ? "error"
                                  : run.status === "running"
                                    ? "orange"
                                    : "neutral"
                            }
                            label={
                              run.qaVerdict !== "PENDING"
                                ? run.qaVerdict
                                : run.status
                            }
                          />
                        </HStack>
                      </div>
                      <div className="hud-row-meta">
                        <span className="hud-mono-tag">
                          {run.riskTier}/{run.autonomyLevel}
                        </span>
                        <span className="hud-mono-tag">
                          {run.modelPrimary}
                        </span>
                        <span>
                          {run.tokensTotal.toLocaleString("en-US")} tok ·{" "}
                          {run.cacheHitPct.toFixed(1)}% cache · $
                          {run.costUsd.toFixed(3)}
                        </span>
                      </div>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </VStack>
        </>
      )}
    </VStack>
  </div>
);
