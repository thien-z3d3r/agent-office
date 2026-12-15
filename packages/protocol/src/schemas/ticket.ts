import { z } from "zod";
import {
  AgentRoleIdSchema,
  ModelIdValueSchema,
  ProviderIdSchema,
} from "./common.ts";
import {
  AutonomyLevelSchema,
  PipelineProfileSchema,
  RiskTierSchema,
} from "./pipeline.ts";

export const TicketSizeSchema = z.enum(["S", "M", "L"]);
export type TicketSize = z.infer<typeof TicketSizeSchema>;

export const TicketStageSchema = z.enum([
  "Triage",
  "Spec",
  "Design",
  "InProgress",
  "Review",
  "QA",
  "ReadyToMerge",
  "Done",
  "Escalated",
]);
export type TicketStage = z.infer<typeof TicketStageSchema>;

export const TicketCommentSchema = z.object({
  id: z.string(),
  author: z.union([AgentRoleIdSchema, z.literal("director")]),
  stage: TicketStageSchema,
  body: z.string(),
  createdAt: z.number(),
});
export type TicketComment = z.infer<typeof TicketCommentSchema>;

export const TicketSchema = z.object({
  id: z.string(),
  title: z.string().min(1),
  description: z.string(),
  size: TicketSizeSchema,
  stage: TicketStageSchema,
  assignee: AgentRoleIdSchema.nullable(),
  authorRole: z.enum(["fe", "be"]).default("fe"),
  branch: z.string().optional(),
  worktreePath: z.string().optional(),
  specPath: z.string().optional(),
  adrPath: z.string().optional(),
  diffPreview: z.string().optional(),
  reviewRounds: z.number().int().nonnegative().default(0),
  qaBounces: z.number().int().nonnegative().default(0),
  spentUsd: z.number().nonnegative().default(0),
  escalationReason: z.string().optional(),
  pipelineProfile: PipelineProfileSchema.optional(),
  riskTier: RiskTierSchema.optional(),
  autonomyLevel: AutonomyLevelSchema.optional(),
  obsidianRunId: z.string().optional(),
  comments: z.array(TicketCommentSchema).default([]),
  createdAt: z.number(),
  updatedAt: z.number(),
});
export type Ticket = z.infer<typeof TicketSchema>;

export const CreateTicketRequestSchema = z.object({
  title: z.string().trim().min(1, "Ticket title is required").max(240),
  description: z.string().trim().max(8000).default(""),
  size: TicketSizeSchema.default("S"),
  authorRole: z.enum(["fe", "be"]).default("fe"),
  mode: z.enum(["scripted", "live"]).default("scripted"),
  autoApproveMerge: z.boolean().default(false),
  pipelineProfile: PipelineProfileSchema.optional(),
  riskTier: RiskTierSchema.optional(),
  autonomyLevel: AutonomyLevelSchema.optional(),
  syncObsidian: z.boolean().optional(),
});
export type CreateTicketRequest = z.infer<typeof CreateTicketRequestSchema>;

export const TaskStatusSchema = z.enum([
  "queued",
  "running",
  "waiting_approval",
  "done",
  "failed",
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TaskTableRowSchema = z.object({
  id: z.string().min(1),
  ticketId: z.string().min(1),
  order: z.number().int().nonnegative(),
  role: AgentRoleIdSchema,
  provider: ProviderIdSchema,
  subAgentId: z.string().min(1),
  model: ModelIdValueSchema.nullable().optional(),
  title: z.string().min(1),
  artifactOrCmd: z.string(),
  status: TaskStatusSchema,
  outputPreview: z.string().default(""),
  updatedAt: z.number().int().nonnegative(),
});
export type TaskTableRow = z.infer<typeof TaskTableRowSchema>;
