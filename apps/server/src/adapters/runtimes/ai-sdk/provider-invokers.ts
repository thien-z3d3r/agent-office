import type {
  ModelCapabilities,
  ModelPricing,
  ProviderId,
} from "@agent-office/protocol";
import { validateUpstreamBaseUrl } from "../../http/http-utils.ts";
import { parseStructuredToolBlocks } from "./tool-parser.ts";

const DEFAULT_ANTHROPIC_BASE = "https://api.anthropic.com/v1";
const DEFAULT_GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta";
const DEFAULT_OPENAI_BASE = "https://api.openai.com/v1";
const DEFAULT_KIMI_BASE = "https://api.kimi.com/coding/v1";
const MAX_RETRY_ATTEMPTS = 2;
const MAX_RETRY_DELAY_MS = 5_000;

export class UpstreamModelError extends Error {
  readonly status: number;
  readonly isModelNotFound: boolean;

  constructor(provider: string, status: number, body: string) {
    super(`${provider} API HTTP ${status}: ${body}`);
    this.status = status;
    this.isModelNotFound =
      status === 404 ||
      /model_not_found|model .* does not exist|not found for api version/i.test(
        body
      );
  }
}

export interface ModelTurnResult {
  text: string;
  toolCalls?: Array<{
    id: string;
    tool: string;
    args: Record<string, string | undefined>;
  }>;
  inTok: number;
  outTok: number;
  cachedTok?: number;
  costUsd: number;
}

export type ProviderModelInvoker = (args: {
  provider: ProviderId;
  apiKey: string;
  model: string;
  baseUrl?: string;
  capabilities?: ModelCapabilities;
  pricing?: ModelPricing;
  maxOutputTokens?: number;
  systemPrompt: string;
  messages: Array<{ role: "user" | "assistant"; content: string }>;
  signal: AbortSignal;
}) => Promise<ModelTurnResult>;

function computeCostUsd(
  inTok: number,
  outTok: number,
  cachedTok: number,
  pricing: ModelPricing | undefined,
  fallbackInPer1M: number,
  fallbackOutPer1M: number
): number {
  const inRate = pricing?.inputPer1M ?? fallbackInPer1M;
  const outRate = pricing?.outputPer1M ?? fallbackOutPer1M;
  const cachedRate = pricing?.cachedInputPer1M ?? inRate * 0.25;
  const nonCachedIn = Math.max(0, inTok - cachedTok);
  const raw =
    (nonCachedIn * inRate + cachedTok * cachedRate + outTok * outRate) /
    1_000_000;
  return Number(raw.toFixed(6));
}

function isRetryableStatus(status: number): boolean {
  return status === 429 || status === 502 || status === 503 || status === 504;
}

function parseRetryAfterMs(headerVal: string | null): number {
  if (!headerVal) return 250;
  const seconds = Number(headerVal);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return Math.min(seconds * 1000, MAX_RETRY_DELAY_MS);
  }
  return 250;
}

async function sleepWithSignal(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return;
  if (signal.aborted) {
    throw new Error("Request aborted");
  }
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new Error("Request aborted"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

async function fetchJsonWithRetry(
  providerLabel: string,
  url: string,
  init: RequestInit,
  signal: AbortSignal
): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { ...init, signal });
    if (res.ok) {
      return res.json();
    }
    const bodyText = await res.text();
    if (isRetryableStatus(res.status) && attempt < MAX_RETRY_ATTEMPTS) {
      const waitMs = parseRetryAfterMs(res.headers.get("retry-after"));
      await sleepWithSignal(waitMs, signal);
      continue;
    }
    throw new UpstreamModelError(providerLabel, res.status, bodyText);
  }
}

function isReasoningStyleModel(
  model: string,
  capabilities?: ModelCapabilities
): boolean {
  if (capabilities?.reasoning) return true;
  return /^(o\d+|gpt-[5-9])(\b|-|\.)/i.test(model);
}

export function resolveAnthropicApiRoot(rawBaseUrl?: string): {
  root: string;
  isCustomBase: boolean;
} {
  const validated = validateUpstreamBaseUrl(
    rawBaseUrl?.trim() || DEFAULT_ANTHROPIC_BASE
  );
  const root = /\/v1$/i.test(validated) ? validated : `${validated}/v1`;
  const isCustomBase =
    new URL(root).hostname.toLowerCase() !== "api.anthropic.com";
  return { root, isCustomBase };
}

