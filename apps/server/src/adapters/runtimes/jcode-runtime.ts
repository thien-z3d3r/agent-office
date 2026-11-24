import { execFile, spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type {
  AgentEvent,
  AgentRoleId,
  ProviderId,
} from "@agent-office/protocol";
import {
  PROVIDER_METADATA,
  SCRUBBED_SECRET_ENV_KEYS,
  validateRuntimeForProvider,
} from "../../domain/providers.ts";
import {
  getJcodeToolsFlagForRole,
  mapToolToAgentStatus,
} from "../../domain/roles.ts";
import type {
  AgentRunRequest,
  AgentRuntimePort,
  SecretStorePort,
} from "../../ports/index.ts";

const execFileAsync = promisify(execFile);

const AUTH_CACHE_TTL_MS = 15_000;
const AUTH_ERROR_TTL_MS = 2_000;
const MAX_STDERR_TAIL_CHARS = 4096;
const POST_DONE_EXIT_GRACE_MS = 120;
const WORKER_HOME_SYNC_TTL_MS = 30_000;

const WORKER_SYSTEM_PROMPT = [
  "You are a fast, concise software engineering worker inside a git worktree.",
  "Complete the assigned stage directly using the fewest tool turns needed.",
  "Use batch for parallel read/search calls, prefer edit/apply_patch over rewriting whole files, never run exploratory tool calls when the prompt already provides the needed files/diff or states no scripts exist, and keep final summaries brief.",
].join("\n");

const WORKER_CONFIG_TOML = [
  "[features]",
  "check_updates = false",
  "memory = false",
  "swarm = false",
  "mermaid = false",
  "auto_poke = false",
  "message_timestamps = false",
  "",
  "[tools]",
  'mcp_tools = "deferred"',
  "",
  "[provider]",
  'openai_reasoning_effort = "low"',
  'openai_service_tier = "priority"',
  "anthropic_cache_ttl_1h = true",
  "",
  "[power]",
  "prevent_sleep_while_streaming = false",
  "block_lid_close = false",
  "",
].join("\n");

const WORKER_AUTH_SYMLINK_PATTERNS: readonly RegExp[] = [
  /oauth/i,
  /^auth/i,
  /^credentials/i,
  /\.env$/i,
  /^(cache|catalog|last_seen_changelog|telemetry_id|telemetry_install_sent|telemetry_version_sent)$/,
];

let cachedWorkerHome: { dir: string; syncedAt: number } | null = null;

function shouldLinkAuthEntry(name: string): boolean {
  return WORKER_AUTH_SYMLINK_PATTERNS.some((re) => re.test(name));
}

export function ensureSlimWorkerJcodeHome(
  sourceHomeDir: string = process.env["JCODE_HOME"]?.trim() ||
    path.join(os.homedir(), ".jcode"),
  targetHomeDir: string = process.env["OFFICE_JCODE_WORKER_HOME"]?.trim() ||
    path.join(
      os.tmpdir(),
      `agent-office-jcode-home-${typeof process.getuid === "function" ? process.getuid() : "user"}`
    )
): string | null {
  try {
    const resolvedTarget = path.resolve(targetHomeDir);
    const resolvedSource = path.resolve(sourceHomeDir);
    const now = Date.now();
    if (
      cachedWorkerHome &&
      cachedWorkerHome.dir === resolvedTarget &&
      now - cachedWorkerHome.syncedAt < WORKER_HOME_SYNC_TTL_MS &&
      fs.existsSync(resolvedTarget)
    ) {
      return resolvedTarget;
    }

    fs.mkdirSync(resolvedTarget, { recursive: true, mode: 0o700 });
    fs.writeFileSync(
      path.join(resolvedTarget, "config.toml"),
      WORKER_CONFIG_TOML,
      "utf8"
    );
    fs.writeFileSync(
      path.join(resolvedTarget, "mcp.json"),
      '{"mcpServers":{}}\n',
      "utf8"
    );
    fs.writeFileSync(
      path.join(resolvedTarget, "system-prompt.md"),
      WORKER_SYSTEM_PROMPT + "\n",
      "utf8"
    );

    if (resolvedSource !== resolvedTarget && fs.existsSync(resolvedSource)) {
      for (const entry of fs.readdirSync(resolvedSource)) {
        if (!shouldLinkAuthEntry(entry)) continue;
        const src = path.join(resolvedSource, entry);
        const dst = path.join(resolvedTarget, entry);
        try {
          if (!fs.existsSync(dst)) {
            fs.symlinkSync(src, dst);
          }
        } catch {
          // Ignore symlink races or unsupported filesystem entries.
        }
      }
    }

    cachedWorkerHome = { dir: resolvedTarget, syncedAt: now };
    return resolvedTarget;
  } catch {
    return null;
  }
}

export interface JcodeAuthEntry {
  provider: string;
  status: string;
  authKind: string;
  detail: string;
}

const authCache = new Map<
  string,
  { expiresAt: number; value: Record<string, JcodeAuthEntry> }
>();
const inFlightAuthProbes = new Map<
  string,
  Promise<Record<string, JcodeAuthEntry>>
>();

export function clearJcodeAuthStatusCache(): void {
  authCache.clear();
  inFlightAuthProbes.clear();
}

export async function probeJcodeAuthStatus(
  jcodeBinary: string = "/home/skadi/.local/bin/jcode",
  options?: { forceRefresh?: boolean }
): Promise<Record<string, JcodeAuthEntry>> {
  const now = Date.now();
  if (!options?.forceRefresh) {
    const cached = authCache.get(jcodeBinary);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
  }

  const existing = inFlightAuthProbes.get(jcodeBinary);
  if (existing) {
    return existing;
  }

  const probePromise = (async (): Promise<Record<string, JcodeAuthEntry>> => {
    try {
      const { stdout } = await execFileAsync(
        jcodeBinary,
        ["--quiet", "--no-update", "--no-selfdev", "auth", "status"],
        {
          timeout: 5000,
          env: {
            ...process.env,
            JCODE_RUN_MCP_WAIT_MS: "0",
          },
        }
      );
      const out: Record<string, JcodeAuthEntry> = {};
      for (const rawLine of stdout.split("\n")) {
        const cols = rawLine.split("\t");
        if (cols.length >= 5) {
          const provider = (cols[0] ?? "").trim();
          if (!provider) continue;
          out[provider] = {
            provider,
            status: (cols[1] ?? "").trim(),
            authKind: (cols[2] ?? "").trim(),
            detail: (cols[4] ?? "").trim(),
          };
        }
      }
      const ttl = Object.keys(out).length > 0 ? AUTH_CACHE_TTL_MS : AUTH_ERROR_TTL_MS;
      authCache.set(jcodeBinary, { expiresAt: Date.now() + ttl, value: out });
      return out;
    } catch {
      const empty: Record<string, JcodeAuthEntry> = {};
      authCache.set(jcodeBinary, {
        expiresAt: Date.now() + AUTH_ERROR_TTL_MS,
        value: empty,
      });
      return empty;
    } finally {
      inFlightAuthProbes.delete(jcodeBinary);
    }
  })();

  inFlightAuthProbes.set(jcodeBinary, probePromise);
  return probePromise;
}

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
      const inTok = Number(u["input_tokens"] ?? u["inTok"] ?? 0);
      const outTok = Number(u["output_tokens"] ?? u["outTok"] ?? 0);
      const costUsd = Number(
        parsed["cost_usd"] ??
          u["cost_usd"] ??
          u["costUsd"] ??
          (inTok + outTok) * 0.000003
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
    (!evType && (typeof parsed["delta"] === "string" || typeof parsed["text"] === "string"))
  ) {
    const delta = String(parsed["delta"] ?? parsed["text"] ?? parsed["content"] ?? "");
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
  } else if (evType === "tool_start" || evType === "tool_use" || evType === "tool.start") {
    const toolName = String(parsed["tool"] ?? parsed["name"] ?? "bash");
    const callId = String(parsed["call_id"] ?? parsed["id"] ?? uid());
    const summary = String(parsed["summary"] ?? parsed["input"] ?? toolName).slice(0, 120);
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
    const ok = !hasError && parsed["ok"] !== false && parsed["is_error"] !== true;
    const preview = String(
      parsed["preview"] ?? parsed["output"] ?? parsed["error"] ?? "completed"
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
    const u = (parsed["usage"] as Record<string, unknown> | undefined) ?? parsed;
    const inTok = Number(u["input_tokens"] ?? u["inTok"] ?? 0);
    const outTok = Number(u["output_tokens"] ?? u["outTok"] ?? 0);
    const costUsd = Number(u["cost_usd"] ?? u["costUsd"] ?? (inTok + outTok) * 0.000003);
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
      costUsd,
    });
  }

  return events;
}

