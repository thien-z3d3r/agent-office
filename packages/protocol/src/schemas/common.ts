import { z } from "zod";

export const AgentRoleIdSchema = z.enum([
  "em",
  "pm",
  "tl",
  "fe",
  "be",
  "qa",
  "reviewer",
  "devops",
]);
export type AgentRoleId = z.infer<typeof AgentRoleIdSchema>;

export const AgentStatusSchema = z.enum([
  "idle",
  "thinking",
  "reading",
  "writing",
  "executing",
  "browsing",
  "waiting_approval",
  "handoff",
  "standup",
  "error",
  "done",
]);
export type AgentStatus = z.infer<typeof AgentStatusSchema>;

export const ProviderIdSchema = z.enum([
  "antigravity",
  "antigravity_oauth",
  "claude",
  "openai_oauth",
  "openai_api",
  "kimi_code",
  "gemini",
]);
export type ProviderId = z.infer<typeof ProviderIdSchema>;

export const RuntimeKindSchema = z.enum([
  "default-harness",
  "ai-sdk",
  "jcode",
  "claude-agent-sdk",
  "codex-sdk",
  "scripted",
]);
export type RuntimeKind = z.infer<typeof RuntimeKindSchema>;

export const ModelIdValueSchema = z
  .string()
  .refine(
    (s) => !/[\u0000-\u001f\u007f]/.test(s),
    "Model ID cannot contain control characters"
  )
  .transform((s) => s.trim())
  .pipe(
    z
      .string()
      .min(1, "Model ID cannot be empty")
      .max(160, "Model ID exceeds 160 character limit")
  );

const RoleOverrideValueSchema = ModelIdValueSchema.nullable();

export const RoleModelOverridesSchema = z
  .object({
    em: RoleOverrideValueSchema,
    pm: RoleOverrideValueSchema,
    tl: RoleOverrideValueSchema,
    fe: RoleOverrideValueSchema,
    be: RoleOverrideValueSchema,
    qa: RoleOverrideValueSchema,
    reviewer: RoleOverrideValueSchema,
    devops: RoleOverrideValueSchema,
  })
  .partial()
  .strict();
export type RoleModelOverrides = z.infer<typeof RoleModelOverridesSchema>;

export const RoleModelMapSchema = z
  .object({
    em: ModelIdValueSchema,
    pm: ModelIdValueSchema,
    tl: ModelIdValueSchema,
    fe: ModelIdValueSchema,
    be: ModelIdValueSchema,
    qa: ModelIdValueSchema,
    reviewer: ModelIdValueSchema,
    devops: ModelIdValueSchema,
  })
  .partial()
  .strict();
export type RoleModelMap = z.infer<typeof RoleModelMapSchema>;

const RoleRuntimeOverrideValueSchema = RuntimeKindSchema.nullable();

export const RoleRuntimeOverridesSchema = z
  .object({
    em: RoleRuntimeOverrideValueSchema,
    pm: RoleRuntimeOverrideValueSchema,
    tl: RoleRuntimeOverrideValueSchema,
    fe: RoleRuntimeOverrideValueSchema,
    be: RoleRuntimeOverrideValueSchema,
    qa: RoleRuntimeOverrideValueSchema,
    reviewer: RoleRuntimeOverrideValueSchema,
    devops: RoleRuntimeOverrideValueSchema,
  })
  .partial()
  .strict();
export type RoleRuntimeOverrides = z.infer<
  typeof RoleRuntimeOverridesSchema
>;

export const RoleRuntimeMapSchema = z
  .object({
    em: RuntimeKindSchema,
    pm: RuntimeKindSchema,
    tl: RuntimeKindSchema,
    fe: RuntimeKindSchema,
    be: RuntimeKindSchema,
    qa: RuntimeKindSchema,
    reviewer: RuntimeKindSchema,
    devops: RuntimeKindSchema,
  })
  .partial()
  .strict();
