import crypto from "node:crypto";
import fsp from "node:fs/promises";
import path from "node:path";
import type {
  AgentEvent,
  ModelCatalogEntry,
  ProviderConfig,
  ProviderId,
  RoleConfig,
  RuntimeKind,
} from "@agent-office/protocol";
import { evaluateCommandPolicy } from "../../../domain/command-policy.ts";
import {
  PROVIDER_METADATA,
  validateRuntimeForProvider,
} from "../../../domain/providers.ts";
import { canRoleUseTool, mapToolToAgentStatus } from "../../../domain/roles.ts";
import type {
  AgentRunRequest,
  AgentRuntimePort,
  SecretStorePort,
  WorkspacePort,
} from "../../../ports/index.ts";
import { resolveSafeWorktreePath } from "../../git/path-guard.ts";
import { ensureFreshAntigravityOAuthToken } from "../../oauth/oauth-sso.ts";
import {
  defaultProviderInvoker,
  UpstreamModelError,
  type ModelTurnResult,
  type ProviderModelInvoker,
} from "./provider-invokers.ts";
import { buildRoleSystemPrompt } from "./tool-parser.ts";
import { runFastWorktreeGrep } from "./worktree-grep.ts";

export { defaultProviderInvoker };
export type { ModelTurnResult, ProviderModelInvoker };

const MAX_READ_CHARS = 12_000;

export interface AiSdkRuntimeOptions {
  onModelError?: (provider: ProviderId, model: string) => void;
  resolveModelEntry?: (
    provider: ProviderId,
    modelSpec: string
  ) => ModelCatalogEntry | undefined;
  systemPromptBuilder?: (role: RoleConfig) => string;
  runtimeKindForValidation?: RuntimeKind;
}

type ToolCallSpec = NonNullable<ModelTurnResult["toolCalls"]>[number];

function isParallelReadOnlyCall(call: ToolCallSpec): boolean {
  return call.tool === "read" || call.tool === "grep";
}

export class AiSdkRuntimeAdapter implements AgentRuntimePort {
  readonly kind = "ai-sdk" as const;
  private readonly secrets: SecretStorePort;
  private readonly workspace: WorkspacePort;
  private readonly invoker: ProviderModelInvoker;
  private readonly maxTurns: number;
  private readonly providerConfigs?: Partial<Record<ProviderId, ProviderConfig>>;
  private readonly options?: AiSdkRuntimeOptions;

  constructor(
    secrets: SecretStorePort,
    workspace: WorkspacePort,
    invoker: ProviderModelInvoker = defaultProviderInvoker,
    maxTurns: number = 10,
    providerConfigs?: Partial<Record<ProviderId, ProviderConfig>>,
    options?: AiSdkRuntimeOptions
  ) {
    this.secrets = secrets;
    this.workspace = workspace;
    this.invoker = invoker;
    this.maxTurns = maxTurns;
    this.providerConfigs = providerConfigs;
    this.options = options;
  }

  async *run(req: AgentRunRequest): AsyncIterable<AgentEvent> {
    const uid = () => crypto.randomUUID();
    const provider = req.provider;
    const validationKind = this.options?.runtimeKindForValidation ?? this.kind;
    try {
      validateRuntimeForProvider(provider, validationKind);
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
    const apiKey =
      provider === "antigravity_oauth"
        ? await ensureFreshAntigravityOAuthToken(this.secrets)
        : this.secrets.getSecret(keyName);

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

    const requestedModel = req.model?.trim() || providerMeta.defaultModel;
    const resolvedEntry = this.options?.resolveModelEntry?.(
      provider,
      requestedModel
    );
    const model = resolvedEntry?.id ?? requestedModel;
    const baseUrl =
      provider === "claude"
        ? this.secrets.getSecret("ANTHROPIC_BASE_URL")?.trim() ||
          this.providerConfigs?.claude?.baseUrl
        : this.providerConfigs?.[provider]?.baseUrl;
    const systemPrompt = (
      this.options?.systemPromptBuilder ?? buildRoleSystemPrompt
    )(req.role);

    const messages: Array<{ role: "user" | "assistant"; content: string }> = [
      { role: "user", content: req.prompt },
    ];

    for (let turn = 0; turn < this.maxTurns; turn++) {
      if (req.signal.aborted) {
        throw new Error(`Stage run ${req.runId} aborted`);
      }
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
          baseUrl,
          capabilities: resolvedEntry?.capabilities,
          pricing: resolvedEntry?.pricing,
          maxOutputTokens: resolvedEntry?.maxOutputTokens,
          systemPrompt,
          messages,
          signal: req.signal,
        });
      } catch (err) {
        if (err instanceof UpstreamModelError && err.isModelNotFound) {
          this.options?.onModelError?.(provider, model);
        }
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
        ...(turnRes.cachedTok !== undefined
          ? { cachedTok: turnRes.cachedTok }
          : {}),
        costUsd: turnRes.costUsd,
      };

