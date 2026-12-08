import type {
  AgentRoleId,
  PipelineRunState,
  Ticket,
} from "@agent-office/protocol";
import type { WorkspaceSummary } from "../../ports/index.ts";
import { formatWorkspaceContext } from "./context.ts";

export function buildTriagePrompt(
  ticket: Ticket,
  pipeline: PipelineRunState | undefined,
  ws: WorkspaceSummary | null
): string {
  const wsCtx = formatWorkspaceContext(ws, { includeFiles: true });
  const parts = [
    `[Stage 0 Pre-Flight & Governance] Triage ticket ${ticket.id}: "${ticket.title}" (${ticket.description}). Size=${ticket.size}, Author=${ticket.authorRole}, Risk=${pipeline?.riskTier ?? "L2"}/${pipeline?.autonomyLevel ?? "A3"}, Trifecta=${pipeline?.lethalTrifectaClear !== false ? "CLEAR" : "GUARDED"}.`,
  ];
  if (wsCtx) parts.push(wsCtx);
  parts.push(
    "Respond in 1 turn without calling tools: give 2-4 crisp bullet points naming target files, acceptance checks (AC-1..N), and verify command."
  );
  return parts.join("\n\n");
}

export function buildSpecPrompt(
  ticket: Ticket,
  ws: WorkspaceSummary | null,
  emSummary?: string
): string {
  const wsCtx = formatWorkspaceContext(ws, { includeFiles: true });
  const parts = [
    `[Stage 1 Idea Honing & Task Contract] Write a concise product specification to docs/specs/${ticket.id}.md for "${ticket.title}": ${ticket.description}. Include Objective, Constraints, Non-Goals, and AC-1..N with verify commands.`,
  ];
  if (wsCtx) parts.push(wsCtx);
  if (emSummary) parts.push(`EM triage notes:\n${emSummary}`);
  parts.push(
    "Write the spec directly in 1-2 tool calls and reply with a 2-line summary."
  );
  return parts.join("\n\n");
}

export function buildDesignPrompt(
  ticket: Ticket,
  ws: WorkspaceSummary | null,
  pmSummary?: string
): string {
  const wsCtx = formatWorkspaceContext(ws, { includeFiles: true });
  const parts = [
    `[Stages 2-5 RPI Research, Skill Routing & Vertical-Slice Plan] Write a concise architecture decision record to docs/adr/${ticket.id}.md for "${ticket.title}" based on ${ticket.specPath}. Keep grounded file:line anchors, Tracer Bullet vertical slice, and Tidy First steps.`,
  ];
  if (wsCtx) parts.push(wsCtx);
  if (pmSummary) parts.push(`PM spec summary:\n${pmSummary}`);
  parts.push(
    "Keep file reads minimal, write the ADR directly in 1-2 tool calls, and reply with a 2-line summary."
  );
  return parts.join("\n\n");
}

export function buildImplementPrompt(
  ticket: Ticket,
  ws: WorkspaceSummary | null,
  stageOutputs: Partial<Record<AgentRoleId, string>>,
  feedbackNote?: string
): string {
  const wsCtx = formatWorkspaceContext(ws, {
    includeFiles: true,
    includeScripts: true,
    includeReferencedFiles: true,
  });
  const hasCheckScripts = Boolean(
    ws &&
      Object.keys(ws.scripts).some((k) =>
        /test|typecheck|check|lint|build/i.test(k)
      )
  );
  const parts = [
    `[Stage 6 TDD Execute & Surgical Edit] Implement ticket ${ticket.id}: "${ticket.title}"\nDescription: ${ticket.description}`,
  ];
  if (wsCtx) parts.push(wsCtx);
  if (stageOutputs.tl) {
    parts.push(`Tech Lead ADR summary:\n${stageOutputs.tl}`);
  } else if (stageOutputs.em) {
    parts.push(`EM triage notes:\n${stageOutputs.em}`);
  }
  if (feedbackNote) {
    parts.push(`Address feedback from prior verification:\n${feedbackNote}`);
  }
  parts.push(
    hasCheckScripts
      ? "Edit referenced files directly without re-reading them, batch any extra reads, run the relevant test/typecheck script once, and reply concisely."
      : "Edit referenced files directly without re-reading them (no package.json test/typecheck scripts exist, so skip probing with bash), and reply concisely with the changed files."
  );
  return parts.join("\n\n");
}

export function buildReviewPrompt(
  ticket: Ticket,
  ws: WorkspaceSummary | null
): string {
  const wsCtx = formatWorkspaceContext(ws, { includeStatus: true });
  const diffText = ticket.diffPreview ?? "";
  const isCompleteDiff =
    diffText.length > 0 && !diffText.includes("[diff truncated]");
  const parts = [
    `[Stage 8A Automated QC & Security Review] Review diff for ${ticket.id} (${ticket.title}):\n${diffText}`,
  ];
  if (wsCtx) parts.push(wsCtx);
  parts.push(
    isCompleteDiff
      ? "The full diff is above. Review correctness, secret hygiene, and security directly in 1 concise turn without calling tools unless a line is genuinely ambiguous. End with APPROVED or CHANGES_REQUESTED."
      : "Inspect only changed files needed to verify correctness and security, then reply concisely with APPROVED or CHANGES_REQUESTED."
  );
  return parts.join("\n\n");
}

export function buildQaPrompt(
  ticket: Ticket,
  ws: WorkspaceSummary | null,
  authorSummary?: string
): string {
  const wsCtx = formatWorkspaceContext(ws, {
    includeStatus: true,
    includeDiffStat: true,
    includeScripts: true,
  });
  const hasTestScripts = Boolean(
    ws && Object.keys(ws.scripts).some((k) => /test|check|typecheck/i.test(k))
  );
  const parts = [
    `[Stage 8B Fresh-Context Evaluator QA] Run QA verification, AC traceability check, and adversarial edge probe for ${ticket.id}: "${ticket.title}". End with PASS, MINOR_FAIL, or CRITICAL_FAIL.`,
  ];
  if (wsCtx) parts.push(wsCtx);
  if (authorSummary) {
    parts.push(`Author summary:\n${authorSummary}`);
  }
  parts.push(
    hasTestScripts
      ? "Run the targeted test script directly and report pass/fail results concisely in 1-2 turns."
      : "No package.json test scripts exist; verify the diff/status directly in 1 concise turn without probing for test runners."
  );
  return parts.join("\n\n");
}

export function buildMergePrepPrompt(
  ticket: Ticket,
  ws: WorkspaceSummary | null,
  priorSummary?: string,
  priorLabel?: string
): string {
  const wsCtx = formatWorkspaceContext(ws, {
    includeStatus: true,
    includeDiffStat: true,
    includeScripts: true,
  });
  const hasBuildScripts = Boolean(
    ws &&
      Object.keys(ws.scripts).some((k) =>
        /build|typecheck|lint|check/i.test(k)
      )
  );
  const parts = [
    `[Stage 7 Build, Sandbox & Staged Deploy] Verify build and prepare merge proposal for ${ticket.id} (${ticket.branch})`,
  ];
  if (wsCtx) parts.push(wsCtx);
  if (priorSummary && priorLabel) {
    parts.push(`${priorLabel}:\n${priorSummary}`);
  }
  parts.push(
    hasBuildScripts
      ? "Run only the necessary build/typecheck script once and summarize merge readiness concisely."
      : "No package.json build/typecheck scripts exist and git status/diff stat are above. Do not call tools; confirm merge readiness in 1 concise turn."
  );
  return parts.join("\n\n");
}
