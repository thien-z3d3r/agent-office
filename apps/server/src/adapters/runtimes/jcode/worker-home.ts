import fs from "node:fs";
import os from "node:os";
import path from "node:path";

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