export function buildAnthropicAuthHeaders(
  apiKey: string,
  isCustomBase: boolean
): Record<string, string> {
  const headers: Record<string, string> = {
    "x-api-key": apiKey,
    "anthropic-version": "2023-06-01",
  };
  if (isCustomBase || !apiKey.startsWith("sk-ant-api")) {
    headers["authorization"] = `Bearer ${apiKey}`;
  }
  return headers;
}

async function invokeAnthropic(
  args: Parameters<ProviderModelInvoker>[0]
): Promise<ModelTurnResult> {
  const { root, isCustomBase } = resolveAnthropicApiRoot(args.baseUrl);
  const endpoint = `${root}/messages`;
  const systemBlock: Record<string, unknown> = {
    type: "text",
    text: args.systemPrompt,
  };
  if (args.capabilities?.promptCaching !== false) {
    systemBlock["cache_control"] = { type: "ephemeral" };
  }

  const data = (await fetchJsonWithRetry(
    "Claude",
    endpoint,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...buildAnthropicAuthHeaders(args.apiKey, isCustomBase),
      },
      body: JSON.stringify({
        model: args.model,
        max_tokens: args.maxOutputTokens ?? 4096,
        system: [systemBlock],
        messages: args.messages,
      }),
    },
    args.signal
  )) as {
    content?: Array<{
      type: string;
      text?: string;
      id?: string;
      name?: string;
      input?: Record<string, unknown>;
    }>;
    usage?: {
      input_tokens?: number;
      output_tokens?: number;
      cache_read_input_tokens?: number;
    };
  };

  const blocks = data.content ?? [];
  const text = blocks
    .filter((b) => b.type === "text" || typeof b.text === "string")
    .map((c) => c.text ?? "")
    .join("\n")
    .trim();
  const nativeCalls = blocks
    .filter((b) => b.type === "tool_use" && typeof b.name === "string")
    .map((b, i) => {
      const normalizedArgs: Record<string, string | undefined> = {};
      if (b.input && typeof b.input === "object") {
        for (const [k, v] of Object.entries(b.input)) {
          if (v !== undefined && v !== null) {
            normalizedArgs[k] = typeof v === "string" ? v : JSON.stringify(v);
          }
        }
      }
      return {
        id: b.id ?? `anthropic-tool-${i}`,
        tool: b.name!,
        args: normalizedArgs,
      };
    });

  const inTok = data.usage?.input_tokens ?? 200;
  const outTok = data.usage?.output_tokens ?? 100;
  const cachedTok = data.usage?.cache_read_input_tokens ?? 0;
  return {
    text,
    toolCalls:
      nativeCalls.length > 0 ? nativeCalls : parseStructuredToolBlocks(text),
    inTok,
    outTok,
    cachedTok,
    costUsd: computeCostUsd(inTok, outTok, cachedTok, args.pricing, 3, 15),
  };
}

async function invokeGemini(
  args: Parameters<ProviderModelInvoker>[0],
  authScheme: "api-key" | "bearer" = "api-key"
): Promise<ModelTurnResult> {
  const root = validateUpstreamBaseUrl(args.baseUrl ?? DEFAULT_GEMINI_BASE);
  const url = `${root}/models/${encodeURIComponent(args.model)}:generateContent`;
  const contents = args.messages.map((m) => ({
    role: m.role === "assistant" ? "model" : "user",
    parts: [{ text: m.content }],
  }));
  const payload: Record<string, unknown> = {
    systemInstruction: { parts: [{ text: args.systemPrompt }] },
    contents,
  };
  if (args.maxOutputTokens) {
    payload["generationConfig"] = { maxOutputTokens: args.maxOutputTokens };
  }

  const headers: Record<string, string> =
    authScheme === "bearer"
      ? {
          "content-type": "application/json",
          authorization: `Bearer ${args.apiKey}`,
        }
      : {
          "content-type": "application/json",
          "x-goog-api-key": args.apiKey,
        };

  const data = (await fetchJsonWithRetry(
    authScheme === "bearer" ? "Antigravity OAuth" : "Gemini",
    url,
    {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
    },
    args.signal
  )) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      cachedContentTokenCount?: number;
    };
  };

  const text =
    data.candidates?.[0]?.content?.parts?.map((p) => p.text ?? "").join("\n") ??
    "";
  const inTok = data.usageMetadata?.promptTokenCount ?? 200;
  const outTok = data.usageMetadata?.candidatesTokenCount ?? 100;
  const cachedTok = data.usageMetadata?.cachedContentTokenCount ?? 0;
  return {
    text,
    toolCalls: parseStructuredToolBlocks(text),
    inTok,
    outTok,
    cachedTok,
    costUsd: computeCostUsd(inTok, outTok, cachedTok, args.pricing, 0.3, 1.2),
  };
}

