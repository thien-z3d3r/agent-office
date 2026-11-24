import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AgentEvent } from "@agent-office/protocol";
import { evaluateCommandPolicy } from "../../domain/command-policy.ts";
import {
  PROVIDER_METADATA,
  validateRuntimeForProvider,
} from "../../domain/providers.ts";
import { canRoleUseTool, mapToolToAgentStatus } from "../../domain/roles.ts";
import type {
  AgentRunRequest,
  AgentRuntimePort,
  SecretStorePort,
  WorkspacePort,
} from "../../ports/index.ts";
import {
  defaultProviderInvoker,
  type ModelTurnResult,
  type ProviderModelInvoker,
} from "./provider-invokers.ts";
import { buildRoleSystemPrompt } from "./tool-parser.ts";

export { defaultProviderInvoker };
export type { ModelTurnResult, ProviderModelInvoker };

const MAX_READ_CHARS = 12_000;
const MAX_GREP_MATCHES = 40;

function runFastWorktreeGrep(
  worktreePath: string,
  query: string,
  relSubdir?: string
): string {
  if (!query) return "[Empty query]";
  const baseDir = relSubdir ? path.resolve(worktreePath, relSubdir) : worktreePath;
  if (!fs.existsSync(baseDir)) return "[Path not found]";
  const matches: string[] = [];
  const stack: string[] = [baseDir];
  while (stack.length > 0 && matches.length < MAX_GREP_MATCHES) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (matches.length >= MAX_GREP_MATCHES) break;
      if (
        entry.name === ".git" ||
        entry.name === "node_modules" ||
        entry.name === "dist"
      ) {
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        try {
          const stat = fs.statSync(full);
          if (stat.size > 256_000) continue;
          const content = fs.readFileSync(full, "utf8");
          if (!content.includes(query)) continue;
          const rel = path.relative(worktreePath, full);
          const lines = content.split("\n");
          for (let i = 0; i < lines.length && matches.length < MAX_GREP_MATCHES; i++) {
            if (lines[i]!.includes(query)) {
              matches.push(`${rel}:${i + 1}: ${lines[i]!.trim().slice(0, 140)}`);
            }
          }
        } catch {
          // Skip unreadable/binary files.
        }
      }
    }
  }
  return matches.length > 0 ? matches.join("\n") : "[No matches]";
}

export class AiSdkRuntimeAdapter implements AgentRuntimePort {
  readonly kind = "ai-sdk" as const;
  private readonly secrets: SecretStorePort;
  private readonly workspace: WorkspacePort;
  private readonly invoker: ProviderModelInvoker;
  private readonly maxTurns: number;

  constructor(
    secrets: SecretStorePort,
    workspace: WorkspacePort,
    invoker: ProviderModelInvoker = defaultProviderInvoker,
    maxTurns: number = 10
  ) {
    this.secrets = secrets;
    this.workspace = workspace;
    this.invoker = invoker;
    this.maxTurns = maxTurns;
  }

