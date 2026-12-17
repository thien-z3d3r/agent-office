import { execFile, execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { StringDecoder } from "node:string_decoder";
import { promisify } from "node:util";
import type { AgentRoleId } from "@agent-office/protocol";
import { SCRUBBED_SECRET_ENV_KEYS } from "../../domain/providers.ts";
import type { WorkspacePort, WorkspaceSummary } from "../../ports/index.ts";
import { resolveSafeWorktreePath } from "./path-guard.ts";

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
    try {
      await resolveSafeWorktreePath(worktreePath, relPath);
    } catch {
      return `diff --git a/${relPath} b/${relPath}\nnew file mode 120000\n--- /dev/null\n+++ b/${relPath}\n@@ -0,0 +1 @@\n+[skipped escaped symlink]`;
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

function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === "win32") {
    try {
      const killer = spawn("taskkill", ["/PID", String(pid), "/T", "/F"], {
        stdio: "ignore",
        windowsHide: true,
      });
      killer.unref();
    } catch {
      // Ignore taskkill errors if process already exited.
    }
    return;
  }
  try {
    process.kill(-pid, "SIGKILL");
  } catch {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Process already terminated.
    }
  }
}

function resolveShellInvocation(command: string): { file: string; args: string[] } {
  if (process.platform !== "win32") {
    return { file: "bash", args: ["-c", command] };
  }
  const gitBashCandidates = [
    "C:\\Program Files\\Git\\bin\\bash.exe",
    "C:\\Program Files\\Git\\usr\\bin\\bash.exe",
  ];
  for (const candidate of gitBashCandidates) {
    if (fs.existsSync(candidate)) {
      return { file: candidate, args: ["-c", command] };
    }
  }
  return { file: process.env["ComSpec"] || "cmd.exe", args: ["/d", "/s", "/c", command] };
}

export class GitWorktreeAdapter implements WorkspacePort {
  private targetRepoPath: string;
  private readonly worktreesRootPath: string;
  private readonly allowedRoots = new Set<string>();
  private fileApprovalMode: "ask" | "auto" = "auto";
  private directLocalMode = false;
  private isGitRepoFlag = true;
  private readonly readyWorktrees = new Map<
    string,
    { worktreePath: string; branch: string }
  >();
  private readonly inFlightWorktrees = new Map<
    string,
    Promise<{ worktreePath: string; branch: string }>
  >();
  private mergeQueue: Promise<unknown> = Promise.resolve();
  private verifiedTopLevel = false;
  private cachedDefaultBranch: string | null = null;

  constructor(targetRepoPath: string, worktreesRootPath: string) {
    this.targetRepoPath = path.resolve(targetRepoPath);
    this.worktreesRootPath = path.resolve(worktreesRootPath);
    this.allowedRoots.add(this.targetRepoPath);
  }

  getWorkspaceRoot(): string {
    return this.targetRepoPath;
  }

  getAllowedRoots(): string[] {
    return Array.from(this.allowedRoots);
  }

  isGitWorkspace(): boolean {
    return this.isGitRepoFlag;
  }

  getFileApprovalMode(): "ask" | "auto" {
    return this.fileApprovalMode;
  }

  setFileApprovalMode(mode: "ask" | "auto"): void {
    this.fileApprovalMode = mode;
  }

