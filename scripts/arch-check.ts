import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface ArchViolation {
  file: string;
  importSpec: string;
  rule: string;
}

const FORBIDDEN_DOMAIN_NODE_MODULES = new Set([
  "fs",
  "fs/promises",
  "node:fs",
  "node:fs/promises",
  "child_process",
  "node:child_process",
  "http",
  "node:http",
  "https",
  "node:https",
  "net",
  "node:net",
  "sqlite",
  "node:sqlite",
  "ws",
]);

const FORBIDDEN_PROTOCOL_NODE_MODULES = new Set([
  ...FORBIDDEN_DOMAIN_NODE_MODULES,
  "os",
  "node:os",
  "path",
  "node:path",
  "crypto",
  "node:crypto",
]);

function stripComments(source: string): string {
  return source.replace(
    /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|\/\/[^\n]*|\/\*[\s\S]*?\*\//g,
    (match) =>
      match.startsWith("//") || match.startsWith("/*")
        ? match.replace(/[^\n]/g, " ")
        : match
  );
}

function isUnderLayer(resolved: string, layerDir: string): boolean {
  return resolved === layerDir || resolved.startsWith(`${layerDir}/`);
}

export function extractImports(source: string): string[] {
  const cleaned = stripComments(source);
  const specs: string[] = [];
  const regex =
    /(?:import|export)\s+(?:[^"']*?\s+from\s+)?["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/g;
  let match: RegExpExecArray | null;
  while ((match = regex.exec(cleaned)) !== null) {
    const spec = match[1] ?? match[2];
    if (spec) specs.push(spec);
  }
  return specs;
}

export function checkFileBoundaries(
  relFilePath: string,
  source: string
): ArchViolation[] {
  const normalized = relFilePath.replace(/\\/g, "/");
  const imports = extractImports(source);
  const violations: ArchViolation[] = [];

  const isProtocol = normalized.startsWith("packages/protocol/src/");
  const isDomain = normalized.startsWith("apps/server/src/domain/");
  const isPorts = normalized.startsWith("apps/server/src/ports/");
  const isApplication = normalized.startsWith("apps/server/src/application/");

  if (!isProtocol && !isDomain && !isPorts && !isApplication) {
    return violations;
  }

  const fileDir = path.posix.dirname(normalized);

  for (const spec of imports) {
    if (isProtocol) {
      if (
        spec.startsWith("node:") ||
        FORBIDDEN_PROTOCOL_NODE_MODULES.has(spec)
      ) {
        violations.push({
          file: normalized,
          importSpec: spec,
          rule: "protocol must remain pure (no Node built-in I/O, fs, os, path, crypto, or network modules)",
        });
        continue;
      }
      if (spec.startsWith("@agent-office/") && spec !== "@agent-office/protocol") {
        violations.push({
          file: normalized,
          importSpec: spec,
          rule: "protocol must not depend on server or web workspace packages",
        });
        continue;
      }
      if (spec.startsWith(".")) {
        const resolved = path.posix.normalize(path.posix.join(fileDir, spec));
        if (!isUnderLayer(resolved, "packages/protocol/src")) {
          violations.push({
            file: normalized,
            importSpec: spec,
            rule: "protocol must not import files outside packages/protocol/src",
          });
        }
      }
      continue;
    }

    if (isDomain && FORBIDDEN_DOMAIN_NODE_MODULES.has(spec)) {
      violations.push({
        file: normalized,
        importSpec: spec,
        rule: "domain must remain pure (no I/O or network modules)",
      });
      continue;
    }

    if (spec.startsWith(".")) {
      const resolved = path.posix.normalize(path.posix.join(fileDir, spec));
      if (isDomain) {
        if (
          isUnderLayer(resolved, "apps/server/src/application") ||
          isUnderLayer(resolved, "apps/server/src/ports") ||
          isUnderLayer(resolved, "apps/server/src/adapters") ||
          isUnderLayer(resolved, "apps/server/src/config")
        ) {
          violations.push({
            file: normalized,
            importSpec: spec,
            rule: "domain must not depend on application, ports, adapters, or config",
          });
        }
      } else if (isPorts) {
        if (
          isUnderLayer(resolved, "apps/server/src/application") ||
          isUnderLayer(resolved, "apps/server/src/adapters")
        ) {
          violations.push({
            file: normalized,
            importSpec: spec,
            rule: "ports must not depend on application or adapters",
          });
        }
      } else if (isApplication) {
        if (isUnderLayer(resolved, "apps/server/src/adapters")) {
          violations.push({
            file: normalized,
            importSpec: spec,
            rule: "application must not depend on adapters (depend on domain & ports only)",
          });
        }
      }
    }
  }

  return violations;
}

function resolveRelativeTsTarget(
  fromRelFile: string,
  spec: string,
  knownFiles: ReadonlySet<string>
): string | null {
  if (!spec.startsWith(".")) return null;
  const base = path.posix.normalize(
    path.posix.join(path.posix.dirname(fromRelFile), spec)
  );
  const stem = base.replace(/\.(?:m?js|jsx)$/, "");
  const candidates = [
    base,
    `${base}.ts`,
    `${base}.tsx`,
    `${base}/index.ts`,
    `${base}/index.tsx`,
    ...(stem !== base ? [`${stem}.ts`, `${stem}.tsx`] : []),
  ];
  for (const candidate of candidates) {
    if (knownFiles.has(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function detectImportCycles(
  fileSources: ReadonlyMap<string, string>
): ArchViolation[] {
  const knownFiles = new Set(fileSources.keys());
  const adj = new Map<string, string[]>();

  for (const [relFile, source] of fileSources) {
    const deps: string[] = [];
    for (const spec of extractImports(source)) {
      const target = resolveRelativeTsTarget(relFile, spec, knownFiles);
      if (target) deps.push(target);
    }
    adj.set(relFile, deps);
  }

  const state = new Map<string, 0 | 1 | 2>();
  const stack: string[] = [];
  const reportedCycles = new Set<string>();
  const violations: ArchViolation[] = [];

  const dfs = (node: string) => {
    state.set(node, 1);
    stack.push(node);

    for (const next of adj.get(node) ?? []) {
      const nextState = state.get(next) ?? 0;
      if (nextState === 1) {
        const cycleStart = stack.indexOf(next);
        const cyclePath = [...stack.slice(cycleStart), next];
        const key = cyclePath.join(" -> ");
        if (!reportedCycles.has(key)) {
          reportedCycles.add(key);
          violations.push({
            file: node,
            importSpec: next,
            rule: `circular import detected: ${key}`,
          });
        }
      } else if (nextState === 0) {
        dfs(next);
      }
    }

    stack.pop();
    state.set(node, 2);
  };

  for (const file of knownFiles) {
    if ((state.get(file) ?? 0) === 0) {
      dfs(file);
    }
  }

  return violations;
}

function walkTsFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkTsFiles(full, out);
    } else if (
      entry.isFile() &&
      (entry.name.endsWith(".ts") || entry.name.endsWith(".tsx"))
    ) {
      out.push(full);
    }
  }
  return out;
}

export function checkWorkspaceArchitecture(rootDir: string): ArchViolation[] {
  const allViolations: ArchViolation[] = [];

  const boundaryDirs = [
    path.join(rootDir, "packages", "protocol", "src"),
    path.join(rootDir, "apps", "server", "src"),
  ];
  for (const dir of boundaryDirs) {
    for (const file of walkTsFiles(dir)) {
      const rel = path.relative(rootDir, file).replace(/\\/g, "/");
      const content = fs.readFileSync(file, "utf8");
      allViolations.push(...checkFileBoundaries(rel, content));
    }
  }

  const webSrc = path.join(rootDir, "apps", "web", "src");
  const webSources = new Map<string, string>();
  for (const file of walkTsFiles(webSrc)) {
    const rel = path.relative(rootDir, file).replace(/\\/g, "/");
    webSources.set(rel, fs.readFileSync(file, "utf8"));
  }
  allViolations.push(...detectImportCycles(webSources));

  return allViolations;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const rootDir = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    ".."
  );
  const violations = checkWorkspaceArchitecture(rootDir);
  if (violations.length > 0) {
    console.error("Architecture boundary or cycle violations detected:");
    for (const v of violations) {
      console.error(`  - ${v.file} imports "${v.importSpec}" (${v.rule})`);
    }
    process.exit(1);
  } else {
    console.log(
      "Architecture check passed (protocol purity, server hexagonal boundaries, zero web circular imports)."
    );
  }
}
