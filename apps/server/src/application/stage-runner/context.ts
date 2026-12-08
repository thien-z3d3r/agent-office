import crypto from "node:crypto";
import type {
  AgentRoleId,
  PipelineStageId,
  PipelineStageStatus,
  QaVerdict,
  Ticket,
  TicketStage,
} from "@agent-office/protocol";
import {
  transitionTicket,
  type TicketTransitionAction,
  type WorkflowLimits,
} from "../../domain/ticket-machine.ts";
import type { WorkspaceSummary } from "../../ports/index.ts";
import type { StageRunnerContext } from "./types.ts";

const MAX_STAGE_HANDOFF_CHARS = 900;

export function formatWorkspaceContext(
  summary: WorkspaceSummary | null,
  options: {
    includeFiles?: boolean;
    includeStatus?: boolean;
    includeDiffStat?: boolean;
    includeScripts?: boolean;
    includeReferencedFiles?: boolean;
  }
): string {
  if (!summary) return "";
  const lines: string[] = [];
  if (options.includeFiles && summary.files.length > 0) {
    lines.push(
      `Repo files (${summary.files.length}): ${summary.files.join(", ")}`
    );
  }
  if (options.includeStatus && summary.statusShort.length > 0) {
    lines.push(`Git status:\n${summary.statusShort.join("\n")}`);
  }
  if (options.includeDiffStat && summary.diffStat) {
    lines.push(`Diff stat:\n${summary.diffStat}`);
  }
  if (options.includeScripts) {
    const entries = Object.entries(summary.scripts);
    if (entries.length > 0) {
      lines.push(
        `package.json scripts: ${entries.map(([k, v]) => `${k}="${v}"`).join("; ")}`
      );
    } else {
      lines.push("package.json scripts: none");
    }
  }
  if (
    options.includeReferencedFiles &&
    summary.referencedFiles &&
    summary.referencedFiles.length > 0
  ) {
    for (const file of summary.referencedFiles) {
      lines.push(
        `Current contents of ${file.path}:\n\`\`\`\n${file.content}\n\`\`\``
      );
    }
  }
  return lines.join("\n");
}

export function appendStageSummary(existing: string, delta: string): string {
  const combined = existing + delta;
  if (combined.length <= MAX_STAGE_HANDOFF_CHARS * 2) return combined;
  return combined.slice(-MAX_STAGE_HANDOFF_CHARS * 2);
}

export function finalizeStageSummary(raw: string): string {
  const cleaned = raw.trim();
  if (!cleaned) return "";
  if (cleaned.length <= MAX_STAGE_HANDOFF_CHARS) return cleaned;
  return cleaned.slice(-MAX_STAGE_HANDOFF_CHARS);
}

export function emitPipelineStage(
  ctx: StageRunnerContext,
  ticketId: string,
  stageId: PipelineStageId,
  status: PipelineStageStatus,
  extras?: {
    summary?: string;
    artifact?: string;
    contextUsagePct?: number;
    smartZoneOk?: boolean;
    cacheHitPct?: number;
    qaVerdict?: QaVerdict;
  }
): void {
  if (!ctx.getSnapshot().pipelines[ticketId]) return;
  ctx.emit({
    id: crypto.randomUUID(),
    ts: Date.now(),
    t: "pipeline.stage",
    ticketId,
    stageId,
    status,
    summary: extras?.summary,
    artifact: extras?.artifact,
    contextUsagePct: extras?.contextUsagePct,
    smartZoneOk: extras?.smartZoneOk,
    cacheHitPct: extras?.cacheHitPct,
    qaVerdict: extras?.qaVerdict,
  });
}

export function commitTransition(
  ctx: StageRunnerContext,
  ticket: Ticket,
  action: TicketTransitionAction,
  limits: WorkflowLimits
): Ticket {
  const next = transitionTicket(ticket, action, limits);
  ctx.emit({
    id: crypto.randomUUID(),
    ts: Date.now(),
    t: "ticket.upsert",
    ticket: next,
  });
  return next;
}

export function emitHandoff(
  ctx: StageRunnerContext,
  from: AgentRoleId,
  to: AgentRoleId,
  ticketId: string,
  stage: TicketStage,
  note: string
): void {
  ctx.emit({
    id: crypto.randomUUID(),
    ts: Date.now(),
    t: "handoff",
    from,
    to,
    ticketId,
    stage,
    note,
  });
}
