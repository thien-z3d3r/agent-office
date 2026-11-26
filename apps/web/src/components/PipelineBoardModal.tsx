import React, { useEffect, useMemo, useState } from "react";
import {
  ALL_PIPELINE_STAGE_IDS,
  type AgentRoleId,
  type PipelineRunState,
  type PipelineStageId,
  type PipelineStageSnapshot,
} from "@agent-office/protocol";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { Divider } from "@astryxdesign/core/Divider";
import { EmptyState } from "@astryxdesign/core/EmptyState";
import { Heading } from "@astryxdesign/core/Heading";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { Selector } from "@astryxdesign/core/Selector";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Tab, TabList } from "@astryxdesign/core/TabList";
import { Text } from "@astryxdesign/core/Text";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import {
  BookOpen,
  Cpu,
  ExternalLink,
  Layers,
  Play,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Workflow,
} from "lucide-react";
import { useOfficeStore } from "../store/office-store.ts";
import { ModalDialog } from "./ModalDialog.tsx";
import { RingGauge } from "./RingGauge.tsx";

export interface PipelineBoardModalProps {
  open: boolean;
  onClose: () => void;
  onInspectRole: (roleId: AgentRoleId) => void;
}

type BoardTab = "flow" | "vault" | "compound";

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

const FALLBACK_STAGES: Record<PipelineStageId, PipelineStageSnapshot> = {
  S0: {
    id: "S0",
    zone: "intake",
    label: "Stage 0: Governance & Pre-Flight",
    shortLabel: "Pre-Flight",
    role: "em",
    status: "pending",
    summary: "Risk L0-L3, Karpathy Autonomy Slider, Lethal Trifecta Shield & Budget Cap",
    artifact: "AGENTS.md + git status",
  },
  S1: {
    id: "S1",
    zone: "intake",
    label: "Stage 1: Idea Honing & spec.md",
    shortLabel: "Spec Contract",
    role: "pm",
    status: "pending",
    summary: "Harper Reed Task Contract: Objective, Constraints, Non-Goals, AC-1..N + verify_cmd",
    artifact: "docs/specs/<ticket>.md",
  },
  S2: {
    id: "S2",
    zone: "intake",
    label: "Stage 2: JIT Research -> research.md",
    shortLabel: "JIT Research",
    role: "tl",
    status: "pending",
    summary: "HumanLayer Playbook #2 (<800 tokens) with verified file:line anchors",
    artifact: "docs/research/<ticket>.md",
  },
  S3: {
    id: "S3",
    zone: "finops",
    label: "Stage 3: Dynamic Skill & Lazy MCP",
    shortLabel: "Skill Route",
    role: "tl",
    status: "pending",
    summary: "Route top-k skills (max 3-4) and load MCP schemas lazily on demand",
    artifact: "jcode-kit route --top-k 3",
  },
  S4: {
    id: "S4",
    zone: "finops",
    label: "Stage 4: FinOps & FIC Boundary 1",
    shortLabel: "FinOps / FIC",
    role: "em",
    status: "pending",
    ficBoundary: true,
    summary: "Static Prefix Cache >=70%, Context Smart Zone <40%, FIC compaction snapshot",
    artifact: "fic/<ticket>-boundary-1.md",
  },
  S5: {
    id: "S5",
    zone: "execution",
    label: "Stage 5: Vertical-Slice plan.md",
    shortLabel: "Slice Plan",
    role: "tl",
    status: "pending",
    summary: "Tracer Bullet slice, Tidy First commit boundary, Git Checkpoint SHA",
    artifact: "docs/adr/<ticket>.md",
  },
  S6: {
    id: "S6",
    zone: "execution",
    label: "Stage 6: TDD Execute & Self-Heal",
    shortLabel: "TDD Execute",
    role: "be",
    status: "pending",
    summary: "Red-Green-Refactor, surgical edit/apply_patch, 3x fail anti-thrash escalation",
    artifact: ".worktrees/ticket-<id>",
  },
  S7: {
    id: "S7",
    zone: "execution",
    label: "Stage 7: Build, Sandbox & Staged Deploy",
    shortLabel: "Build & Probe",
    role: "devops",
    status: "pending",
    summary: "Clean production build, /health & smoke probes, Director merge gate",
    artifact: "git merge agent/<id> -> main",
  },
  S8A: {
    id: "S8A",
    zone: "verification",
    label: "Stage 8A: Automated QC (Deterministic)",
    shortLabel: "Auto QC",
    role: "reviewer",
    status: "pending",
    summary: "Strict typecheck, lint, unit/integration tests, secret scan & diff review",
    artifact: "git diff main...agent/<id>",
  },
  S8B: {
    id: "S8B",
    zone: "verification",
    label: "Stage 8B: Fresh-Context Evaluator QA",
    shortLabel: "Fresh QA",
    role: "qa",
    status: "pending",
    ficBoundary: true,
    summary: "Playbook #5 unbiased evaluator: 100% AC traceability + adversarial edge probe",
    artifact: "qa/<ticket>-traceability.md",
  },
  S9: {
    id: "S9",
    zone: "verification",
    label: "Stage 9: Executive Summary & Compound",
    shortLabel: "Compound",
    role: "em",
    status: "pending",
    summary: "FinOps ledger synced to Obsidian Run Note & reusable rule logged to Compound Lessons",
    artifact: "Compound Lessons.md",
  },
};

