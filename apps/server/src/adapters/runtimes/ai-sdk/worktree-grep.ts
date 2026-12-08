import fsp from "node:fs/promises";
import path from "node:path";

const MAX_GREP_MATCHES = 40;
const MAX_GREP_FILE_BYTES = 256_000;
const IGNORED_DIRS = new Set([".git", "node_modules", "dist"]);

async function searchSingleFile(
  worktreePath: string,
  fullPath: string,
  query: string,
  matches: string[]
): Promise<void> {
  if (matches.length >= MAX_GREP_MATCHES) return;
  try {
    const stat = await fsp.lstat(fullPath);
    if (!stat.isFile() || stat.size > MAX_GREP_FILE_BYTES) return;
    const content = await fsp.readFile(fullPath, "utf8");
    if (!content.includes(query)) return;
    const rel = path.relative(worktreePath, fullPath);
    const lines = content.split("\n");
    for (
      let i = 0;
      i < lines.length && matches.length < MAX_GREP_MATCHES;
      i++
    ) {
      if (lines[i]!.includes(query)) {
        matches.push(`${rel}:${i + 1}: ${lines[i]!.trim().slice(0, 140)}`);
      }
    }
  } catch {
    // Skip unreadable or binary files.
  }
}

export async function runFastWorktreeGrep(
  worktreePath: string,
  query: string,
  relSubdir?: string
): Promise<string> {
  if (!query) return "[Empty query]";
  const resolvedRoot = path.resolve(worktreePath);
  const baseDir = relSubdir
    ? path.resolve(resolvedRoot, relSubdir)
    : resolvedRoot;
  if (
    baseDir !== resolvedRoot &&
    !baseDir.startsWith(resolvedRoot + path.sep)
  ) {
    return "[Escaped worktree]";
  }
  let rootStat;
  try {
    rootStat = await fsp.lstat(baseDir);
  } catch {
    return "[Path not found]";
  }

  const matches: string[] = [];
  if (rootStat.isFile()) {
    await searchSingleFile(resolvedRoot, baseDir, query, matches);
    return matches.length > 0 ? matches.join("\n") : "[No matches]";
  }
  if (!rootStat.isDirectory()) {
    return "[No matches]";
  }

  const stack: string[] = [baseDir];

  while (stack.length > 0 && matches.length < MAX_GREP_MATCHES) {
    const dir = stack.pop()!;
    let entries;
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }

    const filePaths: string[] = [];
    for (const entry of entries) {
      if (IGNORED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
      } else if (entry.isFile()) {
        filePaths.push(full);
      }
    }

    await Promise.all(
      filePaths.map((full) =>
        searchSingleFile(resolvedRoot, full, query, matches)
      )
    );
  }

  return matches.length > 0 ? matches.join("\n") : "[No matches]";
}