export type RoleRuntimeMap = z.infer<typeof RoleRuntimeMapSchema>;

export const ModelTierSchema = z.enum([
  "flagship",
  "balanced",
  "fast",
  "reasoning",
  "coding",
  "custom",
]);
export type ModelTier = z.infer<typeof ModelTierSchema>;

export const ModelApiStyleSchema = z.enum([
  "anthropic-messages",
  "openai-chat",
  "openai-responses",
  "gemini-generateContent",
]);
export type ModelApiStyle = z.infer<typeof ModelApiStyleSchema>;

export const ModelCapabilitiesSchema = z.object({
  tools: z.boolean(),
  reasoning: z.boolean(),
  vision: z.boolean(),
  promptCaching: z.boolean(),
  streaming: z.boolean(),
  apiStyle: ModelApiStyleSchema,
});
export type ModelCapabilities = z.infer<typeof ModelCapabilitiesSchema>;

export const ModelPricingSchema = z.object({
  inputPer1M: z.number().nonnegative(),
  outputPer1M: z.number().nonnegative(),
  cachedInputPer1M: z.number().nonnegative().optional(),
});
export type ModelPricing = z.infer<typeof ModelPricingSchema>;

export const ModelLifecycleSchema = z.enum([
  "live",
  "curated_fallback",
  "deprecated",
  "unavailable",
]);
export type ModelLifecycle = z.infer<typeof ModelLifecycleSchema>;

export const ModelSyncStatusSchema = z.enum([
  "ok",
  "auth_missing",
  "auth_expired",
  "cli_missing",
  "rate_limited",
  "network_error",
]);
export type ModelSyncStatus = z.infer<typeof ModelSyncStatusSchema>;

export const ModelAliasSchema = z.enum([
  "auto:flagship",
  "auto:coding",
  "auto:balanced",
  "auto:fast",
  "auto:reasoning",
]);
export type ModelAlias = z.infer<typeof ModelAliasSchema>;

export const ModelCatalogEntrySchema = z.object({
  id: ModelIdValueSchema,
  label: z.string().min(1),
  tier: ModelTierSchema,
  capabilitySummary: z.string().min(1),
  contextWindow: z.number().int().positive().optional(),
  maxOutputTokens: z.number().int().positive().optional(),
  isDefault: z.boolean().optional(),
  source: z.enum(["curated", "live", "custom"]),
  available: z.boolean(),
  capabilities: ModelCapabilitiesSchema.optional(),
  pricing: ModelPricingSchema.optional(),
  lifecycle: ModelLifecycleSchema.optional(),
  authSource: z.enum(["api-key", "oauth-jcode", "oauth-direct"]).optional(),
  createdAt: z.string().optional(),
});
export type ModelCatalogEntry = z.infer<typeof ModelCatalogEntrySchema>;

export const ProviderModelCatalogSchema = z.object({
  provider: ProviderIdSchema,
  defaultModel: ModelIdValueSchema,
  activeModel: ModelIdValueSchema.nullable(),
  roleModels: RoleModelMapSchema,
  source: z.enum(["curated", "live"]),
  models: z.array(ModelCatalogEntrySchema),
  discoveredAt: z.string().min(1),
  syncStatus: ModelSyncStatusSchema.optional(),
  syncError: z.string().nullable().optional(),
  stale: z.boolean().optional(),
  deprecatedPinnedModels: z.array(z.string()).optional(),
});
export type ProviderModelCatalog = z.infer<typeof ProviderModelCatalogSchema>;

export const ModelsCatalogResponseSchema = z.object({
  activeProvider: ProviderIdSchema,
  activeRuntime: RuntimeKindSchema,
  activeModel: ModelIdValueSchema.nullable(),
  roleModels: RoleModelMapSchema,
  providers: z.record(ProviderIdSchema, ProviderModelCatalogSchema),
});
export type ModelsCatalogResponse = z.infer<typeof ModelsCatalogResponseSchema>;
