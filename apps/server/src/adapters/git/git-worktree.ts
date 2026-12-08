import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { AgentRoleId } from "@agent-office/protocol";
import { SCRUBBED_SECRET_ENV_KEYS } from "../../domain/providers.ts";
import type { WorkspacePort, WorkspaceSummary } from "../../ports/index.ts";

const execFileAsync = promisify(execFile);

const GIT_DIFF_MAX_BUFFER_BYTES = 4 * 1024 * 1024;
const DEFAULT_DIFF_MAX_BYTES = 16_384;
const DEFAULT_DIFF_MAX_LINES = 300;
const DIFF_TRUNCATION_SUFFIX = "\n... [diff truncated]";
const MAX_SUMMARY_FILES = 60;
const MAX_SUMMARY_STATUS_LINES = 30;
const MAX_PRELOAD_FILES = 3;
const MAX_PRELOAD_FILE_BYTES = 4096;
const MAX_UNTRACKED_DIFF_FILES = 15;
const MAX_UNTRACKED_FILE_BYTES = 32_768;

export function createScrubbedEnv(
  baseEnv: NodeJS.ProcessEnv = process.env
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = { ...baseEnv };
  for (const key of SCRUBBED_SECRET_ENV_KEYS) {
    delete clean[key];
  }
  return clean;
}

export function truncateDiffOutput(
  rawDiff: string,
  maxBytes: number = DEFAULT_DIFF_MAX_BYTES,
  maxLines: number = DEFAULT_DIFF_MAX_LINES
): string {
  const trimmed = rawDiff.trim();
  if (!trimmed) return "";

  const lines = trimmed.split("\n");
  let truncated = false;
  let result = trimmed;

  if (lines.length > maxLines) {
    result = lines.slice(0, maxLines).join("\n");
    truncated = true;
  }

  if (Buffer.byteLength(result, "utf8") > maxBytes) {
    const budget = Math.max(
      0,
      maxBytes - Buffer.byteLength(DIFF_TRUNCATION_SUFFIX, "utf8")
    );
    let buf = Buffer.from(result, "utf8").subarray(0, budget);
    while (buf.length > 0 && (buf[buf.length - 1]! & 0xc0) === 0x80) {
      buf = buf.subarray(0, buf.length - 1);
    }
    if (buf.length > 0 && (buf[buf.length - 1]! & 0x80) !== 0) {
      buf = buf.subarray(0, buf.length - 1);
    }
    result = buf.toString("utf8");
    truncated = true;
  }

  return truncated ? `${result}${DIFF_TRUNCATION_SUFFIX}` : result;
}

async function formatUntrackedFileDiff(
  worktreePath: string,
  relPath: string
): Promise<string> {
  const absPath = path.join(worktreePath, relPath);
  try {
    const stat = await fsp.lstat(absPath);
    if (stat.isSymbolicLink()) {
      return `diff --git a/${relPath} b/${relPath}\nnew file mode 120000\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1 @@\n+[skipped symlink]`;
    }
    if (!stat.isFile() || stat.size > MAX_UNTRACKED_FILE_BYTES) {
      return `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1 @@\n+[skipped: ${stat.size} bytes]`;
    }
    const raw = await fsp.readFile(absPath);
    if (raw.includes(0)) {
      return `diff --git a/${relPath} b/${relPath}\nnew file mode 100644\nBinary files /dev/null and b/${relPath} differ`;
    }
    const text = raw.toString("utf8");
    const lines = text.split("\n");
    if (lines.length > 0 && lines[lines.length - 1] === "") {
      lines.pop();
    }
    const body = lines.map((line) => `+${line}`).join("\n");
    return [
      `diff --git a/${relPath} b/${relPath}`,
      "new file mode 100644",
      "--- /dev/null",
      `+++ b/${relPath}`,
      `@@ -0,0 +1,${lines.length} @@`,
      body,
    ].join("\n");
  } catch {
    return "";
  }
}

export class GitWorktreeAdapter implements WorkspacePort {
  private readonly targetRepoPath: string;
  private readonly worktreesRootPath: string;
  private readonly readyWorktrees = new Map<
    string,
    { worktreePath: string; branch: string }
  >();
  private readonly inFlightWorktrees = new Map<
    string,
    Promise<{ worktreePath: string; branch: string }>
  >();
  private verifiedTopLevel = false;

