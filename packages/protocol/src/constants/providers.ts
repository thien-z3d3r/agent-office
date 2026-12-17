import type { ProviderId } from "../schemas/common.ts";

export const ALL_PROVIDER_IDS: readonly ProviderId[] = [
  "antigravity",
  "antigravity_oauth",
  "claude",
  "openai_oauth",
  "openai_api",
  "kimi_code",
  "gemini",
];

export const PROVIDER_DEFAULT_MODELS: Record<ProviderId, string> = {
  antigravity: "gemini-4-neon",
  antigravity_oauth: "gemini-4-neon",
  claude: "claude-sonnet-5-5",
  openai_oauth: "gpt-6.2-sol",
  openai_api: "gpt-6.2-sol",
  kimi_code: "kimi-k3.1-pro",
  gemini: "gemini-4-neon",
};