function selectLatestPipeline(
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

const LESSON_CATEGORY_OPTIONS = [
  { value: "rule", label: "Guardrail Rule" },
  { value: "finops", label: "FinOps / Cache" },
  { value: "gotcha", label: "Repo Gotcha" },
  { value: "security", label: "Security / Trifecta" },
  { value: "eval", label: "QA / Eval" },
];

const PipelineBoardModalContent: React.FC<{
  onClose: () => void;
  onInspectRole: (roleId: AgentRoleId) => void;
}> = ({ onClose, onInspectRole }) => {
  const pipelines = useOfficeStore((s) => s.snapshot.pipelines);
  const compoundLessons = useOfficeStore((s) => s.snapshot.compoundLessons);
  const roles = useOfficeStore((s) => s.roles);
  const selectedTicketId = useOfficeStore((s) => s.selectedTicketId);
  const vaultStatus = useOfficeStore((s) => s.vaultStatus);
  const pipelineCanvas = useOfficeStore((s) => s.pipelineCanvas);
  const pipelineLoading = useOfficeStore((s) => s.pipelineLoading);
  const fetchPipelineStatus = useOfficeStore((s) => s.fetchPipelineStatus);
  const fetchPipelineCanvas = useOfficeStore((s) => s.fetchPipelineCanvas);
  const recordCompoundLesson = useOfficeStore((s) => s.recordCompoundLesson);
  const replayFixture = useOfficeStore((s) => s.replayFixture);

  const [activeTab, setActiveTab] = useState<BoardTab>("flow");
  const [selectedStageId, setSelectedStageId] = useState<PipelineStageId>("S0");
  const [lessonText, setLessonText] = useState("");
  const [lessonCategory, setLessonCategory] = useState("rule");
  const [savingLesson, setSavingLesson] = useState(false);
  const [lessonSavedNotice, setLessonSavedNotice] = useState<string | null>(null);

  useEffect(() => {
    void fetchPipelineStatus();
    void fetchPipelineCanvas("cloud");
  }, [fetchPipelineStatus, fetchPipelineCanvas]);

  const activePipeline = useMemo(
    () => selectLatestPipeline(pipelines, selectedTicketId),
    [pipelines, selectedTicketId]
  );

  useEffect(() => {
    if (activePipeline) {
      setSelectedStageId(activePipeline.currentStage);
    }
  }, [activePipeline?.ticketId, activePipeline?.currentStage]);

  const roleTintMap = useMemo(() => {
    const map: Partial<Record<AgentRoleId, string>> = {};
    for (const r of roles) {
      map[r.id] = r.tint;
    }
    return map;
  }, [roles]);

  const stagesMap = activePipeline?.stages ?? FALLBACK_STAGES;
  const selectedStage =
    stagesMap[selectedStageId] ?? FALLBACK_STAGES[selectedStageId];

  const hasActiveFlow = Boolean(
    activePipeline &&
      ALL_PIPELINE_STAGE_IDS.some(
        (id) =>
          stagesMap[id]?.status === "active" ||
          stagesMap[id]?.status === "passed"
      )
  );

  const completedCount = useMemo(() => {
    if (!activePipeline) return 0;
    return ALL_PIPELINE_STAGE_IDS.filter((id) => {
      const st = stagesMap[id]?.status;
      return st === "passed" || st === "skipped";
    }).length;
  }, [activePipeline, stagesMap]);

  const handleSaveLesson = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = lessonText.trim();
    if (!trimmed) return;
    setSavingLesson(true);
    setLessonSavedNotice(null);
    const ok = await recordCompoundLesson({
      ticketId: activePipeline?.ticketId,
      runId: activePipeline?.obsidianRunId,
      category: lessonCategory,
      lesson: trimmed,
    });
    setSavingLesson(false);
    if (ok) {
      setLessonText("");
      setLessonSavedNotice(
        vaultStatus?.connected
          ? "Saved to Agent Office & Obsidian Compound Lessons.md"
          : "Saved to Agent Office compound log"
      );
    }
  };

  const tabBar = (
    <div style={{ padding: "var(--spacing-2) var(--spacing-4) 0" }}>
      <TabList
        role="tablist"
        size="sm"
        hasDivider
        value={activeTab}
        onChange={(val) => setActiveTab(val as BoardTab)}
      >
        <Tab
          value="flow"
          panelId="pipeline-panel-flow"
          label="Pipeline Flow (S0-S9)"
          icon={<Icon icon={Workflow} size="xsm" />}
          endContent={
            activePipeline ? (
              <Text type="supporting" hasTabularNumbers>
                {completedCount}/11
              </Text>
            ) : undefined
          }
        />
        <Tab
          value="vault"
          panelId="pipeline-panel-vault"
          label="Obsidian Vault & KPIs"
          icon={<Icon icon={Layers} size="xsm" />}
          endContent={
            vaultStatus?.connected ? (
              <Text type="supporting" hasTabularNumbers>
                {vaultStatus.kpis.totalRuns}
              </Text>
            ) : undefined
          }
        />
        <Tab
          value="compound"
          panelId="pipeline-panel-compound"
          label="Compound Lessons"
          icon={<Icon icon={BookOpen} size="xsm" />}
          endContent={
            <Text type="supporting" hasTabularNumbers>
              {compoundLessons.length + (vaultStatus?.recentLessons.length ?? 0)}
            </Text>
          }
        />
      </TabList>
    </div>
  );

  return (
    <ModalDialog
      open
      width={920}
      title="Full AI Agent Pipeline"
      subtitle={
        activePipeline
          ? `${activePipeline.ticketId} · ${activePipeline.profile} · ${activePipeline.riskTier}/${activePipeline.autonomyLevel}${
              activePipeline.obsidianRunId
                ? ` · ${activePipeline.obsidianRunId}`
                : ""
            }`
          : "v2.0 Pro · RPI + FinOps + Dual QA/QC + Compound Learning Loop"
      }
      startContent={
        <span className="hud-brand-mark" aria-hidden="true">
          <Workflow size={15} strokeWidth={2.2} />
        </span>
      }
      endContent={
        <HStack gap={2} vAlign="center">
          <StatusDot
            variant={vaultStatus?.connected ? "success" : "neutral"}
            label={
              vaultStatus?.connected
                ? "Obsidian Vault synced"
                : "Obsidian Vault offline"
            }
          />
          <Badge
            variant={vaultStatus?.connected ? "success" : "neutral"}
            label={
              vaultStatus?.connected
                ? `Vault v${vaultStatus.workflowVersion}`
                : "Local Only"
            }
          />
        </HStack>
      }
      subheader={tabBar}
      onClose={onClose}
      footer={
        <HStack gap={2} vAlign="center" hAlign="between" style={{ width: "100%" }}>
          <HStack gap={2} vAlign="center">
            <Button
              size="sm"
              variant="secondary"
              icon={<Icon icon={Play} size="xsm" />}
              label="Replay Full S0-S9 Demo"
              onClick={() => {
                void replayFixture("full-ai-pipeline");
                setActiveTab("flow");
              }}
            />
            <Button
              size="sm"
              variant="ghost"
              icon={<Icon icon={RefreshCw} size="xsm" />}
              isLoading={pipelineLoading}
              label="Sync Vault"
              onClick={() => {
                void fetchPipelineStatus();
                void fetchPipelineCanvas("cloud");
              }}
            />
          </HStack>
          <Button variant="secondary" label="Close" onClick={onClose} />
        </HStack>
      }
    >
      {activeTab === "flow" && (
        <div id="pipeline-panel-flow" role="tabpanel">
          <VStack gap={3}>
            <div className="pipeline-kpi-strip">
              <div className="pipeline-kpi-tile studio-kpi-with-ring">
                <RingGauge
                  value={activePipeline?.contextUsagePct ?? 12}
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
                    activePipeline ? `${activePipeline.contextUsagePct}%` : "OK"
                  }
                  ariaLabel="Smart Zone context percentage"
                />
                <div className="studio-kpi-copy">
                  <span className="inspector-meta-label">Smart Zone</span>
                  <span className="pipeline-kpi-value">
                    {activePipeline ? `${activePipeline.contextUsagePct}%` : "Ready"}
                  </span>
                  <span className="hud-row-sub">Target &lt; 40%</span>
                </div>
              </div>

              <div className="pipeline-kpi-tile studio-kpi-with-ring">
                <RingGauge
                  value={
                    activePipeline
                      ? activePipeline.cacheHitPct
                      : vaultStatus?.kpis.cloudAvgCacheHitPct ?? 75.3
                  }
                  size={44}
                  strokeWidth={4}
                  tone="accent"
                  centerLabel={`${Math.round(
                    activePipeline
                      ? activePipeline.cacheHitPct
                      : vaultStatus?.kpis.cloudAvgCacheHitPct ?? 75.3
                  )}%`}
                  ariaLabel="Prompt cache hit percentage"
                />
                <div className="studio-kpi-copy">
                  <span className="inspector-meta-label">Cache Hit</span>
                  <span className="pipeline-kpi-value">
                    {activePipeline
                      ? `${activePipeline.cacheHitPct.toFixed(1)}%`
                      : `${(vaultStatus?.kpis.cloudAvgCacheHitPct ?? 75.3).toFixed(1)}%`}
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
              className="pipeline-flow-board studio-dot-canvas"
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
                      <span className="pipeline-zone-eyebrow">
                        {zone.eyebrow}
                      </span>
                      <span className="pipeline-zone-title">{zone.title}</span>
                    </header>

                    <div className="pipeline-zone-nodes">
                      {zone.stages.map((stageId) => {
                        const stage =
                          stagesMap[stageId] ?? FALLBACK_STAGES[stageId];
                        const isSelected = selectedStageId === stageId;
                        const roleTint = roleTintMap[stage.role] ?? "#d64e24";

                        return (
                          <button
                            key={stageId}
                            type="button"
                            className="pipeline-node-card"
                            data-status={stage.status}
                            data-selected={isSelected ? "true" : undefined}
                            onClick={() => setSelectedStageId(stageId)}
                          >
                            <div className="pipeline-node-top">
                              <span className="pipeline-node-id">
                                {stage.id}
                              </span>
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
              <HStack
                gap={3}
                vAlign="center"
                hAlign="between"
                wrap="wrap"
              >
                <VStack gap={1} style={{ flex: "1 1 360px", minWidth: 0 }}>
                  <HStack gap={2} vAlign="center" wrap="wrap">
                    <Heading level={4}>{selectedStage.label}</Heading>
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
                      FALLBACK_STAGES[selectedStage.id].summary}
                  </Text>
                  <HStack gap={2} vAlign="center" wrap="wrap">
                    <span className="hud-mono-tag">
                      Owner: {selectedStage.role.toUpperCase()}
                    </span>
                    {selectedStage.artifact && (
                      <span className="hud-mono-tag">
                        {selectedStage.artifact}
                      </span>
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
      )}

      {activeTab === "vault" && (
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
                      value={vaultStatus.kpis.firstPassQaRatePct}
                      size={44}
                      strokeWidth={4}
                      tone="success"
                      centerLabel={`${Math.round(vaultStatus.kpis.firstPassQaRatePct)}%`}
                      ariaLabel="First-pass QA rate"
                    />
                    <div className="studio-kpi-copy">
                      <span className="inspector-meta-label">First-Pass QA</span>
                      <span className="pipeline-kpi-value">
                        {vaultStatus.kpis.firstPassQaRatePct.toFixed(0)}%
                      </span>
                      <span className="hud-row-sub">Target &gt;= 85%</span>
                    </div>
                  </div>

                  <div className="pipeline-kpi-tile studio-kpi-with-ring">
                    <RingGauge
                      value={vaultStatus.kpis.cloudAvgCacheHitPct}
                      size={44}
                      strokeWidth={4}
                      tone="accent"
                      centerLabel={`${Math.round(vaultStatus.kpis.cloudAvgCacheHitPct)}%`}
                      ariaLabel="Cloud cache hit percentage"
                    />
                    <div className="studio-kpi-copy">
                      <span className="inspector-meta-label">Cloud Cache</span>
                      <span className="pipeline-kpi-value">
                        {vaultStatus.kpis.cloudAvgCacheHitPct.toFixed(1)}%
                      </span>
                      <span className="hud-row-sub">Target &gt;= 70%</span>
                    </div>
                  </div>

                  <div className="pipeline-kpi-tile studio-kpi-with-ring">
                    <RingGauge
                      value={vaultStatus.kpis.smartZoneCompliancePct}
                      size={44}
                      strokeWidth={4}
                      tone="success"
                      centerLabel={`${Math.round(vaultStatus.kpis.smartZoneCompliancePct)}%`}
                      ariaLabel="Smart Zone compliance"
                    />
                    <div className="studio-kpi-copy">
                      <span className="inspector-meta-label">Smart Zone</span>
                      <span className="pipeline-kpi-value">
                        {vaultStatus.kpis.smartZoneCompliancePct.toFixed(0)}%
                      </span>
                      <span className="hud-row-sub">&lt; 40%-65%</span>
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
                  <Heading level={4}>Recent Obsidian Run Notes</Heading>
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
      )}

      {activeTab === "compound" && (
        <div id="pipeline-panel-compound" role="tabpanel">
          <VStack gap={4}>
            <form onSubmit={(e) => void handleSaveLesson(e)}>
              <Card padding={3}>
                <VStack gap={3}>
                  <HStack gap={2} vAlign="center">
                    <Icon icon={Sparkles} size="sm" color="accent" />
                    <Heading level={4}>
                      Log Stage 9 Compound Engineering Lesson
                    </Heading>
                  </HStack>

                  {lessonSavedNotice && (
                    <Banner status="success" title={lessonSavedNotice} />
                  )}

                  <div className="pipeline-lesson-form-row">
                    <div style={{ width: 180, flexShrink: 0 }}>
                      <Selector
                        label="Category"
                        size="sm"
                        width="100%"
                        value={lessonCategory}
                        options={LESSON_CATEGORY_OPTIONS}
                        onChange={(val) => setLessonCategory(String(val))}
                      />
                    </div>
                    <div style={{ flex: "1 1 280px" }}>
                      <TextInput
                        label="Reusable Lesson / Guardrail"
                        size="sm"
                        width="100%"
                        value={lessonText}
                        onChange={setLessonText}
                        placeholder="e.g. Run FIC compaction before planning to keep context under 40%."
                      />
                    </div>
                    <Button
                      size="sm"
                      variant="primary"
                      type="submit"
                      isLoading={savingLesson}
                      icon={<Icon icon={Cpu} size="xsm" />}
                      label="Record Lesson"
                    />
                  </div>
                </VStack>
              </Card>
            </form>

            <Divider />

            <VStack gap={2}>
              <Heading level={4}>Session &amp; Vault Lessons</Heading>
              {compoundLessons.length === 0 &&
              (vaultStatus?.recentLessons.length ?? 0) === 0 ? (
                <EmptyState
                  isCompact
                  icon={<Icon icon={BookOpen} size="md" />}
                  title="No compound lessons logged yet"
                  description="Completed pipelines automatically record Stage 9 takeaways here and in Obsidian Compound Lessons.md."
                />
              ) : (
                <ul className="hud-list">
                  {compoundLessons.map((entry) => (
                    <li key={entry.id} className="pipeline-run-row">
                      <div className="hud-row-main">
                        <div className="hud-row-head">
                          <HStack gap={1.5} vAlign="center">
                            <Badge variant="orange" label={entry.category} />
                            {entry.ticketId && (
                              <span className="hud-mono-tag">
                                {entry.ticketId}
                              </span>
                            )}
                            {entry.runId && (
                              <span className="hud-mono-tag">{entry.runId}</span>
                            )}
                          </HStack>
                          <span className="hud-status-quiet">LIVE SESSION</span>
                        </div>
                        <Text type="body">{entry.lesson}</Text>
                      </div>
                    </li>
                  ))}
                  {(vaultStatus?.recentLessons ?? []).map((entry, idx) => (
                    <li
                      key={`${entry.date}-${idx}`}
                      className="pipeline-run-row"
                    >
                      <div className="hud-row-main">
                        <div className="hud-row-head">
                          <HStack gap={1.5} vAlign="center">
                            <Badge variant="neutral" label={entry.category} />
                            {entry.runId && (
                              <span className="hud-mono-tag">{entry.runId}</span>
                            )}
                          </HStack>
                          <span className="hud-status-quiet">{entry.date}</span>
                        </div>
                        <Text type="body">{entry.lesson}</Text>
                      </div>
                    </li>
                  ))}
                </ul>
              )}
            </VStack>
          </VStack>
        </div>
      )}
    </ModalDialog>
  );
};

export const PipelineBoardModal: React.FC<PipelineBoardModalProps> = React.memo(
  ({ open, onClose, onInspectRole }) => {
    if (!open) return null;
    return (
      <PipelineBoardModalContent
        onClose={onClose}
        onInspectRole={onInspectRole}
      />
    );
  }
);

PipelineBoardModal.displayName = "PipelineBoardModal";
