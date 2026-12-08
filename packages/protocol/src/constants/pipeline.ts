import type { AgentRoleId } from "../schemas/common.ts";
import type {
  PipelineStageId,
  PipelineStageSnapshot,
  PipelineZone,
} from "../schemas/pipeline.ts";

export const ALL_PIPELINE_STAGE_IDS: readonly PipelineStageId[] = [
  "S0",
  "S1",
  "S2",
  "S3",
  "S4",
  "S5",
  "S6",
  "S7",
  "S8A",
  "S8B",
  "S9",
];

export interface PipelineStageDefinition {
  id: PipelineStageId;
  zone: PipelineZone;
  label: string;
  shortLabel: string;
  defaultRole: AgentRoleId;
  defaultSummary: string;
  defaultArtifact: string;
  ficBoundary?: boolean;
  artifactForTicket: (ticket: { id: string }) => string;
}

export const FULL_AI_PIPELINE_STAGES: readonly PipelineStageDefinition[] = [
  {
    id: "S0",
    zone: "intake",
    label: "Stage 0: Governance & Pre-Flight",
    shortLabel: "Pre-Flight",
    defaultRole: "em",
    defaultSummary:
      "Risk L0-L3, autonomy level, Lethal Trifecta check, and budget cap",
    defaultArtifact: "AGENTS.md + git status",
    artifactForTicket: (t) => `preflight/${t.id}.json`,
  },
  {
    id: "S1",
    zone: "intake",
    label: "Stage 1: Idea Honing & spec.md",
    shortLabel: "Spec Contract",
    defaultRole: "pm",
    defaultSummary:
      "Task contract: Objective, Constraints, Non-Goals, AC-1..N, and verify_cmd",
    defaultArtifact: "docs/specs/<ticket>.md",
    artifactForTicket: (t) => `docs/specs/${t.id}.md`,
  },
  {
    id: "S2",
    zone: "intake",
    label: "Stage 2: JIT Research -> research.md",
    shortLabel: "JIT Research",
    defaultRole: "tl",
    defaultSummary:
      "Bounded codebase grounding (<800 tokens) with verified file:line anchors",
    defaultArtifact: "docs/research/<ticket>.md",
    artifactForTicket: (t) => `docs/research/${t.id}.md`,
  },
  {
    id: "S3",
    zone: "finops",
    label: "Stage 3: Dynamic Skill & Lazy MCP",
    shortLabel: "Skill Route",
    defaultRole: "tl",
    defaultSummary:
      "Route top-k skills (max 3-4) and load MCP schemas lazily on demand",
    defaultArtifact: "jcode-kit route --top-k 3",
    artifactForTicket: () => "jcode-kit route --top-k 3",
  },
  {
    id: "S4",
    zone: "finops",
    label: "Stage 4: FinOps & FIC Boundary 1",
    shortLabel: "FinOps / FIC",
    defaultRole: "em",
    defaultSummary:
      "Static prefix cache check, Smart Zone context <= 40%, FIC compaction snapshot",
    defaultArtifact: "fic/<ticket>-boundary-1.md",
    ficBoundary: true,
    artifactForTicket: (t) => `fic/${t.id}-boundary-1.md`,
  },
  {
    id: "S5",
    zone: "execution",
    label: "Stage 5: Vertical-Slice plan.md",
    shortLabel: "Slice Plan",
    defaultRole: "tl",
    defaultSummary:
      "Tracer-bullet slice, Tidy First commit boundary, and git checkpoint SHA",
    defaultArtifact: "docs/adr/<ticket>.md",
    artifactForTicket: (t) => `docs/adr/${t.id}.md`,
  },
  {
    id: "S6",
    zone: "execution",
    label: "Stage 6: TDD Execute & Self-Heal",
    shortLabel: "TDD Execute",
    defaultRole: "be",
    defaultSummary:
      "Red-Green-Refactor, surgical edit/apply_patch, 3x fail anti-thrash escalation",
    defaultArtifact: ".worktrees/ticket-<id>",
    artifactForTicket: (t) => `.worktrees/ticket-${t.id}`,
  },
  {
    id: "S7",
    zone: "execution",
    label: "Stage 7: Build, Sandbox & Staged Deploy",
    shortLabel: "Build & Probe",
    defaultRole: "devops",
    defaultSummary:
      "Clean production build, /health and smoke probes, Director merge gate",
    defaultArtifact: "git merge agent/<id> -> main",
    artifactForTicket: (t) => `git merge agent/${t.id} -> main`,
  },
  {
    id: "S8A",
    zone: "verification",
    label: "Stage 8A: Automated QC (Deterministic)",
    shortLabel: "Auto QC",
    defaultRole: "reviewer",
    defaultSummary:
      "Strict typecheck, lint, unit/integration tests, secret scan, and diff review",
    defaultArtifact: "git diff main...agent/<id>",
    artifactForTicket: (t) => `git diff main...agent/${t.id}`,
  },
  {
    id: "S8B",
    zone: "verification",
    label: "Stage 8B: Fresh-Context Evaluator QA",
    shortLabel: "Fresh QA",
    defaultRole: "qa",
    defaultSummary:
      "Fresh-context evaluator: AC traceability check and adversarial edge probe",
    defaultArtifact: "qa/<ticket>-traceability.md",
    ficBoundary: true,
    artifactForTicket: (t) => `qa/${t.id}-traceability.md`,
  },
  {
    id: "S9",
    zone: "verification",
    label: "Stage 9: Executive Summary & Compound",
    shortLabel: "Compound",
    defaultRole: "em",
    defaultSummary:
      "FinOps ledger synced to Obsidian Run Note and reusable rule logged to Compound Lessons",
    defaultArtifact: "Compound Lessons.md",
    artifactForTicket: () => "Compound Lessons.md",
  },
];

export const DEFAULT_PIPELINE_STAGES: Record<
  PipelineStageId,
  PipelineStageSnapshot
> = Object.fromEntries(
  FULL_AI_PIPELINE_STAGES.map((def) => [
    def.id,
    {
      id: def.id,
      zone: def.zone,
      label: def.label,
      shortLabel: def.shortLabel,
      role: def.defaultRole,
      status: "pending" as const,
      summary: def.defaultSummary,
      artifact: def.defaultArtifact,
      ficBoundary: def.ficBoundary,
    },
  ])
) as Record<PipelineStageId, PipelineStageSnapshot>;
