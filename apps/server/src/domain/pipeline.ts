import {
  FULL_AI_PIPELINE_STAGES,
  type AgentRoleId,
  type AutonomyLevel,
  type PipelineProfile,
  type PipelineRunState,
  type PipelineStageDefinition,
  type PipelineStageId,
  type PipelineStageSnapshot,
  type QaVerdict,
  type RiskTier,
  type Ticket,
} from "@agent-office/protocol";

export { FULL_AI_PIPELINE_STAGES, type PipelineStageDefinition };

export interface LethalTrifectaAssessment {
  clear: boolean;
  legs: string[];
  notes: string;
}

const PRIVATE_DATA_RE =
  /\b(secret|token|api[_ -]?key|credential|sqlite|password|\.env|private|oauth|vault)\b/i;
const UNTRUSTED_INPUT_RE =
  /\b(untrusted|external|webhook|scrape|user[_ -]?upload|prompt[_ -]?injection|third[_ -]?party|html|email|slack|issue)\b/i;
const EXFIL_CAPABILITY_RE =
  /\b(curl|upload|post to|send email|exfil|publish|deploy prod|push external|http post|s3)\b/i;

export function assessLethalTrifecta(
  title: string,
  description: string
): LethalTrifectaAssessment {
  const haystack = `${title}\n${description}`;
  const legs: string[] = [];
  if (PRIVATE_DATA_RE.test(haystack)) legs.push("private-data");
  if (UNTRUSTED_INPUT_RE.test(haystack)) legs.push("untrusted-input");
  if (EXFIL_CAPABILITY_RE.test(haystack)) legs.push("external-exfil");

  if (legs.length === 3) {
    return {
      clear: false,
      legs,
      notes:
        "Lethal Trifecta detected (private data + untrusted input + outbound exfiltration). Require explicit Director confirmation for external steps.",
    };
  }
  if (legs.length === 2) {
    return {
      clear: true,
      legs,
      notes: `Elevated guard (${legs.join(" + ")}); third trifecta leg absent, sandbox policy enforced.`,
    };
  }
  return {
    clear: true,
    legs,
    notes:
      "Lethal Trifecta clear: isolated local worktree with allowlisted commands.",
  };
}

export function deriveGovernanceDefaults(args: {
  ticket: Ticket;
  trifecta: LethalTrifectaAssessment;
  requestedRisk?: RiskTier;
  requestedAutonomy?: AutonomyLevel;
}): { riskTier: RiskTier; autonomyLevel: AutonomyLevel } {
  const defaultRisk: RiskTier = !args.trifecta.clear
    ? "L3"
    : args.ticket.size === "L"
      ? "L2"
      : args.ticket.size === "M"
        ? "L2"
        : "L1";
  const riskTier = args.requestedRisk ?? defaultRisk;
  const defaultAutonomy: AutonomyLevel =
    riskTier === "L3"
      ? "A4"
      : riskTier === "L2"
        ? "A3"
        : riskTier === "L1"
          ? "A2"
          : "A1";
  return {
    riskTier,
    autonomyLevel: args.requestedAutonomy ?? defaultAutonomy,
  };
}

export function routeSkillsForTicket(
  title: string,
  description: string,
  authorRole: "fe" | "be"
): string[] {
  const text = `${title}\n${description}`;
  const routed = ["clean-code", "test-driven-development"];

  if (
    authorRole === "fe" ||
    /\b(ui|ux|css|theme|astryx|layout|modal|button|frontend|visual|design)\b/i.test(
      text
    )
  ) {
    routed.push("design-taste-frontend");
  } else if (
    /\b(auth|secret|token|security|sql|policy|sandbox|trifecta)\b/i.test(text)
  ) {
    routed.push("security-review");
  } else {
    routed.push("backend-architect");
  }

  routed.push("verification-before-completion");
  return routed.slice(0, 4);
}

export function buildInitialPipelineState(
  ticket: Ticket,
  options?: {
    profile?: PipelineProfile;
    riskTier?: RiskTier;
    autonomyLevel?: AutonomyLevel;
    obsidianRunId?: string;
    obsidianRunPath?: string;
    gitCheckpoint?: string;
    ticketBudgetUsd?: number;
    now?: number;
  }
): PipelineRunState {
  const now = options?.now ?? Date.now();
  const profile: PipelineProfile =
    options?.profile ?? ticket.pipelineProfile ?? "full-cloud-agent";
  const trifecta = assessLethalTrifecta(ticket.title, ticket.description);
  const { riskTier, autonomyLevel } = deriveGovernanceDefaults({
    ticket,
    trifecta,
    requestedRisk: options?.riskTier ?? ticket.riskTier,
    requestedAutonomy: options?.autonomyLevel ?? ticket.autonomyLevel,
  });
  const routedSkills = routeSkillsForTicket(
    ticket.title,
    ticket.description,
    ticket.authorRole
  );

  const stages = {} as Record<PipelineStageId, PipelineStageSnapshot>;
  for (const def of FULL_AI_PIPELINE_STAGES) {
    const role: AgentRoleId =
      def.id === "S6" ? ticket.authorRole : def.defaultRole;
    stages[def.id] = {
      id: def.id,
      zone: def.zone,
      label: def.label,
      shortLabel: def.shortLabel,
      role,
      status: "pending",
      artifact: def.artifactForTicket(ticket),
      ficBoundary: def.ficBoundary,
    };
  }

  return {
    ticketId: ticket.id,
    profile,
    riskTier,
    autonomyLevel,
    obsidianRunId: options?.obsidianRunId ?? ticket.obsidianRunId,
    obsidianRunPath: options?.obsidianRunPath,
    gitCheckpoint: options?.gitCheckpoint,
    lethalTrifectaClear: trifecta.clear,
    lethalTrifectaNotes: trifecta.notes,
    currentStage: "S0",
    contextUsagePct: 0,
    smartZoneOk: true,
    cacheHitPct: 0,
    tokensInput: 0,
    tokensCached: 0,
    tokensOutput: 0,
    spentUsd: ticket.spentUsd ?? 0,
    ticketBudgetUsd: options?.ticketBudgetUsd,
    budgetBurnPct: 0,
    circuitBreakerTripped: false,
    retries: 0,
    qaVerdict: "PENDING",
    routedSkills,
    stages,
    updatedAt: now,
  };
}

