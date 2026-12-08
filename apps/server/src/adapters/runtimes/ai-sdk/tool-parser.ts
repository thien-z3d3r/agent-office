import crypto from "node:crypto";
import type { RoleConfig } from "@agent-office/protocol";

export interface ParsedToolCall {
  id: string;
  tool: string;
  args: Record<string, string>;
}

export function parseStructuredToolBlocks(text: string): ParsedToolCall[] {
  const calls: ParsedToolCall[] = [];
  const regex = /```tool\s*\n([\s\S]*?)```/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(match[1]!.trim()) as {
        tool?: string;
        args?: Record<string, string>;
      };
      if (parsed.tool) {
        calls.push({
          id: crypto.randomUUID(),
          tool: parsed.tool,
          args: parsed.args ?? {},
        });
      }
    } catch {
      // Skip malformed JSON fences in model prose without failing the turn.
    }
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
