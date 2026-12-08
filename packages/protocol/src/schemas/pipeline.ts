import { z } from "zod";
import { AgentRoleIdSchema } from "./common.ts";

export const RiskTierSchema = z.enum(["L0", "L1", "L2", "L3"]);
export type RiskTier = z.infer<typeof RiskTierSchema>;

export const AutonomyLevelSchema = z.enum(["A1", "A2", "A3", "A4"]);
export type AutonomyLevel = z.infer<typeof AutonomyLevelSchema>;

export const PipelineProfileSchema = z.enum([
  "full-cloud-agent",
  "local-model-lean",
]);
export type PipelineProfile = z.infer<typeof PipelineProfileSchema>;

export const QaVerdictSchema = z.enum([
  "PENDING",
  "PASS",
  "MINOR_FAIL",
  "CRITICAL_FAIL",
]);
export type QaVerdict = z.infer<typeof QaVerdictSchema>;

export const PipelineZoneSchema = z.enum([
  "intake",
  "finops",
  "execution",
  "verification",
  "safety",
]);
export type PipelineZone = z.infer<typeof PipelineZoneSchema>;

export const PipelineStageIdSchema = z.enum([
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
]);
export type PipelineStageId = z.infer<typeof PipelineStageIdSchema>;

export const PipelineStageStatusSchema = z.enum([
  "pending",
  "active",
  "passed",
  "warn",
  "failed",
  "skipped",
]);
export type PipelineStageStatus = z.infer<typeof PipelineStageStatusSchema>;

export const PipelineStageSnapshotSchema = z.object({
  id: PipelineStageIdSchema,
  zone: PipelineZoneSchema,
  label: z.string().min(1),
  shortLabel: z.string().min(1),
  role: AgentRoleIdSchema,
  status: PipelineStageStatusSchema,
  summary: z.string().optional(),
  artifact: z.string().optional(),
  ficBoundary: z.boolean().optional(),
  startedAt: z.number().optional(),
  endedAt: z.number().optional(),
});
export type PipelineStageSnapshot = z.infer<typeof PipelineStageSnapshotSchema>;

export const PipelineRunStateSchema = z.object({
  ticketId: z.string().min(1),
  profile: PipelineProfileSchema.default("full-cloud-agent"),
  riskTier: RiskTierSchema.default("L2"),
  autonomyLevel: AutonomyLevelSchema.default("A3"),
  obsidianRunId: z.string().optional(),
  obsidianRunPath: z.string().optional(),
  gitCheckpoint: z.string().optional(),
  lethalTrifectaClear: z.boolean().default(true),
  lethalTrifectaNotes: z.string().optional(),
  currentStage: PipelineStageIdSchema.default("S0"),
  contextUsagePct: z.number().min(0).max(100).default(0),
  smartZoneOk: z.boolean().default(true),
  cacheHitPct: z.number().min(0).max(100).default(0),
  tokensInput: z.number().int().nonnegative().default(0),
  tokensCached: z.number().int().nonnegative().default(0),
  tokensOutput: z.number().int().nonnegative().default(0),
  spentUsd: z.number().nonnegative().default(0),
  ticketBudgetUsd: z.number().positive().optional(),
  budgetBurnPct: z.number().min(0).max(100).default(0),
  circuitBreakerTripped: z.boolean().default(false),
  retries: z.number().int().nonnegative().default(0),
  qaVerdict: QaVerdictSchema.default("PENDING"),
  routedSkills: z.array(z.string()).default([]),
  stages: z.record(PipelineStageIdSchema, PipelineStageSnapshotSchema),
  compoundLesson: z.string().optional(),
  updatedAt: z.number(),
});
export type PipelineRunState = z.infer<typeof PipelineRunStateSchema>;

export const CompoundLessonEntrySchema = z.object({
  id: z.string().min(1),
  ticketId: z.string().optional(),
  runId: z.string().optional(),
  category: z.string().min(1),
  lesson: z.string().min(1),
  ts: z.number(),
});
export type CompoundLessonEntry = z.infer<typeof CompoundLessonEntrySchema>;

export interface ObsidianRunSummary {
  runId: string;
  title: string;
  file: string;
  profile: PipelineProfile;
  status: string;
  riskTier: string;
  autonomyLevel: string;
  modelPrimary: string;
  tokensTotal: number;
  cacheHitPct: number;
  smartZoneOk: boolean;
  costUsd: number;
  qaVerdict: string;
  updated: string;
}

export interface ObsidianVaultKpis {
  totalRuns: number;
  cloudRuns: number;
  localRuns: number;
  firstPassQaRatePct: number | null;
  cloudAvgCacheHitPct: number | null;
  localOffloadRatioPct: number;
  smartZoneCompliancePct: number | null;
  totalCostUsd: number;
}

export interface ObsidianCompoundLesson {
  date: string;
  category: string;
  runId?: string;
  lesson: string;
}

export interface ObsidianCanvasNode {
  id: string;
  type: string;
  summary: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  color?: string;
}

export interface ObsidianCanvasEdge {
  id: string;
  fromNode: string;
  toNode: string;
  label?: string;
}

export interface ObsidianCanvasGraph {
  name: string;
  path: string;
  nodes: ObsidianCanvasNode[];
  edges: ObsidianCanvasEdge[];
}

export interface ObsidianVaultStatus {
  connected: boolean;
  workflowDir: string;
  workflowVersion: string;
  canvasCount: number;
  moduleCount: number;
  kpis: ObsidianVaultKpis;
  recentRuns: ObsidianRunSummary[];
  recentLessons: ObsidianCompoundLesson[];
}

export interface PipelineStatusResponse {
  vault: ObsidianVaultStatus;
  pipelines: Record<string, PipelineRunState>;
  compoundLessons: CompoundLessonEntry[];
}