      const calls = turnRes.toolCalls ?? [];
      if (calls.length === 0) {
        break;
      }

      messages.push({ role: "assistant", content: turnRes.text });
      const observations: string[] = [];

      let idx = 0;
      while (idx < calls.length) {
        const first = calls[idx]!;

        // Execute consecutive permitted read/grep calls concurrently without reordering observations.
        if (isParallelReadOnlyCall(first)) {
          const readBatch: ToolCallSpec[] = [];
          while (idx < calls.length && isParallelReadOnlyCall(calls[idx]!)) {
            readBatch.push(calls[idx]!);
            idx++;
          }

          const batchPrepared = readBatch.map((call) => {
            const targetPath = call.args["path"];
            const permission = canRoleUseTool(
              req.role,
              call.tool,
              targetPath,
              req.worktreePath
            );
            return { call, targetPath, permission };
          });

          for (const item of batchPrepared) {
            yield {
              id: uid(),
              ts: Date.now(),
              t: "tool.start",
              agentId: req.role.id,
              runId: req.runId,
              ticketId: req.ticket.id,
              callId: item.call.id,
              tool: item.call.tool,
              summary:
                item.targetPath ?? item.call.args["query"] ?? item.call.tool,
            };
          }

          if (batchPrepared.some((item) => item.permission.allowed)) {
            yield {
              id: uid(),
              ts: Date.now(),
              t: "agent.status",
              agentId: req.role.id,
              runId: req.runId,
              ticketId: req.ticket.id,
              status: "reading",
              detail:
                batchPrepared.length > 1
                  ? `Parallel read/grep (${batchPrepared.length} calls)`
                  : `${first.tool}: ${first.args["path"] ?? first.args["query"] ?? ""}`,
              targetZone: req.role.zone,
            };
          }

          const batchResults = await Promise.all(
            batchPrepared.map(async ({ call, targetPath, permission }) => {
              if (!permission.allowed) {
                return {
                  call,
                  ok: false,
                  preview: permission.reason,
                  observation: `Tool ${call.tool} DENIED: ${permission.reason}`,
                };
              }
              if (call.tool === "read" && targetPath) {
                try {
                  const full = await resolveSafeWorktreePath(
                    req.worktreePath,
                    targetPath
                  );
                  const content = (await fsp.readFile(full, "utf8")).slice(
                    0,
                    MAX_READ_CHARS
                  );
                  return {
                    call,
                    ok: true,
                    preview: `Read ${targetPath} (${content.length} chars)`,
                    observation: `Content of ${targetPath}:\n${content}`,
                  };
                } catch (err) {
                  const msg =
                    err instanceof Error ? err.message : String(err);
                  const escaped = msg.includes("escapes worktree");
                  return {
                    call,
                    ok: false,
                    preview: escaped
                      ? `Denied ${targetPath} (${msg})`
                      : `Read ${targetPath} (not found)`,
                    observation: escaped
                      ? `Tool read DENIED: ${msg}`
                      : `Content of ${targetPath}:\n[File not found]`,
                  };
                }
              }
              const query = call.args["query"] ?? "";
              const out = await runFastWorktreeGrep(
                req.worktreePath,
                query,
                targetPath
              );
              return {
                call,
                ok: true,
                preview: `grep "${query}" (${out.split("\n").length} lines)`,
                observation: `Grep results for "${query}":\n${out}`,
              };
            })
          );

          for (const res of batchResults) {
            yield {
              id: uid(),
              ts: Date.now(),
              t: "tool.end",
              agentId: req.role.id,
              runId: req.runId,
              ticketId: req.ticket.id,
              callId: res.call.id,
              ok: res.ok,
              preview: res.preview,
            };
            observations.push(res.observation);
          }
          continue;
        }

        const call = first;
        idx++;
        const targetPath = call.args["path"];
        const effectivePermTool = call.tool === "edit" ? "write" : call.tool;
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
          let full: string;
          try {
            full = await resolveSafeWorktreePath(req.worktreePath, targetPath);
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            yield {
              id: uid(),
              ts: Date.now(),
              t: "tool.end",
              agentId: req.role.id,
              runId: req.runId,
              ticketId: req.ticket.id,
              callId: call.id,
              ok: false,
              preview: msg,
            };
            observations.push(`Edit DENIED: ${msg}`);
            continue;
          }
          const oldStr = call.args["old_string"] ?? "";
          const newStr = call.args["new_string"] ?? "";
          let current: string | null = null;
          try {
            current = await fsp.readFile(full, "utf8");
          } catch {
            current = null;
          }
          if (current === null) {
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
          } else if (!oldStr || !current.includes(oldStr)) {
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
            observations.push(
              `Edit failed: old_string not found in ${targetPath}.`
            );
          } else {
            if (this.workspace.getFileApprovalMode?.() === "ask") {
              const approved = await req.requestApproval({
                kind: "file_write",
                action: `edit: ${targetPath}`,
                risk: "medium",
                reason: `Edit ${targetPath} in granted workspace`,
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
                  preview: `Director rejected file change: ${targetPath}`,
                };
                observations.push(
                  `File change rejected by Director: ${targetPath}`
                );
                continue;
              }
            }
            await fsp.writeFile(full, current.replace(oldStr, newStr), "utf8");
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
        } else if (call.tool === "write" && targetPath) {
          let full: string;
          try {
            full = await resolveSafeWorktreePath(req.worktreePath, targetPath, {
              allowMissingLeaf: true,
            });
          } catch (err) {
            const msg = err instanceof Error ? err.message : String(err);
            yield {
              id: uid(),
              ts: Date.now(),
              t: "tool.end",
              agentId: req.role.id,
              runId: req.runId,
              ticketId: req.ticket.id,
              callId: call.id,
              ok: false,
              preview: msg,
            };
            observations.push(`Write DENIED: ${msg}`);
            continue;
          }
          const content = call.args["content"] ?? "";
          if (this.workspace.getFileApprovalMode?.() === "ask") {
            const approved = await req.requestApproval({
              kind: "file_write",
              action: `write: ${targetPath}`,
              risk: "medium",
              reason: `Write ${targetPath} (${content.length} chars) in granted workspace`,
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
                preview: `Director rejected file change: ${targetPath}`,
              };
              observations.push(
                `File change rejected by Director: ${targetPath}`
              );
              continue;
            }
          }
          await fsp.mkdir(path.dirname(full), { recursive: true });
          await fsp.writeFile(full, content, "utf8");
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
            command,
            undefined,
            req.signal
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
            preview: (
              execRes.stdout ||
              execRes.stderr ||
              `exit ${execRes.exitCode}`
            ).slice(0, 140),
          };
          observations.push(
            `Exit ${execRes.exitCode}\nstdout: ${execRes.stdout.slice(0, MAX_READ_CHARS)}\nstderr: ${execRes.stderr.slice(0, MAX_READ_CHARS)}`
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