  constructor(targetRepoPath: string, worktreesRootPath: string) {
    this.targetRepoPath = path.resolve(targetRepoPath);
    this.worktreesRootPath = path.resolve(worktreesRootPath);
  }

  private async verifyStandaloneTargetRepo(): Promise<void> {
    if (this.verifiedTopLevel) return;
    let topLevel = "";
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["rev-parse", "--show-toplevel"],
        { cwd: this.targetRepoPath }
      );
      topLevel = path.resolve(stdout.trim());
    } catch {
      throw new Error(
        `Target repo "${this.targetRepoPath}" is not a valid git repository`
      );
    }
    const resolvedTarget = fs.realpathSync(this.targetRepoPath);
    const resolvedTop = fs.realpathSync(topLevel);
    if (resolvedTop !== resolvedTarget) {
      throw new Error(
        `Refusing git worktree operation: targetRepo "${resolvedTarget}" is nested inside parent git repo "${resolvedTop}"`
      );
    }
    this.verifiedTopLevel = true;
  }

  async ensureWorktree(
    ticketId: string,
    _roleId: AgentRoleId
  ): Promise<{ worktreePath: string; branch: string }> {
    const safeTicket = ticketId.replace(/[^a-zA-Z0-9_-]/g, "_");
    const cached = this.readyWorktrees.get(safeTicket);
    if (cached && fs.existsSync(cached.worktreePath)) {
      return cached;
    }

    const inFlight = this.inFlightWorktrees.get(safeTicket);
    if (inFlight) {
      return inFlight;
    }

    const creation = (async () => {
      await this.verifyStandaloneTargetRepo();
      await fsp.mkdir(this.worktreesRootPath, { recursive: true });
      const branch = `agent/${safeTicket}`;
      const worktreePath = path.join(
        this.worktreesRootPath,
        `ticket-${safeTicket}`
      );

      if (fs.existsSync(worktreePath)) {
        const result = { worktreePath, branch };
        this.readyWorktrees.set(safeTicket, result);
        return result;
      }

      try {
        await execFileAsync("git", ["rev-parse", "--verify", branch], {
          cwd: this.targetRepoPath,
        });
      } catch {
        await execFileAsync("git", ["branch", branch, "main"], {
          cwd: this.targetRepoPath,
        });
      }

      try {
        await execFileAsync(
          "git",
          ["worktree", "add", "--force", worktreePath, branch],
          { cwd: this.targetRepoPath }
        );
      } catch {
        await execFileAsync(
          "git",
          ["worktree", "add", "--force", "--detach", worktreePath, branch],
          { cwd: this.targetRepoPath }
        );
      }

      const result = { worktreePath, branch };
      this.readyWorktrees.set(safeTicket, result);
      return result;
    })();

    this.inFlightWorktrees.set(safeTicket, creation);
    try {
      return await creation;
    } finally {
      this.inFlightWorktrees.delete(safeTicket);
    }
  }

  async getWorkspaceSummary(
    worktreePath: string,
    hintText?: string
  ): Promise<WorkspaceSummary> {
    if (!fs.existsSync(worktreePath)) {
      return {
        files: [],
        statusShort: [],
        diffStat: "",
        scripts: {},
        referencedFiles: [],
      };
    }

    const [files, statusShort, diffStat] = await Promise.all([
      execFileAsync("git", ["ls-files"], { cwd: worktreePath, timeout: 2500 })
        .then(({ stdout }) =>
          stdout
            .split("\n")
            .map((line) => line.trim())
            .filter(Boolean)
            .slice(0, MAX_SUMMARY_FILES)
        )
        .catch(() => [] as string[]),
      execFileAsync("git", ["status", "--short"], {
        cwd: worktreePath,
        timeout: 2500,
      })
        .then(({ stdout }) =>
          stdout
            .split("\n")
            .map((line) => line.trimEnd())
            .filter(Boolean)
            .slice(0, MAX_SUMMARY_STATUS_LINES)
        )
        .catch(() => [] as string[]),
      execFileAsync("git", ["diff", "--stat", "main"], {
        cwd: worktreePath,
        timeout: 2500,
      })
        .then(({ stdout }) => stdout.trim())
        .catch(() => ""),
    ]);

    const scripts: Record<string, string> = {};
    const pkgPath = path.join(worktreePath, "package.json");
    try {
      const rawPkg = await fsp.readFile(pkgPath, "utf8");
      const parsed = JSON.parse(rawPkg) as {
        scripts?: Record<string, unknown>;
      };
      if (parsed.scripts && typeof parsed.scripts === "object") {
        for (const [k, v] of Object.entries(parsed.scripts)) {
          if (typeof v === "string") {
            scripts[k] = v;
          }
        }
      }
    } catch {
      // Missing or malformed package.json
    }

    const referencedFiles: Array<{ path: string; content: string }> = [];
    if (hintText && files.length > 0) {
      const candidates = files
        .filter((rel) => hintText.includes(rel))
        .slice(0, MAX_PRELOAD_FILES);
      const loaded = await Promise.all(
        candidates.map(async (rel) => {
          const full = path.join(worktreePath, rel);
          try {
            const stat = await fsp.stat(full);
            if (!stat.isFile() || stat.size > MAX_PRELOAD_FILE_BYTES) {
              return null;
            }
            return {
              path: rel,
              content: await fsp.readFile(full, "utf8"),
            };
          } catch {
            return null;
          }
        })
      );
      for (const item of loaded) {
        if (item) referencedFiles.push(item);
      }
    }

    return { files, statusShort, diffStat, scripts, referencedFiles };
  }

  async getDiff(
    worktreePath: string,
    maxBytes: number = DEFAULT_DIFF_MAX_BYTES,
    maxLines: number = DEFAULT_DIFF_MAX_LINES
  ): Promise<string> {
    if (!fs.existsSync(worktreePath)) return "";
    try {
      // Read tracked diff and untracked files without mutating .git/index via `git add -N`.
      const [trackedRes, untrackedRes] = await Promise.all([
        execFileAsync("git", ["diff", "main"], {
          cwd: worktreePath,
          maxBuffer: GIT_DIFF_MAX_BUFFER_BYTES,
        }).catch(() => ({ stdout: "" })),
        execFileAsync("git", ["ls-files", "--others", "--exclude-standard"], {
          cwd: worktreePath,
          maxBuffer: GIT_DIFF_MAX_BUFFER_BYTES,
        }).catch(() => ({ stdout: "" })),
      ]);

      const parts: string[] = [];
      if (trackedRes.stdout.trim()) {
        parts.push(trackedRes.stdout.trimEnd());
      }

      const untrackedFiles = untrackedRes.stdout
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
        .slice(0, MAX_UNTRACKED_DIFF_FILES);

      if (untrackedFiles.length > 0) {
        const untrackedDiffs = await Promise.all(
          untrackedFiles.map((rel) => formatUntrackedFileDiff(worktreePath, rel))
        );
        for (const chunk of untrackedDiffs) {
          if (chunk) parts.push(chunk);
        }
      }

      return truncateDiffOutput(parts.join("\n"), maxBytes, maxLines);
    } catch {
      return "";
    }
  }

  async mergeBranchToMain(
    branch: string,
    commitMessage: string
  ): Promise<string> {
    await this.verifyStandaloneTargetRepo();
    await execFileAsync("git", ["checkout", "main"], {
      cwd: this.targetRepoPath,
    });
    const { stdout } = await execFileAsync(
      "git",
      ["merge", "--no-ff", "-m", commitMessage, branch],
      { cwd: this.targetRepoPath }
    );
    return stdout.trim();
  }

  async runShellCommand(
    worktreePath: string,
    command: string,
    timeoutMs: number = 15000
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    return new Promise((resolve) => {
      const child = spawn("bash", ["-c", command], {
        cwd: fs.existsSync(worktreePath) ? worktreePath : this.targetRepoPath,
        env: createScrubbedEnv(process.env),
      });

      let stdout = "";
      let stderr = "";
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        stderr += "\n[Command timed out]";
      }, timeoutMs);

      child.stdout.on("data", (chunk: Buffer) => {
        if (stdout.length < 32768) stdout += chunk.toString("utf8");
      });
      child.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < 32768) stderr += chunk.toString("utf8");
      });

      let settled = false;
      const finish = (exitCode: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve({
          exitCode,
          stdout: stdout.trim(),
          stderr: stderr.trim(),
        });
      };

      child.on("error", (err) => {
        stderr += `\n${err.message}`;
        finish(1);
      });

      child.on("close", (code) => {
        finish(code ?? 1);
      });
    });
  }
}
