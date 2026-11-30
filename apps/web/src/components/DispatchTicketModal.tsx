import React, { useEffect, useMemo, useState } from "react";
import type {
  PipelineProfile,
  RiskTier,
  TicketSize,
} from "@agent-office/protocol";
import { Badge } from "@astryxdesign/core/Badge";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { Selector } from "@astryxdesign/core/Selector";
import { Switch } from "@astryxdesign/core/Switch";
import { Text } from "@astryxdesign/core/Text";
import { TextArea } from "@astryxdesign/core/TextArea";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { Send, Workflow } from "lucide-react";
import { useOfficeStore } from "../store/office-store.ts";
import {
  countRoleModelOverrides,
  PROVIDER_META_BY_ID,
  resolveEffectiveDefaultModel,
} from "../store/provider-catalog.ts";
import { ModalDialog } from "./ModalDialog.tsx";

export interface DispatchTicketModalProps {
  open: boolean;
  onClose: () => void;
}

interface TaskPreset {
  id: string;
  label: string;
  badge: string;
  title: string;
  description: string;
  size: TicketSize;
  authorRole: "fe" | "be";
  pipelineProfile: PipelineProfile;
  riskTier: RiskTier;
}

const QUICK_TASK_PRESETS: readonly TaskPreset[] = [
  {
    id: "math-helper",
    label: "Math Helper",
    badge: "L · BE",
    title: "Add multiply(a, b) to src/math.ts",
    description:
      "Implement multiply(a, b) with strict TypeScript types and unit verification.",
    size: "L",
    authorRole: "be",
    pipelineProfile: "full-cloud-agent",
    riskTier: "L2",
  },
  {
    id: "ui-polish",
    label: "UI Polish Fix",
    badge: "S · FE",
    title: "Fix responsive toolbar overflow on narrow viewports",
    description:
      "Adjust flex wrapping and spacing tokens in the top toolbar so controls remain accessible below 960px.",
    size: "S",
    authorRole: "fe",
    pipelineProfile: "full-cloud-agent",
    riskTier: "L1",
  },
  {
    id: "api-rate-limit",
    label: "API Rate Limiter",
    badge: "M · BE",
    title: "Add sliding-window rate limiter to /api/dispatch",
    description:
      "Enforce per-client request quotas with Retry-After headers and automated QA stress tests.",
    size: "M",
    authorRole: "be",
    pipelineProfile: "full-cloud-agent",
    riskTier: "L2",
  },
  {
    id: "guarded-migration",
    label: "Guarded Migration",
    badge: "L3 · Local",
    title: "Migrate credential store to rotated AES-256-GCM keys",
    description:
      "Add key-versioned envelope encryption with rollback checkpoint and strict Lethal Trifecta guardrails.",
    size: "L",
    authorRole: "be",
    pipelineProfile: "local-model-lean",
    riskTier: "L3",
  },
];

