import React, { useEffect, useMemo, useState } from "react";
import {
  ALL_PIPELINE_STAGE_IDS,
  DEFAULT_PIPELINE_STAGES,
  type AgentRoleId,
  type PipelineStageId,
} from "@agent-office/protocol";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { StatusDot } from "@astryxdesign/core/StatusDot";
import { Tab, TabList } from "@astryxdesign/core/TabList";
import { Text } from "@astryxdesign/core/Text";
import { BookOpen, Layers, Play, RefreshCw, Workflow } from "lucide-react";
import { useOfficeStore } from "../../store/office-store.ts";
import { selectActivePipeline } from "../../store/selectors.ts";
import { ModalDialog } from "../../shared/ui/ModalDialog.tsx";
import { PipelineFlowTab } from "./PipelineFlowTab.tsx";
import { PipelineVaultTab } from "./PipelineVaultTab.tsx";
import {
  PipelineCompoundTab,
  type DeduplicatedLesson,
} from "./PipelineCompoundTab.tsx";

export interface PipelineBoardModalProps {
  open: boolean;
  onClose: () => void;
  onInspectRole: (roleId: AgentRoleId) => void;
}

type BoardTab = "flow" | "vault" | "compound";

const PipelineBoardModalContent: React.FC<{
  onClose: () => void;
  onInspectRole: (roleId: AgentRoleId) => void;
}> = ({ onClose, onInspectRole }) => {
  const activePipeline = useOfficeStore(selectActivePipeline);
  const compoundLessons = useOfficeStore((s) => s.snapshot.compoundLessons);
  const roles = useOfficeStore((s) => s.roles);
  const vaultStatus = useOfficeStore((s) => s.vaultStatus);
  const pipelineCanvas = useOfficeStore((s) => s.pipelineCanvas);
  const pipelineLoading = useOfficeStore((s) => s.pipelineLoading);
  const pipelineError = useOfficeStore((s) => s.pipelineError);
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
  const [lessonError, setLessonError] = useState<string | null>(null);

  useEffect(() => {
    void fetchPipelineStatus();
    void fetchPipelineCanvas("cloud");
  }, [fetchPipelineStatus, fetchPipelineCanvas]);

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

  const stagesMap = activePipeline?.stages ?? DEFAULT_PIPELINE_STAGES;

  const completedCount = useMemo(() => {
    if (!activePipeline) return 0;
    return ALL_PIPELINE_STAGE_IDS.filter((id) => {
      const st = stagesMap[id]?.status;
      return st === "passed" || st === "skipped";
    }).length;
  }, [activePipeline, stagesMap]);

  const combinedLessons = useMemo<DeduplicatedLesson[]>(() => {
    const seen = new Set<string>();
    const out: DeduplicatedLesson[] = [];

    for (const entry of compoundLessons) {
      const normKey = `${entry.category.toLowerCase()}|${entry.lesson.trim().toLowerCase()}`;
      if (seen.has(normKey)) continue;
      seen.add(normKey);
      out.push({
        key: `live-${entry.id}`,
        category: entry.category,
        lesson: entry.lesson,
        ticketId: entry.ticketId,
        runId: entry.runId,
        badgeText: "LIVE SESSION",
        isLive: true,
      });
    }

    for (const [idx, entry] of (vaultStatus?.recentLessons ?? []).entries()) {
      const normKey = `${entry.category.toLowerCase()}|${entry.lesson.trim().toLowerCase()}`;
      if (seen.has(normKey)) continue;
      seen.add(normKey);
      out.push({
        key: `vault-${entry.date}-${idx}`,
        category: entry.category,
        lesson: entry.lesson,
        runId: entry.runId,
        badgeText: entry.date,
        isLive: false,
      });
    }

    return out;
  }, [compoundLessons, vaultStatus?.recentLessons]);

  const effectiveCacheHitPct: number | null = activePipeline
    ? activePipeline.cacheHitPct
    : (vaultStatus?.kpis.cloudAvgCacheHitPct ?? null);

  const handleSaveLesson = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = lessonText.trim();
    if (!trimmed) {
      setLessonSavedNotice(null);
      setLessonError("Enter a lesson or guardrail before recording.");
      return;
    }
    setSavingLesson(true);
    setLessonSavedNotice(null);
    setLessonError(null);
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
    } else {
      setLessonError(
        useOfficeStore.getState().lastError ?? "Failed to record compound lesson."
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
              {combinedLessons.length}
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
      {pipelineError && (
        <div style={{ marginBottom: "var(--spacing-3)" }}>
          <Banner
            status="error"
            title="Pipeline sync failed"
            description={pipelineError}
            endContent={
              <Button
                size="sm"
                variant="secondary"
                label="Retry"
                onClick={() => {
                  void fetchPipelineStatus();
                  void fetchPipelineCanvas("cloud");
                }}
              />
            }
          />
        </div>
      )}

      {activeTab === "flow" && (
        <PipelineFlowTab
          activePipeline={activePipeline}
          stagesMap={stagesMap}
          selectedStageId={selectedStageId}
          onSelectStage={setSelectedStageId}
          roleTintMap={roleTintMap}
          effectiveCacheHitPct={effectiveCacheHitPct}
          pipelineCanvas={pipelineCanvas}
          onClose={onClose}
          onInspectRole={onInspectRole}
        />
      )}

      {activeTab === "vault" && <PipelineVaultTab vaultStatus={vaultStatus} />}

      {activeTab === "compound" && (
        <PipelineCompoundTab
          combinedLessons={combinedLessons}
          lessonCategory={lessonCategory}
          onChangeCategory={setLessonCategory}
          lessonText={lessonText}
          onChangeLessonText={(val) => {
            setLessonText(val);
            if (lessonError) setLessonError(null);
          }}
          savingLesson={savingLesson}
          lessonSavedNotice={lessonSavedNotice}
          lessonError={lessonError}
          onSubmitLesson={(e) => void handleSaveLesson(e)}
        />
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
