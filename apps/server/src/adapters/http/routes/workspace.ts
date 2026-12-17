import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import type http from "node:http";
import path from "node:path";
import { promisify } from "node:util";
import type { WorkspacePort } from "../../../ports/index.ts";
import { resolveSafeWorktreePath } from "../../git/path-guard.ts";
import {
  HttpError,
  readJsonBody,
  sendJson,
  type CorsContext,
} from "../http-utils.ts";

const execFileAsync = promisify(execFile);

const SKIPPED_DIRS = new Set([".git", "node_modules", ".worktrees"]);
const MAX_DIR_ENTRIES = 200;
const MAX_READ_BYTES = 65_536;
const MAX_WRITE_BYTES = 262_144;
const FOLDER_PICKER_TIMEOUT_MS = 120_000;

export interface WorkspaceEntryDto {
  name: string;
  path: string;
  kind: "dir" | "file";
  size?: number;
}

function buildWorkspaceDto(
  workspace: WorkspacePort,
  isLoopback: boolean
): {
  root: string;
  isGitRepo: boolean;
  isLocalMode: boolean;
  fileApprovalMode: "ask" | "auto";
  allowedRoots: string[];
} {
  return {
    root: workspace.getWorkspaceRoot?.() ?? process.cwd(),
    isGitRepo: workspace.isGitWorkspace?.() ?? true,
    isLocalMode: isLoopback,
    fileApprovalMode: workspace.getFileApprovalMode?.() ?? "auto",
    allowedRoots: workspace.getAllowedRoots?.() ?? [],
  };
}

function normalizeRelativeDisplay(root: string, fullPath: string): string {
  const rel = path.relative(root, fullPath);
  if (!rel || rel === ".") return "";
  return rel.split(path.sep).join("/");
}

async function openNativeFolderPicker(): Promise<string | null> {
  if (process.platform === "win32") {
    const psScript = [
      "Add-Type -AssemblyName System.Windows.Forms",
      "$d = New-Object System.Windows.Forms.FolderBrowserDialog",
      "$d.Description = 'Select Project Folder for Agent Office'",
      "$d.UseDescriptionForTitle = $true",
      "if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { [Console]::Out.Write($d.SelectedPath) }",
    ].join("; ");
    const { stdout } = await execFileAsync(
      "powershell.exe",
      ["-NoProfile", "-STA", "-Command", psScript],
      { timeout: FOLDER_PICKER_TIMEOUT_MS }
    );
    const picked = stdout.trim();
    return picked.length > 0 ? picked : null;
  }

  if (process.platform === "darwin") {
    try {
      const { stdout } = await execFileAsync(
        "osascript",
        [
          "-e",
          'POSIX path of (choose folder with prompt "Select Project Folder for Agent Office")',
        ],
        { timeout: FOLDER_PICKER_TIMEOUT_MS }
      );
      const picked = stdout.trim();
      return picked.length > 0 ? picked : null;
    } catch {
      return null;
    }
  }

  throw new HttpError(
    400,
    "Native folder picker is supported on Windows/macOS; enter folder path directly."
  );
}