export type JcodeLineStreamFactory = (args: {
  binary: string;
  cliArgs: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
}) => AsyncIterable<string>;

export const defaultLineStreamFactory: JcodeLineStreamFactory = async function* ({
  binary,
  cliArgs,
  cwd,
  env,
  signal,
}) {
  const child = spawn(binary, cliArgs, {
    cwd,
    env,
    signal,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let buffer = "";
  let stderrTail = "";

  const queue: string[] = [];
  let head = 0;
  let done = false;
  let sawDoneEvent = false;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  let exitTimer: ReturnType<typeof setTimeout> | null = null;
  let error: Error | null = null;
  let notify: (() => void) | null = null;

  const clearTimers = () => {
    if (graceTimer) {
      clearTimeout(graceTimer);
      graceTimer = null;
    }
    if (exitTimer) {
      clearTimeout(exitTimer);
      exitTimer = null;
    }
  };

  const wake = () => {
    if (notify) {
      const fn = notify;
      notify = null;
      fn();
    }
  };

  const finishStream = (code: number | null) => {
    if (done) return;
    clearTimers();
    if (buffer.trim()) {
      queue.push(buffer);
      checkForDoneEvent(buffer);
      buffer = "";
    }
    if (!sawDoneEvent && code !== 0 && code !== null && !error) {
      const detail = stderrTail.trim();
      error = new Error(
        detail ? `jcode exited with code ${code}: ${detail}` : `jcode exited with code ${code}`
      );
    }
    done = true;
    child.stdout.destroy();
    child.stderr.destroy();
    wake();
  };

  const checkForDoneEvent = (line: string) => {
    if (sawDoneEvent || !line.includes('"done"')) return;
    try {
      const parsed = JSON.parse(line) as { type?: unknown };
      if (parsed.type === "done") {
        sawDoneEvent = true;
        graceTimer = setTimeout(() => {
          graceTimer = null;
          if (child.exitCode === null && !child.killed) {
            child.kill("SIGTERM");
          }
          finishStream(0);
        }, POST_DONE_EXIT_GRACE_MS);
        graceTimer.unref?.();
      }
    } catch {
      // Ignore non-JSON lines.
    }
  };

  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const l of lines) {
      if (l.trim()) {
        queue.push(l);
        checkForDoneEvent(l);
      }
    }
    wake();
  });

  // Drain stderr continuously so verbose child output never fills the 64 KiB OS pipe buffer.
  child.stderr.on("data", (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(
      -MAX_STDERR_TAIL_CHARS
    );
  });

  child.on("error", (err) => {
    clearTimers();
    error = err;
    done = true;
    wake();
  });

  // Guard against grandchildren holding inherited stdio pipes open after jcode exits.
  child.on("exit", (code) => {
    if (done || exitTimer) return;
    exitTimer = setTimeout(() => {
      exitTimer = null;
      finishStream(code);
    }, POST_DONE_EXIT_GRACE_MS);
    exitTimer.unref?.();
  });

  child.on("close", (code) => {
    finishStream(code);
  });

  while (!done || head < queue.length) {
    if (head < queue.length) {
      const line = queue[head++]!;
      if (head >= 256 && head * 2 >= queue.length) {
        queue.splice(0, head);
        head = 0;
      }
      yield line;
    } else if (!done) {
      await new Promise<void>((r) => {
        notify = r;
      });
    }
  }

  if (error) throw error;
};