const DispatchTicketModalContent: React.FC<{ onClose: () => void }> = ({
  onClose,
}) => {
  const activeProvider = useOfficeStore((s) => s.snapshot.activeProvider);
  const activeRuntime = useOfficeStore((s) => s.snapshot.activeRuntime);
  const activeModel = useOfficeStore((s) => s.snapshot.activeModel);
  const catalogDefault = useOfficeStore(
    (s) =>
      s.modelCatalogByProvider[s.snapshot.activeProvider]?.defaultModel ?? null
  );
  const roleOverrideCount = useOfficeStore((s) =>
    countRoleModelOverrides(s.snapshot.roleModels)
  );
  const vaultConnected = useOfficeStore((s) => Boolean(s.vaultStatus?.connected));
  const submitTicket = useOfficeStore((s) => s.submitTicket);
  const clearError = useOfficeStore((s) => s.clearError);
  const effectiveDefaultModel = resolveEffectiveDefaultModel(
    activeProvider,
    activeModel,
    catalogDefault
  );

  const [title, setTitle] = useState("Add multiply(a, b) to src/math.ts");
  const [description, setDescription] = useState(
    "Implement multiply(a, b) with strict TypeScript types and unit verification."
  );
  const [size, setSize] = useState<TicketSize>("L");
  const [authorRole, setAuthorRole] = useState<"fe" | "be">("be");
  const [mode, setMode] = useState<"scripted" | "live">("scripted");
  const [pipelineProfile, setPipelineProfile] =
    useState<PipelineProfile>("full-cloud-agent");
  const [riskTier, setRiskTier] = useState<RiskTier>("L2");
  const [syncObsidian, setSyncObsidian] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitFeedback, setSubmitFeedback] = useState<string | null>(null);

  useEffect(() => {
    setSubmitFeedback(null);
    setSubmitting(false);
  }, []);

  const sizeOptions = useMemo(
    () => [
      {
        value: "S",
        label: "Size S · Fast Fix",
        description: "EM triage -> Engineer -> Reviewer -> Merge",
      },
      {
        value: "M",
        label: "Size M · Feature + QA",
        description: "Adds dedicated QA Engineer test verification",
      },
      {
        value: "L",
        label: "Size L · Full 8-Role Flow",
        description: "PM spec + TL ADR + Dev + Review + QA + DevOps",
      },
    ],
    []
  );

  const authorOptions = useMemo(
    () => [
      {
        value: "be",
        label: "Backend Engineer (BE)",
        description: `Runs on ${PROVIDER_META_BY_ID[activeProvider].shortLabel}`,
      },
      {
        value: "fe",
        label: "Frontend Engineer (FE)",
        description: `Runs on ${PROVIDER_META_BY_ID[activeProvider].shortLabel}`,
      },
    ],
    [activeProvider]
  );

  const modeOptions = useMemo(
    () => [
      {
        value: "scripted",
        label: "Scripted Simulation ($0 cost)",
        description: "Deterministic local git worktree workflow preview",
      },
      {
        value: "live",
        label: `Live Provider (${PROVIDER_META_BY_ID[activeProvider].shortLabel})`,
        description: `${activeRuntime} · ${effectiveDefaultModel}${
          roleOverrideCount > 0 ? ` (+${roleOverrideCount} overrides)` : ""
        }`,
      },
    ],
    [activeProvider, activeRuntime, effectiveDefaultModel, roleOverrideCount]
  );

  const pipelineProfileOptions = useMemo(
    () => [
      {
        value: "full-cloud-agent",
        label: "Full Cloud Agent v2.0 (S0-S9)",
        description: "RPI + FIC Smart Zone + Dual QA/QC + Compound Loop",
      },
      {
        value: "local-model-lean",
        label: "Local Model Lean (32k)",
        description: "Strict XML contract & zero-cost local offload",
      },
    ],
    []
  );

  const riskOptions = useMemo(
    () => [
      {
        value: "L1",
        label: "L1 · Local Dev (A2)",
        description: "Low-risk local edits with automated tests",
      },
      {
        value: "L2",
        label: "L2 · PR / Staging (A3)",
        description: "Standard feature with Dual QA/QC & Director merge gate",
      },
      {
        value: "L3",
        label: "L3 · High-Risk / Guarded (A4)",
        description: "Strict Lethal Trifecta & rollback checkpoint enforcement",
      },
    ],
    []
  );

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      setSubmitFeedback("Ticket title is required before dispatching.");
      return;
    }

    setSubmitting(true);
    setSubmitFeedback(null);
    clearError();
    await submitTicket({
      title: trimmedTitle,
      description: description.trim(),
      size,
      authorRole,
      mode,
      pipelineProfile,
      riskTier,
      syncObsidian: syncObsidian || mode === "live",
    });
    setSubmitting(false);

    const apiError = useOfficeStore.getState().lastError;
    if (apiError) {
      setSubmitFeedback(apiError);
      return;
    }
    onClose();
  };

  const titleMissing = Boolean(submitFeedback && !title.trim());

  const applyPreset = (preset: TaskPreset) => {
    setTitle(preset.title);
    setDescription(preset.description);
    setSize(preset.size);
    setAuthorRole(preset.authorRole);
    setPipelineProfile(preset.pipelineProfile);
    setRiskTier(preset.riskTier);
    if (submitFeedback) setSubmitFeedback(null);
  };

  const executionPlan = useMemo(() => {
    const seat = authorRole.toUpperCase();
    const stages =
      size === "S"
        ? ["EM", seat, "REV"]
        : size === "M"
          ? ["EM", seat, "REV", "QA"]
          : ["PM", "TL", "EM", seat, "REV", "QA", "DEVOPS"];
    const profileLabel =
      pipelineProfile === "local-model-lean"
        ? "Local Lean (32k)"
        : "Cloud v2.0 (S0-S9)";
    const runtimeLabel =
      mode === "scripted"
        ? "Scripted · $0"
        : `Live · ${PROVIDER_META_BY_ID[activeProvider].shortLabel} · ${effectiveDefaultModel}`;
    return { stages, profileLabel, runtimeLabel };
  }, [activeProvider, authorRole, effectiveDefaultModel, mode, pipelineProfile, size]);

  return (
    <ModalDialog
      open
      width={600}
      purpose="form"
      title="Dispatch Task to Dev Office"
      subtitle={`Assigns a new ticket to ${PROVIDER_META_BY_ID[activeProvider].shortLabel} sub-agents`}
      onClose={onClose}
      footer={
        <>
          <Button variant="secondary" label="Cancel" onClick={onClose} />
          <Button
            variant="primary"
            type="submit"
            form="dispatch-ticket-form"
            icon={<Icon icon={Send} />}
            isLoading={submitting}
            label={submitting ? "Dispatching..." : "Dispatch Task"}
          />
        </>
      }
    >
      <form id="dispatch-ticket-form" onSubmit={(e) => void handleSubmit(e)}>
        <VStack gap={4}>
          {submitFeedback && !titleMissing && (
            <Banner status="error" title="Dispatch failed" description={submitFeedback} />
          )}

          <VStack gap={1.5}>
            <HStack gap={1.5} vAlign="center" hAlign="between">
              <Text type="label" weight="semibold">
                Task Presets
              </Text>
              <Text type="supporting">1-click fill</Text>
            </HStack>
            <div className="dispatch-presets-grid">
              {QUICK_TASK_PRESETS.map((preset) => {
                const isActive =
                  title.trim() === preset.title &&
                  size === preset.size &&
                  authorRole === preset.authorRole &&
                  riskTier === preset.riskTier;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    className="dispatch-preset-chip"
                    data-active={isActive ? "true" : undefined}
                    aria-pressed={isActive}
                    onClick={() => applyPreset(preset)}
                  >
                    <span className="dispatch-preset-title">{preset.label}</span>
                    <span className="dispatch-preset-sub">{preset.badge}</span>
                  </button>
                );
              })}
            </div>
          </VStack>

          <TextInput
            label="Ticket Title"
            isRequired
            hasAutoFocus
            width="100%"
            value={title}
            status={
              titleMissing
                ? { type: "error", message: submitFeedback ?? "Required" }
                : undefined
            }
            onChange={(val) => {
              setTitle(val);
              if (submitFeedback) setSubmitFeedback(null);
            }}
            placeholder="e.g. Add subtract(a, b) helper to src/math.ts"
          />

          <TextArea
            label="Task Specification & Acceptance Criteria"
            width="100%"
            value={description}
            onChange={setDescription}
            placeholder="Describe what the engineer, reviewer, and QA should verify..."
          />

          <div className="modal-grid-2">
            <Selector
              label="Workflow Size"
              width="100%"
              value={size}
              options={sizeOptions}
              onChange={(val) => setSize(val as TicketSize)}
            />

            <Selector
              label="Primary Engineer Seat"
              width="100%"
              value={authorRole}
              options={authorOptions}
              onChange={(val) => setAuthorRole(val as "fe" | "be")}
            />
          </div>

          <div className="modal-grid-2">
            <Selector
              label="Pipeline Profile"
              width="100%"
              value={pipelineProfile}
              options={pipelineProfileOptions}
              onChange={(val) => setPipelineProfile(val as PipelineProfile)}
            />

            <Selector
              label="Governance Risk Tier"
              width="100%"
              value={riskTier}
              options={riskOptions}
              onChange={(val) => setRiskTier(val as RiskTier)}
            />
          </div>

          <Selector
            label="Execution Runtime"
            width="100%"
            value={mode}
            options={modeOptions}
            onChange={(val) => setMode(val as "scripted" | "live")}
          />

          <div
            className="dispatch-plan-preview"
            aria-label="Execution plan preview"
          >
            <HStack gap={1.5} vAlign="center">
              <Icon icon={Workflow} size="xsm" color="accent" />
              <span className="dispatch-plan-chain">
                {executionPlan.stages.join(" -> ")}
              </span>
            </HStack>
            <HStack gap={1.5} vAlign="center" wrap="wrap">
              <Badge
                variant={
                  riskTier === "L3"
                    ? "error"
                    : riskTier === "L2"
                      ? "orange"
                      : "success"
                }
                label={riskTier}
              />
              <Badge variant="neutral" label={executionPlan.profileLabel} />
              <Badge
                variant={mode === "live" ? "orange" : "neutral"}
                label={executionPlan.runtimeLabel}
              />
            </HStack>
          </div>

          <HStack gap={2} vAlign="center" hAlign="between">
            <Switch
              size="sm"
              label="Sync Run Note & Compound Lesson to Obsidian Vault"
              value={syncObsidian || mode === "live"}
              onChange={setSyncObsidian}
            />
            <Text type="supporting">
              {vaultConnected ? "Vault connected" : "Local fallback"}
            </Text>
          </HStack>
        </VStack>
      </form>
    </ModalDialog>
  );
};

export const DispatchTicketModal: React.FC<DispatchTicketModalProps> =
  React.memo(({ open, onClose }) => {
    if (!open) return null;
    return <DispatchTicketModalContent onClose={onClose} />;
  });

DispatchTicketModal.displayName = "DispatchTicketModal";