async function invokeOpenAiCompatible(
  args: Parameters<ProviderModelInvoker>[0]
): Promise<ModelTurnResult> {
  const defaultBase =
    args.provider === "kimi_code" ? DEFAULT_KIMI_BASE : DEFAULT_OPENAI_BASE;
  const baseUrl = validateUpstreamBaseUrl(args.baseUrl ?? defaultBase);
  const useResponsesApi =
    args.provider === "openai_api" &&
    args.capabilities?.apiStyle === "openai-responses";

  if (useResponsesApi) {
    const responsesPayload: Record<string, unknown> = {
      model: args.model,
      instructions: args.systemPrompt,
      input: args.messages.map((m) => ({
        role: m.role,
        content: m.content,
      })),
    };
    if (args.maxOutputTokens) {
      responsesPayload["max_output_tokens"] = args.maxOutputTokens;
    }
    const data = (await fetchJsonWithRetry(
      args.provider,
      `${baseUrl}/responses`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${args.apiKey}`,
        },
        body: JSON.stringify(responsesPayload),
      },
      args.signal
    )) as {
      output_text?: string;
      output?: Array<{ content?: Array<{ text?: string }> }>;
      usage?: {
        input_tokens?: number;
        output_tokens?: number;
        input_tokens_details?: { cached_tokens?: number };
      };
    };
    const text =
      data.output_text ??
      (data.output ?? [])
        .flatMap((item) => item.content ?? [])
        .map((c) => c.text ?? "")
        .join("\n");
    const inTok = data.usage?.input_tokens ?? 200;
    const outTok = data.usage?.output_tokens ?? 100;
    const cachedTok = data.usage?.input_tokens_details?.cached_tokens ?? 0;
    return {
      text,
      toolCalls: parseStructuredToolBlocks(text),
      inTok,
      outTok,
      cachedTok,
      costUsd: computeCostUsd(inTok, outTok, cachedTok, args.pricing, 2, 8),
    };
  }

  const reasoningMode = isReasoningStyleModel(args.model, args.capabilities);
  const chatPayload: Record<string, unknown> = {
    model: args.model,
    messages: [
      { role: "system", content: args.systemPrompt },
      ...args.messages,
    ],
  };
  if (reasoningMode) {
    chatPayload["max_completion_tokens"] = args.maxOutputTokens ?? 4096;
  } else if (args.maxOutputTokens) {
    chatPayload["max_tokens"] = args.maxOutputTokens;
  }

  const data = (await fetchJsonWithRetry(
    args.provider,
    `${baseUrl}/chat/completions`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${args.apiKey}`,
      },
      body: JSON.stringify(chatPayload),
    },
    args.signal
  )) as {
    choices?: Array<{ message?: { content?: string } }>;
    usage?: {
      prompt_tokens?: number;
      completion_tokens?: number;
      prompt_tokens_details?: { cached_tokens?: number };
    };
  };
  const text = data.choices?.[0]?.message?.content ?? "";
  const inTok = data.usage?.prompt_tokens ?? 200;
  const outTok = data.usage?.completion_tokens ?? 100;
  const cachedTok = data.usage?.prompt_tokens_details?.cached_tokens ?? 0;
  return {
    text,
    toolCalls: parseStructuredToolBlocks(text),
    inTok,
    outTok,
    cachedTok,
    costUsd: computeCostUsd(inTok, outTok, cachedTok, args.pricing, 2, 8),
  };
}

export const defaultProviderInvoker: ProviderModelInvoker = async (args) => {
  if (args.provider === "claude") {
    return invokeAnthropic(args);
  }
  if (args.provider === "gemini") {
    return invokeGemini(args);
  }
  if (args.provider === "antigravity_oauth") {
    const configuredBase =
      args.baseUrl ?? process.env["ANTIGRAVITY_BASE_URL"]?.trim();
    if (
      configuredBase &&
      !configuredBase.includes("generativelanguage.googleapis.com")
    ) {
      return invokeOpenAiCompatible({ ...args, baseUrl: configuredBase });
    }
    return invokeGemini(
      { ...args, baseUrl: configuredBase || undefined },
      "bearer"
    );
  }
  if (args.provider === "openai_api" || args.provider === "kimi_code") {
    return invokeOpenAiCompatible(args);
  }
  throw new Error(
    `Provider "${args.provider}" is not supported by ai-sdk direct HTTP invoker. Use "jcode" runtime instead.`
  );
};
