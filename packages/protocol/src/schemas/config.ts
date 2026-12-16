import { z } from "zod";
import {
  AgentRoleIdSchema,
  ModelIdValueSchema,
  ProviderIdSchema,
  RoleModelOverridesSchema,
  RoleRuntimeOverridesSchema,
  RuntimeKindSchema,
} from "./common.ts";

export const ProviderConfigSchema = z.object({
  authMode: z.enum(["jcode-oauth", "oauth", "api-key"]),
  binary: z.string().optional(),
  envKey: z.string().optional(),
  baseUrl: z.string().url().optional(),
  jcodeProvider: z.string().optional(),
});
export type ProviderConfig = z.infer<typeof ProviderConfigSchema>;

export const RoleConfigSchema = z.object({
  id: AgentRoleIdSchema,
  title: z.string().min(1),
  zone: z.string().min(1),
  tint: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  accessory: z.string().min(1),
  tools: z.array(z.string()),
  allowCommands: z.array(z.string()),
});
export type RoleConfig = z.infer<typeof RoleConfigSchema>;

export const OfficeLimitsSchema = z.object({
  reviewRounds: z.number().int().positive().default(3),
  qaBounces: z.number().int().positive().default(2),
  askAgentPerStage: z.number().int().positive().default(3),
  maxTurnsPerStage: z.number().int().positive().default(25),
  ticketUsd: z.number().positive().default(2.0),
  dailyUsd: z.number().positive().default(15.0),
  stageTimeoutMs: z.number().int().positive().default(300_000),
  concurrency: z.object({
    total: z.number().int().positive().default(4),
  }),
});
export type OfficeLimits = z.infer<typeof OfficeLimitsSchema>;

export const OfficeConfigSchema = z.object({
  version: z.literal(1),
  activeProvider: ProviderIdSchema.default("antigravity"),
  activeRuntime: RuntimeKindSchema.optional(),
  activeModel: ModelIdValueSchema.nullable().optional(),
  roleModels: RoleModelOverridesSchema.optional(),
  roleRuntimes: RoleRuntimeOverridesSchema.optional(),
  office: z.object({
    name: z.string().min(1),
    host: z.string().default("127.0.0.1"),
    port: z.number().int().positive().default(4173),
    targetRepo: z.string().min(1),
    worktreesDir: z.string().min(1),
  }),
  obsidian: z
    .object({
      workflowDir: z.string().optional(),
      autoSync: z.boolean().default(true),
    })
    .optional(),
  providers: z.record(ProviderIdSchema, ProviderConfigSchema).default({}),
  limits: OfficeLimitsSchema,
  roles: z
    .array(RoleConfigSchema)
    .length(8)
    .refine(
      (roles) => new Set(roles.map((r) => r.id)).size === roles.length,
      "roles must contain 8 unique AgentRoleId entries"
    ),
});
export type OfficeConfig = z.infer<typeof OfficeConfigSchema>;