export function inferQaVerdict(output: string): QaVerdict {
  if (!output.trim()) return "MINOR_FAIL";
  const explicitMatches = Array.from(
    output.matchAll(/\b(CRITICAL_FAIL|MINOR_FAIL|PASS)\b/gi)
  );
  if (explicitMatches.length > 0) {
    const last = explicitMatches[explicitMatches.length - 1]![1]!.toUpperCase();
    if (last === "CRITICAL_FAIL") return "CRITICAL_FAIL";
    if (last === "MINOR_FAIL") return "MINOR_FAIL";
    return "PASS";
  }
  return "MINOR_FAIL";
}

export function inferReviewVerdict(
  output: string
): "APPROVED" | "CHANGES_REQUESTED" {
  if (!output.trim()) return "CHANGES_REQUESTED";
  const explicitMatches = Array.from(
    output.matchAll(
      /\b(NOT\s+APPROVED|REQUEST\s+CHANGES|CHANGES_REQUESTED|REQUEST_CHANGES|NEEDS_CHANGES|REJECTED|BLOCKED|APPROVED|LGTM)\b/gi
    )
  );
  if (explicitMatches.length > 0) {
    const last = explicitMatches[explicitMatches.length - 1]![1]!
      .toUpperCase()
      .replace(/\s+/g, "_");
    if (last === "APPROVED" || last === "LGTM") {
      return "APPROVED";
    }
    return "CHANGES_REQUESTED";
  }
  return "CHANGES_REQUESTED";
}

export function buildPipelineExecutiveSummary(args: {
  ticket: Ticket;
  pipeline: PipelineRunState;
  stageOutputs: Partial<Record<AgentRoleId, string>>;
}): string {
  const { ticket, pipeline } = args;
  const totalTok = pipeline.tokensInput + pipeline.tokensOutput;
  const lines = [
    `## Stage 9 Executive Summary (${ticket.id})`,
    `- **Ticket:** ${ticket.title} (Size \`${ticket.size}\`, Risk \`${pipeline.riskTier}/${pipeline.autonomyLevel}\`)`,
    `- **Outcome:** \`${ticket.stage}\` · QA Verdict: \`${pipeline.qaVerdict}\` · Lethal Trifecta: \`${pipeline.lethalTrifectaClear ? "CLEAR" : "GUARDED"}\``,
    `- **FinOps Ledger:** ${totalTok.toLocaleString("en-US")} tokens · Cache Hit \`${pipeline.cacheHitPct.toFixed(1)}%\` · Smart Zone \`${pipeline.contextUsagePct}%\` (${pipeline.smartZoneOk ? "OK" : "EXCEEDED"}) · Spend \`$${ticket.spentUsd.toFixed(4)}\``,
    `- **Skills Routed:** ${pipeline.routedSkills.join(", ")}`,
    pipeline.gitCheckpoint
      ? `- **Rollback Checkpoint:** \`${pipeline.gitCheckpoint}\``
      : `- **Branch:** \`${ticket.branch ?? `agent/${ticket.id}`}\``,
  ];
  if (pipeline.compoundLesson) {
    lines.push(`- **Compound Lesson:** ${pipeline.compoundLesson}`);
  }
  return lines.join("\n");
}

export function deriveCompoundLesson(args: {
  ticket: Ticket;
  pipeline: PipelineRunState;
  stageOutputs: Partial<Record<AgentRoleId, string>>;
}): string {
  const { ticket, pipeline } = args;
  if (ticket.stage === "Escalated") {
    return `Ticket ${ticket.id} escalated (${ticket.escalationReason ?? "guardrail triggered"}): tighten pre-flight acceptance checks and budget caps for ${ticket.size}-size ${ticket.authorRole.toUpperCase()} tasks.`;
  }
  if (!pipeline.lethalTrifectaClear) {
    return `Enforced Director approval gate for Lethal Trifecta task ${ticket.id} (${pipeline.riskTier}); keep untrusted inputs isolated from secret-bearing tools.`;
  }
  if (pipeline.cacheHitPct >= 70 && pipeline.smartZoneOk) {
    return `Shipped ${ticket.id} (${ticket.title}) inside Smart Zone (${pipeline.contextUsagePct}% context, ${pipeline.cacheHitPct.toFixed(0)}% cache hit) via ${pipeline.routedSkills.slice(0, 3).join(" + ")}.`;
  }
  return `Completed ${ticket.id} (${ticket.title}) with ${pipeline.qaVerdict} QA verdict; compact handoff notes at FIC boundaries to keep context under 40%.`;
}
