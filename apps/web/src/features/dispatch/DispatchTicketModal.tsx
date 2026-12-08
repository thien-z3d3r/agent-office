import React, { useEffect, useMemo, useState } from "react";
import type {
  PipelineProfile,
  RiskTier,
  TicketSize,
} from "@agent-office/protocol";
import { Banner } from "@astryxdesign/core/Banner";
import { Button } from "@astryxdesign/core/Button";
import { Collapsible } from "@astryxdesign/core/Collapsible";
import { HStack } from "@astryxdesign/core/HStack";
import { Icon } from "@astryxdesign/core/Icon";
import { Selector } from "@astryxdesign/core/Selector";
import { Switch } from "@astryxdesign/core/Switch";
import { Text } from "@astryxdesign/core/Text";
import { TextArea } from "@astryxdesign/core/TextArea";
import { TextInput } from "@astryxdesign/core/TextInput";
import { VStack } from "@astryxdesign/core/VStack";
import { Send } from "lucide-react";
import { useOfficeStore } from "../../store/office-store.ts";
import {
  countRoleModelOverrides,
  PROVIDER_META_BY_ID,
  resolveEffectiveDefaultModel,
} from "../../store/provider-catalog.ts";
import { ModalDialog } from "../../shared/ui/ModalDialog.tsx";

export interface DispatchTicketModalProps {
  open: boolean;
  onClose: () => void;
}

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

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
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
        description: "Deterministic local simulation without live provider spend",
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

  const handleModeChange = (nextMode: "scripted" | "live") => {
    setMode(nextMode);
    if (nextMode === "live") {
      setSyncObsidian(true);
    }
  };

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
      syncObsidian,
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

          <Collapsible
            defaultIsOpen={false}
            trigger={
              <Text type="label" weight="semibold">
                Runtime, Governance &amp; Obsidian Options
              </Text>
            }
          >
            <VStack gap={3} style={{ paddingTop: "var(--spacing-3)" }}>
              <Selector
                label="Execution Runtime"
                width="100%"
                value={mode}
                options={modeOptions}
                onChange={(val) =>
                  handleModeChange(val as "scripted" | "live")
                }
              />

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

              <HStack gap={2} vAlign="center" hAlign="between">
                <Switch
                  size="sm"
                  label="Sync Run Note & Compound Lesson to Obsidian Vault"
                  value={syncObsidian}
                  onChange={setSyncObsidian}
                />
                <Text type="supporting">
                  {vaultConnected ? "Vault connected" : "Local fallback"}
                </Text>
              </HStack>
            </VStack>
          </Collapsible>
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
