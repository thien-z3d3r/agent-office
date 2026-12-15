import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { isPathInsideWorktree } from "../../domain/command-policy.ts";

function isContainedRealPath(realRoot: string, realTarget: string): boolean {
  const normRoot = process.platform === "win32" ? realRoot.toLowerCase() : realRoot;
  const normTarget = process.platform === "win32" ? realTarget.toLowerCase() : realTarget;
  const rootWithSep = normRoot.endsWith(path.sep) ? normRoot : `${normRoot}${path.sep}`;
  return normTarget === normRoot || normTarget.startsWith(rootWithSep);
}

async function resolveExistingAncestorRealPath(absPath: string): Promise<string> {
  const pending: string[] = [];
  let current = absPath;
  while (true) {
    try {
      const realBase = await fsp.realpath(current);
      return pending.length === 0 ? realBase : path.join(realBase, ...pending);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "ENOENT") {
        throw err;
      }
      const parent = path.dirname(current);
      if (parent === current) {
        throw err;
      }
      pending.unshift(path.basename(current));
      current = parent;
    }
  }
}

export async function resolveSafeWorktreePath(
  worktreeRoot: string,
  targetPath: string,
  options?: { allowMissingLeaf?: boolean }
): Promise<string> {
  if (!isPathInsideWorktree(worktreeRoot, targetPath)) {
    throw new Error(`Target path "${targetPath}" escapes worktree`);
  }
  const absRoot = path.resolve(worktreeRoot);
  const absTarget = path.resolve(absRoot, targetPath);
  const realRoot = await fsp.realpath(absRoot);

  if (!options?.allowMissingLeaf) {
    const stat = await fsp.lstat(absTarget);
    if (stat.isSymbolicLink()) {
      const realLinkTarget = await fsp.realpath(absTarget);
      if (!isContainedRealPath(realRoot, realLinkTarget)) {
        throw new Error(`Symlink "${targetPath}" escapes worktree`);
      }
    }
    const realTarget = await fsp.realpath(absTarget);
    if (!isContainedRealPath(realRoot, realTarget)) {
      throw new Error(`Resolved path "${targetPath}" escapes worktree`);
    }
    return realTarget;
  }

  // Reject existing leaf symlinks and verify the nearest existing ancestor cannot traverse outside.
  try {
    const leafStat = await fsp.lstat(absTarget);
    if (leafStat.isSymbolicLink()) {
      const realLeaf = await fsp.realpath(absTarget);
      if (!isContainedRealPath(realRoot, realLeaf)) {
        throw new Error(`Symlink "${targetPath}" escapes worktree`);
      }
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") {
      throw err;
    }
  }

  const realResolved = await resolveExistingAncestorRealPath(absTarget);
  if (!isContainedRealPath(realRoot, realResolved)) {
    throw new Error(`Resolved path "${targetPath}" escapes worktree`);
  }
  return realResolved;
}

export function isContainedWithinRealRoot(realRoot: string, realTarget: string): boolean {
  return isContainedRealPath(realRoot, realTarget);
}

export function isRealFileInsideRootSync(
  realRoot: string,
  absCandidate: string
): boolean {
  try {
    const stat = fs.lstatSync(absCandidate);
    if (stat.isSymbolicLink()) {
      const target = fs.realpathSync(absCandidate);
      return isContainedRealPath(realRoot, target);
    }
    const target = fs.realpathSync(absCandidate);
    return isContainedRealPath(realRoot, target);
  } catch {
    return false;
  }
}
