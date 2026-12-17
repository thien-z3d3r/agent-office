import {
  PROVIDER_DEFAULT_MODELS,
  resolveModelForRole as resolveProtocolModelForRole,
  type AgentRoleId,
  type ModelAlias,
  type ModelCatalogEntry,
  type ProviderId,
  type RuntimeKind,
} from "@agent-office/protocol";

export interface ModelAliasOption {
  value: ModelAlias;
  label: string;
  description: string;
}

export const MODEL_ALIAS_OPTIONS: readonly ModelAliasOption[] = [
  {
    value: "auto:flagship",
    label: "Auto: Flagship",
    description: "Follows the top live flagship model",
  },
  {
    value: "auto:coding",
    label: "Auto: Coding",
    description: "Follows the best live coding model",
  },
  {
    value: "auto:reasoning",
    label: "Auto: Reasoning",
    description: "Follows the best live reasoning model",
  },
  {
    value: "auto:balanced",
    label: "Auto: Balanced",
    description: "Follows the default balanced live model",
  },
  {
    value: "auto:fast",
    label: "Auto: Fast",
    description: "Follows the fastest low-latency live model",
  },
];

export type SettingsTab = "credentials" | "models";

export interface FrontendProviderMeta {
  id: ProviderId;
  label: string;
  shortLabel: string;
  authMode: "jcode-oauth" | "oauth" | "api-key";
  defaultRuntime: RuntimeKind;
  compatibleRuntimes: readonly RuntimeKind[];
  defaultModel: string;
  jcodeAuthKey:
    | "antigravity"
    | "openai"
    | "openai-api"
    | "anthropic-api"
    | "kimi"
    | "gemini-api";
  secretKey?:
    | "ANTIGRAVITY_OAUTH_TOKEN"
    | "ANTHROPIC_API_KEY"
    | "OPENAI_API_KEY"
    | "KIMI_API_KEY"
    | "GEMINI_API_KEY";
  secretLabel?: string;
  hint: string;
}

export const RUNTIME_LABELS: Record<RuntimeKind, string> = {
  "default-harness": "Default Harness (Coding & Workers)",
  "ai-sdk": "Direct AI SDK (Encrypted Credential)",
  jcode: "jcode CLI (Local Harness)",
  "claude-agent-sdk": "Claude Agent SDK",
  "codex-sdk": "Codex SDK",
  scripted: "Scripted Simulation",
};

