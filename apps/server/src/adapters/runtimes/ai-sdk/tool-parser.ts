import crypto from "node:crypto";
import type { RoleConfig } from "@agent-office/protocol";

export interface ParsedToolCall {
  id: string;
  tool: string;
  args: Record<string, string>;
}

function normalizeToolArgs(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {};
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (v === undefined || v === null) continue;
    out[k] = typeof v === "string" ? v : JSON.stringify(v);
  }
  return out;
}

function extractBalancedJsonObject(
  source: string,
  startIdx: number
): { jsonText: string; endIdx: number } | null {
  let i = startIdx;
  while (i < source.length && /\s/.test(source[i]!)) {
    i++;
  }
  if (source[i] !== "{") {
    return null;
  }

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let pos = i; pos < source.length; pos++) {
    const ch = source[pos]!;
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth++;
    } else if (ch === "}") {
      depth--;
      if (depth === 0) {
        return {
          jsonText: source.slice(i, pos + 1),
          endIdx: pos + 1,
        };
      }
    }
  }

  return null;
}

export function parseStructuredToolBlocks(text: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];
  const openerRegex = /```tool\s*\r?\n/g;
  let match: RegExpExecArray | null;

  while ((match = openerRegex.exec(text)) !== null) {
    const bodyStart = match.index + match[0].length;
    const extracted = extractBalancedJsonObject(text, bodyStart);
    if (!extracted) {
      continue;
    }
    try {
      const parsed = JSON.parse(extracted.jsonText) as {
        tool?: unknown;
        args?: unknown;
      };
      if (typeof parsed.tool === "string" && parsed.tool.trim()) {
        calls.push({
          id: crypto.randomUUID(),
          tool: parsed.tool.trim(),
          args: normalizeToolArgs(parsed.args),
        });
      }
    } catch {
      // Skip malformed JSON blocks in model prose without failing the turn.
    }
    const closingIdx = text.indexOf("```", extracted.endIdx);
    openerRegex.lastIndex =
      closingIdx !== -1 ? closingIdx + 3 : extracted.endIdx;
  }

  return calls;
}

export function buildRoleSystemPrompt(role: RoleConfig): string {
  return [
    `You are the ${role.title} (${role.id}) in Agent Office.`,
    `Allowed tools: ${role.tools.join(", ")}.`,
    "To invoke one or more tools in a turn, emit fenced blocks (independent read/grep calls run in parallel):",
    "```tool",
    `{"tool":"edit","args":{"path":"relative/path.ts","old_string":"exact text","new_string":"replacement"}}`,
    "```",
    `Other tools: {"tool":"read","args":{"path":"..."}}, {"tool":"write","args":{"path":"...","content":"..."}}, {"tool":"grep","args":{"query":"...","path":"optional/subdir"}}, {"tool":"bash","args":{"command":"..."}}.`,
    "Prefer edit over rewriting whole files, batch independent reads in one turn, and give a concise summary when done.",
  ].join("\n");
}
