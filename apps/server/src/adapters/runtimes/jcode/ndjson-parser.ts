import crypto from "node:crypto";
import type {
  AgentEvent,
  AgentRoleId,
  ProviderId,
} from "@agent-office/protocol";
import { mapToolToAgentStatus } from "../../../domain/roles.ts";

const IGNORED_JCODE_NDJSON_TYPES = new Set([
  "start",
  "connection_type",
  "connection_phase",
  "tool_input",
  "tool_exec",
  "tokens",
  "message_end",
  "service_tier",
]);

function extractCachedTokens(u: Record<string, unknown>): number | undefined {
  const raw =
    u["cache_read_input_tokens"] ??
    u["cached_tokens"] ??
    u["cachedTok"] ??
    (u["prompt_tokens_details"] as Record<string, unknown> | undefined)?.[
      "cached_tokens"
    ];
  if (raw === undefined || raw === null) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : undefined;
}

function nonNegativeNum(val: unknown, fallback = 0): number {
  const n = Number(val);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

function formatToolValue(val: unknown, fallback: string): string {
  if (typeof val === "string") return val;
  if (val !== undefined && val !== null) {
    if (typeof val === "object") {
      try {
        return JSON.stringify(val);
      } catch {
        return fallback;
      }
    }
    return String(val);
  }
  return fallback;
}

export function parseJcodeNdjsonLineToEvents(
  rawLine: string,
  ctx: {
    agentId: AgentRoleId;
    runId: string;
    ticketId: string;
    provider: ProviderId;
    zone: string;
  },
  streamState?: { streamedText: boolean }
): AgentEvent[] {
  const trimmed = rawLine.trim();
  if (!trimmed) return [];
  const now = Date.now();
  const uid = () => crypto.randomUUID();

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(trimmed) as Record<string, unknown>;
  } catch {
    if (streamState) streamState.streamedText = true;
    return [
      {
        id: uid(),
        ts: now,
        t: "agent.text",
        agentId: ctx.agentId,
        runId: ctx.runId,
        ticketId: ctx.ticketId,
        delta: trimmed + "\n",
      },
    ];
  }

  const evType = String(parsed["type"] ?? parsed["event"] ?? "");
  if (IGNORED_JCODE_NDJSON_TYPES.has(evType)) {
    return [];
  }

  const events: AgentEvent[] = [];

  if (evType === "done" || evType === "result") {
    const finalText =
      typeof parsed["text"] === "string" ? parsed["text"] : "";
    if (finalText && !(streamState?.streamedText ?? false)) {
      if (streamState) streamState.streamedText = true;
      events.push({
        id: uid(),
        ts: now,
        t: "agent.text",
        agentId: ctx.agentId,
        runId: ctx.runId,
        ticketId: ctx.ticketId,
        delta: finalText,
      });
    }
    if (parsed["usage"] !== undefined) {
      const u = parsed["usage"] as Record<string, unknown>;
      const inTok = nonNegativeNum(u["input_tokens"] ?? u["inTok"], 0);
      const outTok = nonNegativeNum(u["output_tokens"] ?? u["outTok"], 0);
      const cachedTok = extractCachedTokens(u);
      const costUsd = nonNegativeNum(
        parsed["cost_usd"] ??
          u["cost_usd"] ??
          u["costUsd"] ??
          (inTok + outTok) * 0.000003,
        0
      );
      events.push({
        id: uid(),
        ts: now,
        t: "usage",
        agentId: ctx.agentId,
        runId: ctx.runId,
        ticketId: ctx.ticketId,
        provider: ctx.provider,
        inTok,
        outTok,
        ...(cachedTok !== undefined ? { cachedTok } : {}),
        costUsd,
      });
    }
    return events;
  }

  if (evType === "error") {
    const detail = String(
      parsed["message"] ?? parsed["error"] ?? "jcode stream error"
    ).slice(0, 240);
    events.push({
      id: uid(),
      ts: now,
      t: "agent.status",
      agentId: ctx.agentId,
      runId: ctx.runId,
      ticketId: ctx.ticketId,
      status: "error",
      detail,
      targetZone: ctx.zone,
    });
    return events;
  }

  if (
    evType === "text" ||
    evType === "text_delta" ||
    evType === "text_replace" ||
    evType === "assistant" ||
    evType === "content_block_delta" ||
    (!evType &&
      (typeof parsed["delta"] === "string" ||
        typeof parsed["text"] === "string"))
  ) {
    const delta = String(
      parsed["delta"] ?? parsed["text"] ?? parsed["content"] ?? ""
    );
    if (delta) {
      if (streamState) streamState.streamedText = true;
      events.push({
        id: uid(),
        ts: now,
        t: "agent.text",
        agentId: ctx.agentId,
        runId: ctx.runId,
        ticketId: ctx.ticketId,
        delta,
      });
    }
  } else if (
    evType === "tool_start" ||
    evType === "tool_use" ||
    evType === "tool.start"
  ) {
    const toolName = String(parsed["tool"] ?? parsed["name"] ?? "bash");
    const callId = String(parsed["call_id"] ?? parsed["id"] ?? uid());
    const summary = formatToolValue(
      parsed["summary"] ?? parsed["input"],
      toolName
    ).slice(0, 120);
    const status = mapToolToAgentStatus(toolName);
    events.push(
      {
        id: uid(),
        ts: now,
        t: "tool.start",
        agentId: ctx.agentId,
        runId: ctx.runId,
        ticketId: ctx.ticketId,
        callId,
        tool: toolName,
        summary,
      },
      {
        id: uid(),
        ts: now,
        t: "agent.status",
        agentId: ctx.agentId,
        runId: ctx.runId,
        ticketId: ctx.ticketId,
        status,
        detail: `${toolName}: ${summary}`,
        targetZone: ctx.zone,
      }
    );
  } else if (
    evType === "tool_done" ||
    evType === "tool_end" ||
    evType === "tool_result" ||
    evType === "tool.end"
  ) {
    const callId = String(parsed["call_id"] ?? parsed["id"] ?? uid());
    const hasError = parsed["error"] !== undefined && parsed["error"] !== null;
    const ok =
      !hasError && parsed["ok"] !== false && parsed["is_error"] !== true;
    const preview = formatToolValue(
      parsed["preview"] ?? parsed["output"] ?? parsed["error"],
      "completed"
    ).slice(0, 140);
    events.push({
      id: uid(),
      ts: now,
      t: "tool.end",
      agentId: ctx.agentId,
      runId: ctx.runId,
      ticketId: ctx.ticketId,
      callId,
      ok,
      preview,
    });
  } else if (evType === "usage" || parsed["usage"] !== undefined) {
    const u =
      (parsed["usage"] as Record<string, unknown> | undefined) ?? parsed;
    const inTok = nonNegativeNum(u["input_tokens"] ?? u["inTok"], 0);
    const outTok = nonNegativeNum(u["output_tokens"] ?? u["outTok"], 0);
    const cachedTok = extractCachedTokens(u);
    const costUsd = nonNegativeNum(
      u["cost_usd"] ?? u["costUsd"] ?? (inTok + outTok) * 0.000003,
      0
    );
    events.push({
      id: uid(),
      ts: now,
      t: "usage",
      agentId: ctx.agentId,
      runId: ctx.runId,
      ticketId: ctx.ticketId,
      provider: ctx.provider,
      inTok,
      outTok,
      ...(cachedTok !== undefined ? { cachedTok } : {}),
      costUsd,
    });
  }

  return events;
}