export async function handleWorkspaceRoutes(args: {
  req: http.IncomingMessage;
  res: http.ServerResponse;
  url: URL;
  workspace: WorkspacePort;
  isLoopback: boolean;
  hasAccessToken: boolean;
  cors: CorsContext;
}): Promise<boolean> {
  const { req, res, url, workspace, isLoopback, hasAccessToken, cors } = args;
  const canMutateLocalDisk = isLoopback || hasAccessToken;

  if (req.method === "GET" && url.pathname === "/api/workspace") {
    sendJson(req, res, 200, buildWorkspaceDto(workspace, isLoopback), cors);
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/workspace/select") {
    if (!canMutateLocalDisk) {
      sendJson(
        req,
        res,
        403,
        {
          error:
            "Remote servers cannot select local folders without companion authentication.",
        },
        cors
      );
      return true;
    }
    if (!workspace.setWorkspaceRoot) {
      sendJson(
        req,
        res,
        400,
        { error: "Workspace selection is not supported by active adapter." },
        cors
      );
      return true;
    }

    const body = await readJsonBody(req);
    const rawPath = typeof body["path"] === "string" ? body["path"] : "";
    const approvalMode = body["fileApprovalMode"];
    if (
      approvalMode !== undefined &&
      approvalMode !== "ask" &&
      approvalMode !== "auto"
    ) {
      sendJson(
        req,
        res,
        400,
        { error: 'fileApprovalMode must be "ask" or "auto"' },
        cors
      );
      return true;
    }

    try {
      workspace.setWorkspaceRoot(rawPath);
      if (approvalMode) {
        workspace.setFileApprovalMode?.(approvalMode);
      }
      sendJson(
        req,
        res,
        200,
        { ok: true, workspace: buildWorkspaceDto(workspace, isLoopback) },
        cors
      );
    } catch (err) {
      sendJson(
        req,
        res,
        400,
        { error: err instanceof Error ? err.message : String(err) },
        cors
      );
    }
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/workspace/pick-folder") {
    if (!isLoopback) {
      sendJson(
        req,
        res,
        403,
        {
          error:
            "Native OS folder picker is only available when running the local backend.",
        },
        cors
      );
      return true;
    }
    if (!workspace.setWorkspaceRoot) {
      sendJson(
        req,
        res,
        400,
        { error: "Workspace selection is not supported." },
        cors
      );
      return true;
    }
    const picked = await openNativeFolderPicker();
    if (!picked) {
      sendJson(req, res, 200, { cancelled: true }, cors);
      return true;
    }
    workspace.setWorkspaceRoot(picked);
    sendJson(
      req,
      res,
      200,
      {
        cancelled: false,
        workspace: buildWorkspaceDto(workspace, isLoopback),
      },
      cors
    );
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/workspace/mode") {
    if (!canMutateLocalDisk) {
      sendJson(req, res, 403, { error: "Forbidden on remote workspace" }, cors);
      return true;
    }
    const body = await readJsonBody(req);
    const mode = body["fileApprovalMode"];
    if (mode !== "ask" && mode !== "auto") {
      sendJson(
        req,
        res,
        400,
        { error: 'fileApprovalMode must be "ask" or "auto"' },
        cors
      );
      return true;
    }
    workspace.setFileApprovalMode?.(mode);
    sendJson(
      req,
      res,
      200,
      { ok: true, fileApprovalMode: workspace.getFileApprovalMode?.() ?? mode },
      cors
    );
    return true;
  }

  if (req.method === "GET" && url.pathname === "/api/workspace/files") {
    const root = workspace.getWorkspaceRoot?.();
    if (!root) {
      sendJson(
        req,
        res,
        400,
        { error: "Workspace root is not initialized" },
        cors
      );
      return true;
    }

    const relDir = (url.searchParams.get("dir") ?? ".").trim() || ".";
    let targetDir: string;
    try {
      targetDir = await resolveSafeWorktreePath(root, relDir);
    } catch (err) {
      sendJson(
        req,
        res,
        403,
        { error: err instanceof Error ? err.message : "Invalid directory path" },
        cors
      );
      return true;
    }

    const stat = await fsp.stat(targetDir).catch(() => null);
    if (!stat || !stat.isDirectory()) {
      sendJson(req, res, 404, { error: "Directory not found" }, cors);
      return true;
    }

    const dirents = await fsp.readdir(targetDir, { withFileTypes: true });
    const entries: WorkspaceEntryDto[] = [];
    const realRoot = await fsp.realpath(root);

    for (const d of dirents) {
      if (SKIPPED_DIRS.has(d.name) || d.isSymbolicLink()) continue;
      if (entries.length >= MAX_DIR_ENTRIES) break;
      const childFull = path.join(targetDir, d.name);
      const relPath = normalizeRelativeDisplay(realRoot, childFull);
      if (d.isDirectory()) {
        entries.push({ name: d.name, path: relPath, kind: "dir" });
      } else if (d.isFile()) {
        const fstat = await fsp.stat(childFull).catch(() => null);
        entries.push({
          name: d.name,
          path: relPath,
          kind: "file",
          size: fstat?.size,
        });
      }
    }

    entries.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === "dir" ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

    sendJson(
      req,
      res,
      200,
      {
        root,
        dir: normalizeRelativeDisplay(realRoot, targetDir),
        entries,
      },
      cors
    );
    return true;
  }

  if (req.method === "GET" && url.pathname === "/api/workspace/file") {
    const root = workspace.getWorkspaceRoot?.();
    if (!root) {
      sendJson(req, res, 400, { error: "Workspace root is not initialized" }, cors);
      return true;
    }
    const relPath = (url.searchParams.get("path") ?? "").trim();
    if (!relPath) {
      sendJson(req, res, 400, { error: "Missing file path" }, cors);
      return true;
    }

    let safeFile: string;
    try {
      safeFile = await resolveSafeWorktreePath(root, relPath);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const status = msg.includes("escapes worktree") ? 403 : 404;
      sendJson(req, res, status, { error: msg }, cors);
      return true;
    }

    const stat = await fsp.stat(safeFile).catch(() => null);
    if (!stat || !stat.isFile()) {
      sendJson(req, res, 404, { error: "File not found" }, cors);
      return true;
    }

    const buf = await fsp.readFile(safeFile);
    if (buf.subarray(0, 4096).includes(0)) {
      sendJson(
        req,
        res,
        415,
        { error: "Binary file preview is not supported" },
        cors
      );
      return true;
    }

    const truncated = buf.byteLength > MAX_READ_BYTES;
    const slice = truncated ? buf.subarray(0, MAX_READ_BYTES) : buf;
    sendJson(
      req,
      res,
      200,
      {
        path: relPath,
        size: stat.size,
        truncated,
        content: slice.toString("utf8"),
      },
      cors
    );
    return true;
  }

  if (req.method === "POST" && url.pathname === "/api/workspace/file") {
    if (!canMutateLocalDisk) {
      sendJson(req, res, 403, { error: "Forbidden on remote workspace" }, cors);
      return true;
    }
    const root = workspace.getWorkspaceRoot?.();
    if (!root || !fs.existsSync(root)) {
      sendJson(req, res, 400, { error: "Workspace root is not initialized" }, cors);
      return true;
    }
    const body = await readJsonBody(req);
    const relPath = typeof body["path"] === "string" ? body["path"].trim() : "";
    const content = typeof body["content"] === "string" ? body["content"] : null;
    if (!relPath || content === null) {
      sendJson(req, res, 400, { error: "path and content are required" }, cors);
      return true;
    }
    if (Buffer.byteLength(content, "utf8") > MAX_WRITE_BYTES) {
      sendJson(
        req,
        res,
        413,
        { error: `File exceeds ${MAX_WRITE_BYTES} byte limit` },
        cors
      );
      return true;
    }

    let safeFile: string;
    try {
      safeFile = await resolveSafeWorktreePath(root, relPath, {
        allowMissingLeaf: true,
      });
    } catch (err) {
      sendJson(
        req,
        res,
        403,
        { error: err instanceof Error ? err.message : "Invalid path" },
        cors
      );
      return true;
    }

    await fsp.mkdir(path.dirname(safeFile), { recursive: true });
    await fsp.writeFile(safeFile, content, "utf8");
    sendJson(
      req,
      res,
      200,
      { ok: true, path: relPath, bytes: Buffer.byteLength(content, "utf8") },
      cors
    );
    return true;
  }

  return false;
}