export const PROVIDER_CATALOG: readonly FrontendProviderMeta[] = [
  {
    id: "antigravity",
    label: "Antigravity (jcode OAuth)",
    shortLabel: "Antigravity (jcode)",
    authMode: "jcode-oauth",
    defaultRuntime: "default-harness",
    compatibleRuntimes: ["default-harness", "jcode"],
    defaultModel: PROVIDER_DEFAULT_MODELS.antigravity,
    jcodeAuthKey: "antigravity",
    hint: "Uses local jcode CLI OAuth state. Tokens stay inside jcode.",
  },
  {
    id: "antigravity_oauth",
    label: "Antigravity (Direct OAuth)",
    shortLabel: "Antigravity (OAuth)",
    authMode: "oauth",
    defaultRuntime: "default-harness",
    compatibleRuntimes: ["default-harness", "ai-sdk"],
    defaultModel: PROVIDER_DEFAULT_MODELS.antigravity_oauth,
    jcodeAuthKey: "antigravity",
    secretKey: "ANTIGRAVITY_OAUTH_TOKEN",
    secretLabel: "Antigravity OAuth Access Token (ANTIGRAVITY_OAUTH_TOKEN)",
    hint: "Direct OAuth Bearer auth without jcode. Works with Google Gemini OAuth or ANTIGRAVITY_BASE_URL.",
  },
  {
    id: "claude",
    label: "Claude (Console / Proxy Key)",
    shortLabel: "Claude",
    authMode: "api-key",
    defaultRuntime: "default-harness",
    compatibleRuntimes: ["default-harness", "ai-sdk", "jcode"],
    defaultModel: PROVIDER_DEFAULT_MODELS.claude,
    jcodeAuthKey: "anthropic-api",
    secretKey: "ANTHROPIC_API_KEY",
    secretLabel: "Claude API Key (ANTHROPIC_API_KEY)",
    hint: "Supports official Anthropic Console keys or 3rd-party Claude proxies via optional ANTHROPIC_BASE_URL.",
  },
  {
    id: "openai_oauth",
    label: "OpenAI (ChatGPT OAuth)",
    shortLabel: "OpenAI (ChatGPT OAuth)",
    authMode: "jcode-oauth",
    defaultRuntime: "default-harness",
    compatibleRuntimes: ["default-harness", "jcode"],
    defaultModel: PROVIDER_DEFAULT_MODELS.openai_oauth,
    jcodeAuthKey: "openai",
    hint: "Uses local jcode ChatGPT OAuth login. Tokens stay inside jcode.",
  },
  {
    id: "openai_api",
    label: "OpenAI (Platform API Key)",
    shortLabel: "OpenAI (API Key)",
    authMode: "api-key",
    defaultRuntime: "default-harness",
    compatibleRuntimes: ["default-harness", "ai-sdk", "jcode"],
    defaultModel: PROVIDER_DEFAULT_MODELS.openai_api,
    jcodeAuthKey: "openai-api",
    secretKey: "OPENAI_API_KEY",
    secretLabel: "OpenAI API Key (OPENAI_API_KEY)",
    hint: "Used when OpenAI API Key is selected as the single active office provider.",
  },
  {
    id: "kimi_code",
    label: "Kimi Code (Coding API Key)",
    shortLabel: "Kimi Code",
    authMode: "api-key",
    defaultRuntime: "default-harness",
    compatibleRuntimes: ["default-harness", "ai-sdk", "jcode"],
    defaultModel: PROVIDER_DEFAULT_MODELS.kimi_code,
    jcodeAuthKey: "kimi",
    secretKey: "KIMI_API_KEY",
    secretLabel: "Kimi Code API Key (KIMI_API_KEY)",
    hint: "Used when Kimi Code is selected (api.kimi.com/coding/v1).",
  },
  {
    id: "gemini",
    label: "Gemini (Google API Key)",
    shortLabel: "Gemini",
    authMode: "api-key",
    defaultRuntime: "default-harness",
    compatibleRuntimes: ["default-harness", "ai-sdk", "jcode"],
    defaultModel: PROVIDER_DEFAULT_MODELS.gemini,
    jcodeAuthKey: "gemini-api",
    secretKey: "GEMINI_API_KEY",
    secretLabel: "Gemini API Key (GEMINI_API_KEY)",
    hint: "Used when Gemini is selected as the single active office provider.",
  },
];

export const PROVIDER_META_BY_ID: Record<ProviderId, FrontendProviderMeta> =
  Object.fromEntries(PROVIDER_CATALOG.map((p) => [p.id, p])) as Record<
    ProviderId,
    FrontendProviderMeta
  >;

export function countRoleModelOverrides(
  roleModels?: Partial<Record<AgentRoleId, string | null>> | null
): number {
  if (!roleModels) return 0;
  let count = 0;
  for (const key in roleModels) {
    if (roleModels[key as AgentRoleId]) count += 1;
  }
  return count;
}

export function countRoleRuntimeOverrides(
  roleRuntimes?: Partial<Record<AgentRoleId, RuntimeKind | null>> | null
): number {
  if (!roleRuntimes) return 0;
  let count = 0;
  for (const key in roleRuntimes) {
    if (roleRuntimes[key as AgentRoleId]) count += 1;
  }
  return count;
}

export function resolveEffectiveDefaultModel(
  provider: ProviderId,
  activeModel?: string | null,
  catalogDefault?: string | null
): string {
  return (
    activeModel ??
    catalogDefault ??
    PROVIDER_META_BY_ID[provider].defaultModel
  );
}

export function resolveModelForRole(args: {
  provider: ProviderId;
  roleId: AgentRoleId;
  activeModel?: string | null;
  roleModels?: Partial<Record<AgentRoleId, string | null>> | null;
  catalogDefault?: string | null;
  catalogModels?: readonly ModelCatalogEntry[];
}): string {
  return resolveProtocolModelForRole({
    provider: args.provider,
    roleId: args.roleId,
    activeModel: args.activeModel,
    roleModels: args.roleModels,
    defaultModel:
      args.catalogDefault ?? PROVIDER_META_BY_ID[args.provider].defaultModel,
    catalogModels: args.catalogModels,
  });
}
