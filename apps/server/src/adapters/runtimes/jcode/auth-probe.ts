import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { resolveJcodeBinary } from "../../../config/load-config.ts";
import { SCRUBBED_SECRET_ENV_KEYS } from "../../../domain/providers.ts";
import { ensureSlimWorkerJcodeHome } from "./worker-home.ts";

const execFileAsync = promisify(execFile);

const AUTH_CACHE_TTL_MS = 15_000;
const AUTH_ERROR_TTL_MS = 2_000;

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
const generationByBinary = new Map<string, number>();

export function buildScrubbedJcodeEnv(
  baseEnv: NodeJS.ProcessEnv = process.env,
  options?: { forceSlimHome?: boolean }
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv };
  for (const keyName of SCRUBBED_SECRET_ENV_KEYS) {
    delete env[keyName];
  }
  env["JCODE_RUN_MCP_WAIT_MS"] = "0";
  const slimHome = ensureSlimWorkerJcodeHome(
    undefined,
    undefined,
    options?.forceSlimHome ?? false
  );
  if (slimHome) {
    env["JCODE_HOME"] = slimHome;
  }
  return env;
}

export function clearJcodeAuthStatusCache(): void {
  authCache.clear();
  inFlightAuthProbes.clear();
  for (const key of generationByBinary.keys()) {
    generationByBinary.set(key, (generationByBinary.get(key) ?? 0) + 1);
  }
}

export async function probeJcodeAuthStatus(
  jcodeBinary: string = resolveJcodeBinary(),
  options?: { forceRefresh?: boolean }
): Promise<Record<string, JcodeAuthEntry>> {
  const binary = resolveJcodeBinary(jcodeBinary);
  const now = Date.now();
  if (!options?.forceRefresh) {
    const cached = authCache.get(binary);
    if (cached && cached.expiresAt > now) {
      return cached.value;
    }
    const existing = inFlightAuthProbes.get(binary);
    if (existing) {
      return existing;
    }
  } else {
    generationByBinary.set(binary, (generationByBinary.get(binary) ?? 0) + 1);
  }

  const startGen = generationByBinary.get(binary) ?? 0;

  const runProbe = async (): Promise<Record<string, JcodeAuthEntry>> => {
    try {
      const { stdout } = await execFileAsync(
        binary,
        ["--quiet", "--no-update", "--no-selfdev", "auth", "status"],
        {
          timeout: 5000,
          env: buildScrubbedJcodeEnv(process.env, {
            forceSlimHome: options?.forceRefresh,
          }),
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
      if ((generationByBinary.get(binary) ?? 0) === startGen) {
        const ttl =
          Object.keys(out).length > 0 ? AUTH_CACHE_TTL_MS : AUTH_ERROR_TTL_MS;
        authCache.set(binary, { expiresAt: Date.now() + ttl, value: out });
      }
      return out;
    } catch {
      const empty: Record<string, JcodeAuthEntry> = {};
      if ((generationByBinary.get(binary) ?? 0) === startGen) {
        authCache.set(binary, {
          expiresAt: Date.now() + AUTH_ERROR_TTL_MS,
          value: empty,
        });
      }
      return empty;
    } finally {
      if (inFlightAuthProbes.get(binary) === probePromise) {
        inFlightAuthProbes.delete(binary);
      }
    }
  };
  const probePromise = runProbe();

  inFlightAuthProbes.set(binary, probePromise);
  return probePromise;
}
