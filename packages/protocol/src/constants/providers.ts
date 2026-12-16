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
  antigravity: "gemini-2.5-pro",
  antigravity_oauth: "gemini-2.5-pro",
  claude: "claude-sonnet-4-5-20250929",
  openai_oauth: "gpt-5.4",
  openai_api: "gpt-4.1",
  kimi_code: "kimi-for-coding",
  gemini: "gemini-2.5-flash",
};