  setWorkspaceRoot(dirPath: string): {
    root: string;
    isGitRepo: boolean;
    allowedRoots: string[];
  } {
    const trimmed = dirPath.trim();
    if (!trimmed) {
      throw new Error("Workspace directory path cannot be empty");
    }
    const candidate = path.resolve(trimmed);
    let resolved: string;
    try {
      resolved = fs.realpathSync(candidate);
      if (!fs.statSync(resolved).isDirectory()) {
        throw new Error(`"${resolved}" is not a directory`);
      }
    } catch (err) {
      throw new Error(
        err instanceof Error
          ? err.message
          : `Directory not accessible: ${candidate}`
      );
    }

    let isGitRepo = false;
    try {
      const stdout = execFileSync("git", ["rev-parse", "--show-toplevel"], {
        cwd: resolved,
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      const top = fs.realpathSync(path.resolve(stdout.trim()));
      isGitRepo = top === resolved;
    } catch {
      isGitRepo = false;
    }

    this.targetRepoPath = resolved;
    this.allowedRoots.add(resolved);
    this.isGitRepoFlag = isGitRepo;
    this.directLocalMode = !isGitRepo;
    this.readyWorktrees.clear();
    this.inFlightWorktrees.clear();
    this.verifiedTopLevel = isGitRepo;
    this.cachedDefaultBranch = null;
    this.fileApprovalMode = "ask";

    return {
      root: resolved,
      isGitRepo,
      allowedRoots: this.getAllowedRoots(),
    };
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

  private async resolveDefaultBranch(cwd: string = this.targetRepoPath): Promise<string> {
    if (this.cachedDefaultBranch) return this.cachedDefaultBranch;
    for (const candidate of ["main", "master"]) {
      try {
        await execFileAsync("git", ["rev-parse", "--verify", candidate], { cwd });
        this.cachedDefaultBranch = candidate;
        return candidate;
      } catch {
        // Try next candidate branch.
      }
    }
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["symbolic-ref", "--short", "HEAD"],
        { cwd }
      );
      const branch = stdout.trim();
      if (branch) {
        this.cachedDefaultBranch = branch;
        return branch;
      }
    } catch {
      // Fall back to HEAD when unborn or detached.
    }
    this.cachedDefaultBranch = "HEAD";
    return "HEAD";
  }

  private async isValidWorktreeDir(worktreePath: string): Promise<boolean> {
    if (!fs.existsSync(worktreePath)) return false;
    try {
      const { stdout } = await execFileAsync(
        "git",
        ["rev-parse", "--is-inside-work-tree"],
        { cwd: worktreePath }
      );
      return stdout.trim() === "true";
    } catch {
      return false;
    }
  }

  async ensureWorktree(
    ticketId: string,
    _roleId: AgentRoleId
  ): Promise<{ worktreePath: string; branch: string }> {
    if (this.directLocalMode) {
      return { worktreePath: this.targetRepoPath, branch: "local-workspace" };
    }
    const safeTicket = ticketId.replace(/[^a-zA-Z0-9_-]/g, "_");
    const cached = this.readyWorktrees.get(safeTicket);
    if (cached && (await this.isValidWorktreeDir(cached.worktreePath))) {
      return cached;
    }
    this.readyWorktrees.delete(safeTicket);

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

      if (await this.isValidWorktreeDir(worktreePath)) {
        const result = { worktreePath, branch };
        this.readyWorktrees.set(safeTicket, result);
        return result;
      }

      if (fs.existsSync(worktreePath)) {
        await fsp.rm(worktreePath, { recursive: true, force: true });
        await execFileAsync("git", ["worktree", "prune"], {
          cwd: this.targetRepoPath,
        }).catch(() => undefined);
      }

      const baseBranch = await this.resolveDefaultBranch();
      try {
        await execFileAsync("git", ["rev-parse", "--verify", branch], {
          cwd: this.targetRepoPath,
        });
      } catch {
        await execFileAsync("git", ["branch", branch, baseBranch], {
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
        // Prune stale worktree locks from crashed runs and retry attached branch checkout.
        await execFileAsync("git", ["worktree", "prune"], {
          cwd: this.targetRepoPath,
        }).catch(() => undefined);
        await execFileAsync(
          "git",
          ["worktree", "add", "--force", worktreePath, branch],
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

  async removeWorktree(ticketId: string): Promise<void> {
    const safeTicket = ticketId.replace(/[^a-zA-Z0-9_-]/g, "_");
    const worktreePath = path.join(
      this.worktreesRootPath,
      `ticket-${safeTicket}`
    );
    this.readyWorktrees.delete(safeTicket);
    if (!fs.existsSync(worktreePath)) return;
    try {
      await execFileAsync(
        "git",
        ["worktree", "remove", "--force", worktreePath],
        { cwd: this.targetRepoPath }
      );
    } catch {
      await fsp.rm(worktreePath, { recursive: true, force: true }).catch(() => undefined);
      await execFileAsync("git", ["worktree", "prune"], {
        cwd: this.targetRepoPath,
      }).catch(() => undefined);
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

    const baseBranch = await this.resolveDefaultBranch(worktreePath).catch(
      () => "HEAD"
    );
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
      execFileAsync("git", ["diff", "--stat", baseBranch], {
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
      // Missing or malformed package.json.
    }

    const referencedFiles: Array<{ path: string; content: string }> = [];
    if (hintText && files.length > 0) {
      const candidates = files
        .filter((rel) => hintText.includes(rel))
        .slice(0, MAX_PRELOAD_FILES);
      const loaded = await Promise.all(
        candidates.map(async (rel) => {
          try {
            const safeFull = await resolveSafeWorktreePath(worktreePath, rel);
            const stat = await fsp.lstat(safeFull);
            if (
              stat.isSymbolicLink() ||
              !stat.isFile() ||
              stat.size > MAX_PRELOAD_FILE_BYTES
            ) {
              return null;
            }
            return {
              path: rel,
              content: await fsp.readFile(safeFull, "utf8"),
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
      const baseBranch = await this.resolveDefaultBranch(worktreePath).catch(
        () => "HEAD"
      );
      // Read tracked diff and untracked files without mutating .git/index via `git add -N`.
      const [trackedRes, untrackedRes] = await Promise.all([
        execFileAsync("git", ["diff", baseBranch], {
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

  mergeBranchToMain(
    branch: string,
    commitMessage: string
  ): Promise<string> {
    const task = this.mergeQueue.then(() =>
      this.mergeBranchSerialized(branch, commitMessage)
    );
    this.mergeQueue = task.catch(() => undefined);
    return task;
  }

  private async mergeBranchSerialized(
    branch: string,
    commitMessage: string
  ): Promise<string> {
    if (this.directLocalMode) {
      return "Local workspace edits applied directly (non-git folder)";
    }
    await this.verifyStandaloneTargetRepo();
    const baseBranch = await this.resolveDefaultBranch();
    await execFileAsync("git", ["checkout", baseBranch], {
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
    timeoutMs: number = 15000,
    signal?: AbortSignal
  ): Promise<{ exitCode: number; stdout: string; stderr: string }> {
    if (!worktreePath || !fs.existsSync(worktreePath)) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: `Refusing shell execution: worktree "${worktreePath}" does not exist`,
      };
    }
    if (signal?.aborted) {
      return {
        exitCode: 1,
        stdout: "",
        stderr: "[Command aborted]",
      };
    }

    return new Promise((resolve) => {
      const shell = resolveShellInvocation(command);
      const child = spawn(shell.file, shell.args, {
        cwd: worktreePath,
        env: createScrubbedEnv(process.env),
        detached: process.platform !== "win32",
      });

      const outDec = new StringDecoder("utf8");
      const errDec = new StringDecoder("utf8");
      let stdout = "";
      let stderr = "";
      let settled = false;

      const finish = (exitCode: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
        stdout += outDec.end();
        stderr += errDec.end();
        resolve({
          exitCode,
          stdout: stdout.trim(),
          stderr: stderr.trim(),
        });
      };

      const onAbort = () => {
        stderr += "\n[Command aborted]";
        killProcessTree(child.pid);
        finish(1);
      };

      const timer = setTimeout(() => {
        stderr += "\n[Command timed out]";
        killProcessTree(child.pid);
        finish(1);
      }, typeof timeoutMs === "number" && Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 15000);
      timer.unref?.();

      signal?.addEventListener("abort", onAbort, { once: true });

      child.stdout.on("data", (chunk: Buffer) => {
        if (stdout.length < 32768) stdout += outDec.write(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => {
        if (stderr.length < 32768) stderr += errDec.write(chunk);
      });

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