  async *run(req: AgentRunRequest): AsyncIterable<AgentEvent> {
    const uid = () => crypto.randomUUID();
    const provider = req.provider;
    try {
      validateRuntimeForProvider(provider, this.kind);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : String(err);
      yield {
        id: uid(),
        ts: Date.now(),
        t: "agent.status",
        agentId: req.role.id,
        runId: req.runId,
        ticketId: req.ticket.id,
        status: "error",
        detail: errMsg,
        targetZone: req.role.zone,
      };
      throw err;
    }

    const providerMeta = PROVIDER_METADATA[provider];
    const keyName = providerMeta.envKey;
    const apiKey = this.secrets.getSecret(keyName);

    if (!apiKey || !apiKey.trim()) {
      const errMsg = `Missing ${keyName} for ${provider} (role ${req.role.id}). Configure it in Providers & OAuth Settings.`;
      yield {
        id: uid(),
        ts: Date.now(),
        t: "agent.status",
        agentId: req.role.id,
        runId: req.runId,
        ticketId: req.ticket.id,
        status: "error",
        detail: errMsg,
        targetZone: req.role.zone,
      };
      throw new Error(errMsg);
    }

    const model = req.model?.trim() || providerMeta.defaultModel;
    const systemPrompt = buildRoleSystemPrompt(req.role);

    const messages: Array<{ role: "user" | "assistant"; content: string }> = [
      { role: "user", content: req.prompt },
    ];

    for (let turn = 0; turn < this.maxTurns; turn++) {
      yield {
        id: uid(),
        ts: Date.now(),
        t: "agent.status",
        agentId: req.role.id,
        runId: req.runId,
        ticketId: req.ticket.id,
        status: "thinking",
        detail: `${req.role.title} thinking (${provider} - turn ${turn + 1})`,
        targetZone: req.role.zone,
      };

      let turnRes: ModelTurnResult;
      try {
        turnRes = await this.invoker({
          provider,
          apiKey,
          model,
          systemPrompt,
          messages,
          signal: req.signal,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        yield {
          id: uid(),
          ts: Date.now(),
          t: "agent.status",
          agentId: req.role.id,
          runId: req.runId,
          ticketId: req.ticket.id,
          status: "error",
          detail: `${provider} error: ${msg}`,
          targetZone: req.role.zone,
        };
        throw err;
      }

      if (turnRes.text) {
        yield {
          id: uid(),
          ts: Date.now(),
          t: "agent.text",
          agentId: req.role.id,
          runId: req.runId,
          ticketId: req.ticket.id,
          delta: turnRes.text + "\n",
        };
      }

      yield {
        id: uid(),
        ts: Date.now(),
        t: "usage",
        agentId: req.role.id,
        runId: req.runId,
        ticketId: req.ticket.id,
        provider,
        inTok: turnRes.inTok,
        outTok: turnRes.outTok,
        costUsd: turnRes.costUsd,
      };

      const calls = turnRes.toolCalls ?? [];
      if (calls.length === 0) {
        break;
      }

      messages.push({ role: "assistant", content: turnRes.text });
      const observations: string[] = [];

      for (const call of calls) {
        const targetPath = call.args["path"];
        const effectivePermTool =
          call.tool === "edit" ? "write" : call.tool;
        const permission = canRoleUseTool(
          req.role,
          effectivePermTool,
          targetPath,
          req.worktreePath
        );

        yield {
          id: uid(),
          ts: Date.now(),
          t: "tool.start",
          agentId: req.role.id,
          runId: req.runId,
          ticketId: req.ticket.id,
          callId: call.id,
          tool: call.tool,
          summary:
            targetPath ??
            call.args["query"] ??
            call.args["command"] ??
            call.tool,
        };

        if (!permission.allowed) {
          yield {
            id: uid(),
            ts: Date.now(),
            t: "tool.end",
            agentId: req.role.id,
            runId: req.runId,
            ticketId: req.ticket.id,
            callId: call.id,
            ok: false,
            preview: permission.reason,
          };
          observations.push(`Tool ${call.tool} DENIED: ${permission.reason}`);
          continue;
        }

        const status = mapToolToAgentStatus(call.tool);
        yield {
          id: uid(),
          ts: Date.now(),
          t: "agent.status",
          agentId: req.role.id,
          runId: req.runId,
          ticketId: req.ticket.id,
          status,
          detail: `${call.tool}: ${targetPath ?? call.args["query"] ?? call.args["command"] ?? ""}`,
          targetZone: req.role.zone,
        };

        if (call.tool === "edit" && targetPath) {
          const full = path.resolve(req.worktreePath, targetPath);
          const oldStr = call.args["old_string"] ?? "";
          const newStr = call.args["new_string"] ?? "";
          if (!fs.existsSync(full)) {
            yield {
              id: uid(),
              ts: Date.now(),
              t: "tool.end",
              agentId: req.role.id,
              runId: req.runId,
              ticketId: req.ticket.id,
              callId: call.id,
              ok: false,
              preview: `File not found: ${targetPath}`,
            };
            observations.push(`Edit failed: ${targetPath} not found.`);
          } else {
            const current = fs.readFileSync(full, "utf8");
            if (!oldStr || !current.includes(oldStr)) {
              yield {
                id: uid(),
                ts: Date.now(),
                t: "tool.end",
                agentId: req.role.id,
                runId: req.runId,
                ticketId: req.ticket.id,
                callId: call.id,
                ok: false,
                preview: `old_string not found in ${targetPath}`,
              };
              observations.push(`Edit failed: old_string not found in ${targetPath}.`);
            } else {
              fs.writeFileSync(full, current.replace(oldStr, newStr), "utf8");
              yield {
                id: uid(),
                ts: Date.now(),
                t: "tool.end",
                agentId: req.role.id,
                runId: req.runId,
                ticketId: req.ticket.id,
                callId: call.id,
                ok: true,
                preview: `Edited ${targetPath}`,
              };
              observations.push(`Edited ${targetPath} successfully.`);
            }
          }
        } else if (call.tool === "write" && targetPath) {
          const full = path.resolve(req.worktreePath, targetPath);
          fs.mkdirSync(path.dirname(full), { recursive: true });
          fs.writeFileSync(full, call.args["content"] ?? "", "utf8");
          yield {
            id: uid(),
            ts: Date.now(),
            t: "tool.end",
            agentId: req.role.id,
            runId: req.runId,
            ticketId: req.ticket.id,
            callId: call.id,
            ok: true,
            preview: `Wrote ${targetPath}`,
          };
          observations.push(`Wrote ${targetPath} successfully.`);
        } else if (call.tool === "read" && targetPath) {
          const full = path.resolve(req.worktreePath, targetPath);
          const exists = fs.existsSync(full);
          const content = exists
            ? fs.readFileSync(full, "utf8").slice(0, MAX_READ_CHARS)
            : "[File not found]";
          yield {
            id: uid(),
            ts: Date.now(),
            t: "tool.end",
            agentId: req.role.id,
            runId: req.runId,
            ticketId: req.ticket.id,
            callId: call.id,
            ok: exists,
            preview: `Read ${targetPath} (${content.length} chars)`,
          };
          observations.push(`Content of ${targetPath}:\n${content}`);
        } else if (call.tool === "grep") {
          const query = call.args["query"] ?? "";
          const out = runFastWorktreeGrep(req.worktreePath, query, targetPath);
          yield {
            id: uid(),
            ts: Date.now(),
            t: "tool.end",
            agentId: req.role.id,
            runId: req.runId,
            ticketId: req.ticket.id,
            callId: call.id,
            ok: true,
            preview: `grep "${query}" (${out.split("\n").length} lines)`,
          };
          observations.push(`Grep results for "${query}":\n${out}`);
        } else if (call.tool === "run_command" || call.tool === "bash") {
          const command = call.args["command"] ?? "";
          const policy = evaluateCommandPolicy(
            command,
            req.role.allowCommands,
            req.worktreePath
          );

          if (policy.decision === "deny") {
            yield {
              id: uid(),
              ts: Date.now(),
              t: "tool.end",
              agentId: req.role.id,
              runId: req.runId,
              ticketId: req.ticket.id,
              callId: call.id,
              ok: false,
              preview: `Policy DENY: ${policy.reason}`,
            };
            observations.push(`Command DENIED by policy: ${policy.reason}`);
            continue;
          }

          if (policy.decision === "ask") {
            const approved = await req.requestApproval({
              kind: "command",
              action: command,
              risk: policy.risk,
              reason: policy.reason,
            });
            if (!approved) {
              yield {
                id: uid(),
                ts: Date.now(),
                t: "tool.end",
                agentId: req.role.id,
                runId: req.runId,
                ticketId: req.ticket.id,
                callId: call.id,
                ok: false,
                preview: `Director rejected command: ${command}`,
              };
              observations.push(`Command rejected by Director: ${command}`);
              continue;
            }
          }

          const execRes = await this.workspace.runShellCommand(
            req.worktreePath,
            command
          );
          const ok = execRes.exitCode === 0;
          yield {
            id: uid(),
            ts: Date.now(),
            t: "tool.end",
            agentId: req.role.id,
            runId: req.runId,
            ticketId: req.ticket.id,
            callId: call.id,
            ok,
            preview: (execRes.stdout || execRes.stderr || `exit ${execRes.exitCode}`).slice(
              0,
              140
            ),
          };
          observations.push(
            `Exit ${execRes.exitCode}\nstdout: ${execRes.stdout}\nstderr: ${execRes.stderr}`
          );
        } else {
          yield {
            id: uid(),
            ts: Date.now(),
            t: "tool.end",
            agentId: req.role.id,
            runId: req.runId,
            ticketId: req.ticket.id,
            callId: call.id,
            ok: true,
            preview: `Executed ${call.tool}`,
          };
          observations.push(`Tool ${call.tool} completed.`);
        }
      }

      messages.push({
        role: "user",
        content: `Tool observations:\n${observations.join("\n---\n")}`,
      });
    }

    yield {
      id: uid(),
      ts: Date.now(),
      t: "agent.status",
      agentId: req.role.id,
      runId: req.runId,
      ticketId: req.ticket.id,
      status: "done",
      detail: `${req.role.title} completed stage ${req.ticket.stage}`,
      targetZone: req.role.zone,
    };
  }
}