export class JcodeRuntimeAdapter implements AgentRuntimePort {
  readonly kind = "jcode" as const;
  private readonly binary: string;
  private readonly secrets: SecretStorePort;
  private readonly streamFactory: JcodeLineStreamFactory;

  constructor(
    secrets: SecretStorePort,
    binary: string = "/home/skadi/.local/bin/jcode",
    streamFactory: JcodeLineStreamFactory = defaultLineStreamFactory
  ) {
    this.secrets = secrets;
    this.binary = binary;
    this.streamFactory = streamFactory;
  }

  async *run(req: AgentRunRequest): AsyncIterable<AgentEvent> {
    const uid = () => crypto.randomUUID();
    const provider = req.provider;
    try {
      validateRuntimeForProvider(provider, this.kind);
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
        detail: msg,
        targetZone: req.role.zone,
      };
      throw err;
    }

    const providerMeta = PROVIDER_METADATA[provider];
    const jcodeProvider = providerMeta.jcodeProvider;
    const toolsFlag = getJcodeToolsFlagForRole(req.role.id, req.role);
    const cliArgs = [
      "run",
      "--ndjson",
      "--quiet",
      "--no-update",
      "--no-selfdev",
      "--mcp-tools",
      "deferred",
      "-p",
      jcodeProvider,
      "-C",
      req.worktreePath,
      "--tools",
      toolsFlag,
    ];
    const model = req.model?.trim();
    if (model) {
      cliArgs.push("-m", model);
    }
    cliArgs.push(req.prompt);

