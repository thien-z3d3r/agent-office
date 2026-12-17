import {
  PROVIDER_DEFAULT_MODELS,
  type ProviderId,
  type RuntimeKind,
} from "@agent-office/protocol";

export const MANAGED_SECRET_KEYS = [
  "ANTIGRAVITY_OAUTH_TOKEN",
  "ANTIGRAVITY_OAUTH_CLIENT_ID",
  "ANTIGRAVITY_OAUTH_CLIENT_SECRET",
  "ANTIGRAVITY_OAUTH_REFRESH_TOKEN",
  "ANTIGRAVITY_OAUTH_EXPIRES_AT",
  "ANTHROPIC_API_KEY",
  "ANTHROPIC_BASE_URL",
  "OPENAI_API_KEY",
  "KIMI_API_KEY",
  "GEMINI_API_KEY",
] as const;

export type ManagedSecretKey = (typeof MANAGED_SECRET_KEYS)[number];

export const MANAGED_SECRET_KEY_SET: ReadonlySet<string> = new Set(
  MANAGED_SECRET_KEYS
);

export const SCRUBBED_SECRET_ENV_KEYS = [
  ...MANAGED_SECRET_KEYS,
  "ANTHROPIC_AUTH_TOKEN",
  "MOONSHOT_API_KEY",
  "GOOGLE_API_KEY",
  "GOOGLE_GENERATIVE_AI_API_KEY",
  "OFFICE_MASTER_KEY",
  "OFFICE_ACCESS_TOKEN",
] as const;

export interface ProviderMetadata {
  authMode: "jcode-oauth" | "oauth" | "api-key";
  defaultRuntime: RuntimeKind;
  supportedRuntimes: readonly RuntimeKind[];
  jcodeProvider: string;
  envKey: ManagedSecretKey;
  defaultModel: string;
}

export const PROVIDER_METADATA: Record<ProviderId, ProviderMetadata> = {
  antigravity: {
    authMode: "jcode-oauth",
    defaultRuntime: "default-harness",
    supportedRuntimes: ["default-harness", "jcode", "scripted"],
    jcodeProvider: "antigravity",
    envKey: "GEMINI_API_KEY",
    defaultModel: PROVIDER_DEFAULT_MODELS.antigravity,
  },
  antigravity_oauth: {
    authMode: "oauth",
    defaultRuntime: "default-harness",
    supportedRuntimes: ["default-harness", "ai-sdk", "scripted"],
    jcodeProvider: "antigravity",
    envKey: "ANTIGRAVITY_OAUTH_TOKEN",
    defaultModel: PROVIDER_DEFAULT_MODELS.antigravity_oauth,
  },
  claude: {
    authMode: "api-key",
    defaultRuntime: "default-harness",
    supportedRuntimes: ["default-harness", "ai-sdk", "jcode", "scripted"],
    jcodeProvider: "anthropic-api",
    envKey: "ANTHROPIC_API_KEY",
    defaultModel: PROVIDER_DEFAULT_MODELS.claude,
  },
  openai_oauth: {
    authMode: "jcode-oauth",
    defaultRuntime: "default-harness",
    supportedRuntimes: ["default-harness", "jcode", "scripted"],
    jcodeProvider: "openai",
    envKey: "OPENAI_API_KEY",
    defaultModel: PROVIDER_DEFAULT_MODELS.openai_oauth,
  },
  openai_api: {
    authMode: "api-key",
    defaultRuntime: "default-harness",
    supportedRuntimes: ["default-harness", "ai-sdk", "jcode", "scripted"],
    jcodeProvider: "openai-api",
    envKey: "OPENAI_API_KEY",
    defaultModel: PROVIDER_DEFAULT_MODELS.openai_api,
  },
  kimi_code: {
    authMode: "api-key",
    defaultRuntime: "default-harness",
    supportedRuntimes: ["default-harness", "ai-sdk", "jcode", "scripted"],
    jcodeProvider: "kimi",
    envKey: "KIMI_API_KEY",
    defaultModel: PROVIDER_DEFAULT_MODELS.kimi_code,
  },
  gemini: {
    authMode: "api-key",
    defaultRuntime: "default-harness",
    supportedRuntimes: ["default-harness", "ai-sdk", "jcode", "scripted"],
    jcodeProvider: "gemini-api",
    envKey: "GEMINI_API_KEY",
    defaultModel: PROVIDER_DEFAULT_MODELS.gemini,
  },
};

export function validateRuntimeForProvider(
  provider: ProviderId,
  runtime: RuntimeKind
): void {
  const meta = PROVIDER_METADATA[provider];
  if (meta.supportedRuntimes.includes(runtime)) {
    return;
  }
  if (meta.authMode === "jcode-oauth" && runtime === "ai-sdk") {
    throw new Error(
      `Provider "${provider}" uses jcode OAuth and does not support the "ai-sdk" runtime. Use "jcode" or switch to an API-key provider.`
    );
  }
  throw new Error(
    `Runtime "${runtime}" is not supported for provider "${provider}". Supported runtimes: ${meta.supportedRuntimes.join(", ")}.`
  );
}

export interface ResolvedProviderDefaults {
  provider: ProviderId;
  runtime: RuntimeKind;
  model: string | null;
  defaultModel: string;
}

export function resolveProviderDefaults(
  provider: ProviderId,
  runtime?: RuntimeKind,
  model?: string | null
): ResolvedProviderDefaults {
  const meta = PROVIDER_METADATA[provider];
  const resolvedRuntime = runtime ?? meta.defaultRuntime;
  validateRuntimeForProvider(provider, resolvedRuntime);
  const trimmed = model?.trim();
  return {
    provider,
    runtime: resolvedRuntime,
    model: trimmed ? trimmed : null,
    defaultModel: meta.defaultModel,
  };
}
