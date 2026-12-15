import { execFileSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import YAML from "yaml";
import { OfficeConfigSchema, type OfficeConfig } from "@agent-office/protocol";

export const REPO_ROOT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../.."
);

export function expandHomePath(rawPath: string): string {
  if (rawPath === "~") return os.homedir();
  if (rawPath.startsWith("~/") || rawPath.startsWith("~\\")) {
    return path.join(os.homedir(), rawPath.slice(2));
  }
  return rawPath;
}

export function resolveJcodeBinary(configured?: string): string {
  const configuredTrimmed = configured?.trim();
  if (configuredTrimmed && configuredTrimmed !== "jcode") {
    return expandHomePath(configuredTrimmed);
  }
  const fromEnv = process.env["JCODE_BINARY"]?.trim();
  if (fromEnv) {
    return expandHomePath(fromEnv);
  }
  const localDir = path.join(os.homedir(), ".local", "bin");
  const candidates =
    process.platform === "win32"
      ? ["jcode.exe", "jcode.cmd", "jcode"]
      : ["jcode"];
  for (const name of candidates) {
    const full = path.join(localDir, name);
    if (fs.existsSync(full)) {
      return full;
    }
  }
  return configuredTrimmed || "jcode";
}

export function loadOfficeConfig(
  configPath: string = path.join(REPO_ROOT_DIR, "office.config.yaml")
): OfficeConfig {
  const raw = fs.readFileSync(configPath, "utf8");
  const parsed = OfficeConfigSchema.parse(YAML.parse(raw));
  if (parsed.obsidian?.workflowDir) {
    parsed.obsidian.workflowDir = expandHomePath(parsed.obsidian.workflowDir);
  }
  for (const cfg of Object.values(parsed.providers)) {
    if (cfg?.binary) {
      cfg.binary = resolveJcodeBinary(cfg.binary);
    }
  }
  return parsed;
}

export function resolveOrCreateMasterKey(dbPath: string): string {
  const envKey = process.env["OFFICE_MASTER_KEY"]?.trim();
  if (envKey) {
    return envKey;
  }
  if (dbPath === ":memory:") {
    return crypto.randomBytes(32).toString("hex");
  }
  const dataDir = path.dirname(path.resolve(dbPath));
  fs.mkdirSync(dataDir, { recursive: true });
  const keyFile = path.join(dataDir, ".master-key");
  if (fs.existsSync(keyFile)) {
    const existing = fs.readFileSync(keyFile, "utf8").trim();
    if (existing.length < 32) {
      throw new Error(
        `Master key file "${keyFile}" is corrupted (expected >= 32 characters). Restore it or set OFFICE_MASTER_KEY.`
      );
    }
    return existing;
  }
  const generated = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(keyFile, `${generated}\n`, { encoding: "utf8", mode: 0o600 });
  try {
    fs.chmodSync(keyFile, 0o600);
  } catch {
    // Ignore chmod failures on non-POSIX filesystems.
  }
  return generated;
}

function isStandaloneGitRepo(dirPath: string): boolean {
  const resolved = path.resolve(dirPath);
  if (!fs.existsSync(path.join(resolved, ".git"))) {
    return false;
  }
  try {
    const top = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      cwd: resolved,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return path.resolve(top) === resolved;
  } catch {
    return false;
  }
}

export function bootstrapIsolatedSandboxRepo(
  seedRepoDir: string,
  runtimeRepoDir: string
): string {
  const resolvedSeed = path.resolve(seedRepoDir);
  if (isStandaloneGitRepo(resolvedSeed)) {
    return resolvedSeed;
  }

  const resolvedRuntime = path.resolve(runtimeRepoDir);
  if (isStandaloneGitRepo(resolvedRuntime)) {
    return resolvedRuntime;
  }

  fs.mkdirSync(resolvedRuntime, { recursive: true });
  if (fs.existsSync(resolvedSeed)) {
    fs.cpSync(resolvedSeed, resolvedRuntime, {
      recursive: true,
      force: true,
      filter: (src) => {
        const base = path.basename(src);
        if (base === ".git" || base === ".env" || base.startsWith(".env.")) {
          return false;
        }
        if (base.endsWith(".pem") || base.endsWith(".key")) {
          return false;
        }
        return true;
      },
    });
  } else {
    fs.writeFileSync(
      path.join(resolvedRuntime, "README.md"),
      "# Agent Office Sandbox Repo\n",
      "utf8"
    );
  }

  execFileSync("git", ["init", "-b", "main"], {
    cwd: resolvedRuntime,
    stdio: "ignore",
  });
  execFileSync("git", ["config", "user.email", "agent-office@local"], {
    cwd: resolvedRuntime,
    stdio: "ignore",
  });
  execFileSync("git", ["config", "user.name", "Agent Office"], {
    cwd: resolvedRuntime,
    stdio: "ignore",
  });
  execFileSync("git", ["add", "."], {
    cwd: resolvedRuntime,
    stdio: "ignore",
  });
  execFileSync("git", ["commit", "--allow-empty", "-m", "chore: seed sandbox repo"], {
    cwd: resolvedRuntime,
    stdio: "ignore",
  });

  return resolvedRuntime;
}