    // Strip all provider secrets before injecting only the active API-key provider's key.
    const env: NodeJS.ProcessEnv = { ...process.env };
    for (const keyName of SCRUBBED_SECRET_ENV_KEYS) {
      delete env[keyName];
    }
    if (providerMeta.authMode === "api-key") {
      const secret = this.secrets.getSecret(providerMeta.envKey);
      if (secret && secret.trim()) {
        env[providerMeta.envKey] = secret;
      }
    }
    env["JCODE_RUN_MCP_WAIT_MS"] = "0";
    env["JCODE_NO_TELEMETRY"] = "1";
    env["DO_NOT_TRACK"] = "1";
    if (process.env["OFFICE_DISABLE_SLIM_JCODE_HOME"] !== "1") {
      const workerHome = ensureSlimWorkerJcodeHome();
      if (workerHome) {
        env["JCODE_HOME"] = workerHome;
      }
    }
    yield {
      id: uid(),
      ts: Date.now(),
      t: "agent.status",
      agentId: req.role.id,
      runId: req.runId,
      ticketId: req.ticket.id,
      status: "thinking",
      detail: `Running jcode (-p ${jcodeProvider} --tools ${toolsFlag})`,
      targetZone: req.role.zone,
    };

    try {
      const streamState = { streamedText: false };
      for await (const line of this.streamFactory({
        binary: this.binary,
        cliArgs,
        cwd: req.worktreePath,
        env,
        signal: req.signal,
      })) {
        const mapped = parseJcodeNdjsonLineToEvents(
          line,
          {
            agentId: req.role.id,
            runId: req.runId,
            ticketId: req.ticket.id,
            provider,
            zone: req.role.zone,
          },
          streamState
        );
        for (const ev of mapped) {
          yield ev;
        }
      }

      yield {
        id: uid(),
        ts: Date.now(),
        t: "agent.status",
        agentId: req.role.id,
        runId: req.runId,
        ticketId: req.ticket.id,
        status: "done",
        detail: `jcode (${jcodeProvider}) completed stage ${req.ticket.stage}`,
        targetZone: req.role.zone,
      };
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
        detail: `jcode (${jcodeProvider}) error: ${msg}`,
        targetZone: req.role.zone,
      };
      throw err;
    }
  }
}
