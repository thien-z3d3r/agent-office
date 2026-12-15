import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  CreateObsidianRunInput,
  ObsidianCanvasEdge,
  ObsidianCanvasGraph,
  ObsidianCanvasNode,
  ObsidianCompoundLesson,
  ObsidianPipelinePort,
  ObsidianRunSummary,
  ObsidianVaultKpis,
  ObsidianVaultStatus,
  UpdateObsidianRunInput,
} from "../../ports/index.ts";
import {
  parseCompoundLessons,
  sanitizeSlug,
  serializeFrontmatter,
  splitFrontmatter,
  toBool,
  toNum,
  todayIsoDate,
} from "./frontmatter.ts";

export const DEFAULT_OBSIDIAN_WORKFLOW_DIR = path.join(
  os.homedir(),
  "Documents",
  "Obsidian Vault",
  "Agentic Workflows"
);

const STATUS_CACHE_TTL_MS = 5_000;
const CANVAS_CACHE_TTL_MS = 30_000;

const EMPTY_KPIS: ObsidianVaultKpis = {
  totalRuns: 0,
  cloudRuns: 0,
  localRuns: 0,
  firstPassQaRatePct: null,
  cloudAvgCacheHitPct: null,
  localOffloadRatioPct: 0,
  smartZoneCompliancePct: null,
  totalCostUsd: 0,
};

function expandTilde(raw: string): string {
  if (raw === "~") return os.homedir();
  if (raw.startsWith("~/") || raw.startsWith("~\\")) {
    return path.join(os.homedir(), raw.slice(2));
  }
  return raw;
}

async function pathExists(p: string): Promise<boolean> {
  try {
    await fsp.access(p);
    return true;
  } catch {
    return false;
  }
}

async function statMtimeMs(p: string): Promise<number> {
  try {
    const st = await fsp.stat(p);
    return st.mtimeMs;
  } catch {
    return 0;
  }
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  let cursor = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      results[idx] = await worker(items[idx]!);
    }
  });
  await Promise.all(runners);
  return results;
}

function sanitizeInlineMarkdown(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

export class ObsidianVaultPipelineAdapter implements ObsidianPipelinePort {
  private readonly workflowDir: string | null;
  private readonly runFileById = new Map<string, string>();
  private statusCache: {
    expiresAt: number;
    stamp: string;
    value: ObsidianVaultStatus;
  } | null = null;
  private readonly canvasCache = new Map<
    string,
    { expiresAt: number; mtimeMs: number; value: ObsidianCanvasGraph | null }
  >();
  private createQueue: Promise<unknown> = Promise.resolve();
  private writeQueue: Promise<unknown> = Promise.resolve();

  constructor(workflowDir?: string | null) {
    const raw =
      workflowDir === undefined
        ? process.env["OBSIDIAN_WORKFLOW_DIR"] ?? DEFAULT_OBSIDIAN_WORKFLOW_DIR
        : workflowDir;
    this.workflowDir = raw ? expandTilde(raw) : null;
  }

  private invalidateStatusCache(): void {
    this.statusCache = null;
  }

  private async isConnected(): Promise<boolean> {
    if (!this.workflowDir) return false;
    return pathExists(this.workflowDir);
  }

  private resolveRunsDir(): string | null {
    if (!this.workflowDir) return null;
    return path.join(this.workflowDir, "Runs");
  }

  async getVaultStatus(): Promise<ObsidianVaultStatus> {
    if (!this.workflowDir || !(await this.isConnected())) {
      return {
        connected: false,
        workflowDir: this.workflowDir ?? "",
        workflowVersion: "2.0.0",
        canvasCount: 0,
        moduleCount: 0,
        kpis: { ...EMPTY_KPIS },
        recentRuns: [],
        recentLessons: [],
      };
    }

    const runsDir = this.resolveRunsDir()!;
    const modulesDir = path.join(this.workflowDir, "Modules");
    const canvasesDir = path.join(this.workflowDir, "Canvases");
    const lessonsFile = path.join(this.workflowDir, "Compound Lessons.md");
    const workflowDoc = path.join(
      this.workflowDir,
      "01 - Full AI Agent Workflow.md"
    );

    const [runsMtime, lessonsMtime, canvasesMtime, modulesMtime, workflowMtime, runEntries] =
      await Promise.all([
        statMtimeMs(runsDir),
        statMtimeMs(lessonsFile),
        statMtimeMs(canvasesDir),
        statMtimeMs(modulesDir),
        statMtimeMs(workflowDoc),
        fsp.readdir(runsDir).catch(() => [] as string[]),
      ]);
    const mdRunFiles = runEntries.filter((f) => f.endsWith(".md"));
    const runMtimes = await mapWithConcurrency(mdRunFiles, 16, (file) =>
      statMtimeMs(path.join(runsDir, file))
    );
    const maxRunMtime = runMtimes.reduce((max, t) => (t > max ? t : max), 0);
    const stamp = `${runsMtime}:${lessonsMtime}:${canvasesMtime}:${modulesMtime}:${workflowMtime}:${maxRunMtime}`;
    const now = Date.now();
    if (
      this.statusCache &&
      this.statusCache.expiresAt > now &&
      this.statusCache.stamp === stamp
    ) {
      return this.statusCache.value;
    }

    const [workflowRaw, canvasEntries, moduleEntries, lessonsRaw] =
      await Promise.all([
        fsp.readFile(workflowDoc, "utf8").catch(() => null),
        fsp.readdir(canvasesDir).catch(() => [] as string[]),
        fsp.readdir(modulesDir).catch(() => [] as string[]),
        fsp.readFile(lessonsFile, "utf8").catch(() => null),
      ]);

    let workflowVersion = "2.0.0";
    if (workflowRaw) {
      const { frontmatter } = splitFrontmatter(workflowRaw);
      if (typeof frontmatter["version"] === "string") {
        workflowVersion = frontmatter["version"];
      }
    }

    const canvasCount = canvasEntries.filter((f) => f.endsWith(".canvas")).length;
    const moduleCount = moduleEntries.filter((f) => f.endsWith(".md")).length;

    const parsedRuns = await mapWithConcurrency(
      mdRunFiles,
      16,
      async (file): Promise<ObsidianRunSummary | null> => {
        const abs = path.join(runsDir, file);
        try {
          const { frontmatter } = splitFrontmatter(
            await fsp.readFile(abs, "utf8")
          );
          const runId = String(frontmatter["run_id"] ?? "").trim();
          if (!runId) return null;
          this.runFileById.set(runId, abs);
          const profile =
            frontmatter["profile"] === "local-model-lean"
              ? "local-model-lean"
              : "full-cloud-agent";
          const tokensTotal =
            toNum(frontmatter["tokens_total"], 0) ||
            toNum(frontmatter["tokens_input"], 0) +
              toNum(frontmatter["tokens_output"], 0);
          return {
            runId,
            title: String(frontmatter["title"] ?? file.replace(/\.md$/, "")),
            file,
            profile,
            status: String(frontmatter["status"] ?? "planned"),
            riskTier: String(frontmatter["risk_tier"] ?? "L2"),
            autonomyLevel: String(frontmatter["autonomy_level"] ?? "A3"),
            modelPrimary: String(frontmatter["model_primary"] ?? "unknown"),
            tokensTotal,
            cacheHitPct: toNum(frontmatter["cache_hit_pct"], 0),
            smartZoneOk: toBool(frontmatter["smart_zone_ok"], true),
            costUsd: toNum(frontmatter["cost_usd"], 0),
            qaVerdict: String(frontmatter["qa_verdict"] ?? "PENDING"),
            updated: String(frontmatter["updated"] ?? ""),
          };
        } catch {
          return null;
        }
      }
    );

    const runs = parsedRuns.filter(
      (r): r is ObsidianRunSummary => r !== null
    );
    runs.sort((a, b) => b.runId.localeCompare(a.runId));

    const totalRuns = runs.length;
    const cloudRunsList = runs.filter((r) => r.profile === "full-cloud-agent");
    const localRunsList = runs.filter((r) => r.profile === "local-model-lean");
    const qaMeasured = runs.filter(
      (r) => r.qaVerdict && r.qaVerdict !== "PENDING"
    );
    const qaPassed = qaMeasured.filter((r) => r.qaVerdict === "PASS");
    const smartZoneCount = runs.filter((r) => r.smartZoneOk).length;
    const measuredCloudRuns = cloudRunsList.filter(
      (r) => r.tokensTotal > 0 || r.cacheHitPct > 0
    );
    const cloudCacheAvg =
      measuredCloudRuns.length > 0
        ? Math.round(
            (measuredCloudRuns.reduce((acc, r) => acc + r.cacheHitPct, 0) /
              measuredCloudRuns.length) *
              10
          ) / 10
        : null;
    const totalCostUsd = Number(
      runs.reduce((acc, r) => acc + r.costUsd, 0).toFixed(4)
    );

    const recentLessons: ObsidianCompoundLesson[] = lessonsRaw
      ? parseCompoundLessons(lessonsRaw)
      : [];

    const result: ObsidianVaultStatus = {
      connected: true,
      workflowDir: this.workflowDir,
      workflowVersion,
      canvasCount,
      moduleCount,
      kpis: {
        totalRuns,
        cloudRuns: cloudRunsList.length,
        localRuns: localRunsList.length,
        firstPassQaRatePct:
          qaMeasured.length > 0
            ? Math.round((qaPassed.length / qaMeasured.length) * 1000) / 10
            : null,
        cloudAvgCacheHitPct: cloudCacheAvg,
        localOffloadRatioPct:
          totalRuns > 0
            ? Math.round((localRunsList.length / totalRuns) * 1000) / 10
            : 0,
        smartZoneCompliancePct:
          totalRuns > 0
            ? Math.round((smartZoneCount / totalRuns) * 1000) / 10
            : null,
        totalCostUsd,
      },
      recentRuns: runs.slice(0, 12),
      recentLessons,
    };

    this.statusCache = {
      expiresAt: Date.now() + STATUS_CACHE_TTL_MS,
      stamp,
      value: result,
    };
    return result;
  }

  async getPipelineCanvas(
    profile: "cloud" | "local" = "cloud"
  ): Promise<ObsidianCanvasGraph | null> {
    if (!this.workflowDir || !(await this.isConnected())) return null;
    const filename =
      profile === "local"
        ? "Local Model Lean Pipeline.canvas"
        : "Full AI Agent Pipeline.canvas";
    const abs = path.join(this.workflowDir, "Canvases", filename);
    const mtimeMs = await statMtimeMs(abs);
    if (!mtimeMs) return null;

    const cached = this.canvasCache.get(abs);
    if (cached && cached.expiresAt > Date.now() && cached.mtimeMs === mtimeMs) {
      return cached.value;
    }

    try {
      const parsed = JSON.parse(await fsp.readFile(abs, "utf8")) as {
        nodes?: Array<Record<string, unknown>>;
        edges?: Array<Record<string, unknown>>;
      };
      const nodes: ObsidianCanvasNode[] = (parsed.nodes ?? []).map((n) => {
        const text = String(n["text"] ?? "");
        const label = String(n["label"] ?? "");
        const firstLine = (
          label ||
          text.split(/\r?\n/)[0] ||
          String(n["id"] ?? "")
        ).trim();
        return {
          id: String(n["id"] ?? ""),
          type: String(n["type"] ?? "text"),
          summary: firstLine,
          text,
          x: toNum(n["x"], 0),
          y: toNum(n["y"], 0),
          width: toNum(n["width"], 240),
          height: toNum(n["height"], 120),
          color: typeof n["color"] === "string" ? n["color"] : undefined,
        };
      });
      const edges: ObsidianCanvasEdge[] = (parsed.edges ?? []).map((e) => ({
        id: String(e["id"] ?? ""),
        fromNode: String(e["fromNode"] ?? ""),
        toNode: String(e["toNode"] ?? ""),
        label: typeof e["label"] === "string" ? e["label"] : undefined,
      }));
      const graph: ObsidianCanvasGraph = {
        name: filename.replace(/\.canvas$/, ""),
        path: `Agentic Workflows/Canvases/${filename}`,
        nodes,
        edges,
      };
      this.canvasCache.set(abs, {
        expiresAt: Date.now() + CANVAS_CACHE_TTL_MS,
        mtimeMs,
        value: graph,
      });
      return graph;
    } catch {
      return null;
    }
  }

  async createRunNote(
    input: CreateObsidianRunInput
  ): Promise<{ runId: string; filePath: string } | null> {
    const task = this.createQueue.then(() => this.createRunNoteSerialized(input));
    this.createQueue = task.catch(() => undefined);
    return task;
  }

  private async createRunNoteSerialized(
    input: CreateObsidianRunInput
  ): Promise<{ runId: string; filePath: string } | null> {
    if (!this.workflowDir || !(await this.isConnected())) return null;
    const runsDir = this.resolveRunsDir()!;
    await fsp.mkdir(runsDir, { recursive: true });

    const today = todayIsoDate();
    const dateStamp = today.replace(/-/g, "");
    const prefix =
      input.profile === "local-model-lean"
        ? `LOCAL-${dateStamp.slice(0, 4)}-${dateStamp.slice(4)}`
        : `RUN-${dateStamp.slice(0, 4)}-${dateStamp.slice(4)}`;

    const existingFiles = await fsp.readdir(runsDir);
    let maxSeq = 0;
    const seqRe = new RegExp(`${prefix}-(\\d{3,})`);
    for (const file of existingFiles) {
      const m = file.match(seqRe);
      if (m) {
        maxSeq = Math.max(maxSeq, Number(m[1]));
      }
    }

    const slug = sanitizeSlug(input.title);
    for (let attempt = 1; attempt <= 20; attempt++) {
      const runId = `${prefix}-${String(maxSeq + attempt).padStart(3, "0")}`;
      const filename = `${runId} - ${slug}.md`;
      const absPath = path.join(runsDir, filename);

      const frontmatter: Record<string, unknown> = {
        title: input.title,
        type: "agent-run",
        run_id: runId,
        ticket_id: input.ticketId,
        profile: input.profile,
        status: "running",
        risk_tier: input.riskTier,
        autonomy_level: input.autonomyLevel,
        model_primary: input.modelPrimary,
        budget_cap_usd: input.budgetCapUsd,
        git_checkpoint: input.gitCheckpoint ?? "",
        tokens_input: 0,
        tokens_cached: 0,
        tokens_output: 0,
        tokens_total: 0,
        cache_hit_pct: 0,
        smart_zone_ok: true,
        cost_usd: 0,
        duration_min: 0,
        retries: 0,
        escalated_to_cloud: false,
        qa_verdict: "PENDING",
        created: today,
        updated: today,
        tags: ["agent-run", "agent-office", input.profile],
      };

      const body = [
        `# ${runId}: ${input.title}`,
        "",
        `> Synced live from **Agent Office** (\`${input.ticketId}\`) using [[01 - Full AI Agent Workflow]].`,
        "",
        "## Goal",
        input.goal || input.title,
        "",
        "## Pipeline Telemetry",
        `- **Risk / Autonomy:** \`${input.riskTier}\` / \`${input.autonomyLevel}\``,
        `- **Primary Model:** \`${input.modelPrimary}\``,
        `- **Rollback Checkpoint:** \`${input.gitCheckpoint || "main"}\``,
        "",
      ].join("\n");

      try {
        await fsp.writeFile(absPath, serializeFrontmatter(frontmatter, body), {
          encoding: "utf8",
          flag: "wx",
        });
        this.runFileById.set(runId, absPath);
        this.invalidateStatusCache();
        return {
          runId,
          filePath: `Agentic Workflows/Runs/${filename}`,
        };
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "EEXIST") continue;
        throw err;
      }
    }
    return null;
  }

  updateRunNote(
    runId: string,
    updates: UpdateObsidianRunInput,
    appendMarkdown?: string
  ): Promise<boolean> {
    const task = this.writeQueue.then(() =>
      this.updateRunNoteSerialized(runId, updates, appendMarkdown)
    );
    this.writeQueue = task.catch(() => undefined);
    return task;
  }

  private async updateRunNoteSerialized(
    runId: string,
    updates: UpdateObsidianRunInput,
    appendMarkdown?: string
  ): Promise<boolean> {
    if (!this.workflowDir || !(await this.isConnected())) return false;
    let absPath = this.runFileById.get(runId);
    if (!absPath || !(await pathExists(absPath))) {
      const runsDir = this.resolveRunsDir()!;
      const files = await fsp.readdir(runsDir).catch(() => [] as string[]);
      const match = files.find(
        (f) => f === `${runId}.md` || f.startsWith(`${runId} - `)
      );
      if (match) {
        absPath = path.join(runsDir, match);
        this.runFileById.set(runId, absPath);
      }
    }
    if (!absPath || !(await pathExists(absPath))) return false;

    const raw = await fsp.readFile(absPath, "utf8");
    const { frontmatter, body } = splitFrontmatter(raw);
    const nextFm: Record<string, unknown> = {
      ...frontmatter,
      updated: todayIsoDate(),
    };

    if (updates.status !== undefined) nextFm["status"] = updates.status;
    if (updates.tokensInput !== undefined)
      nextFm["tokens_input"] = updates.tokensInput;
    if (updates.tokensCached !== undefined)
      nextFm["tokens_cached"] = updates.tokensCached;
    if (updates.tokensOutput !== undefined)
      nextFm["tokens_output"] = updates.tokensOutput;

    const totalIn = toNum(nextFm["tokens_input"], 0);
    const totalOut = toNum(nextFm["tokens_output"], 0);
    const totalCached = toNum(nextFm["tokens_cached"], 0);
    nextFm["tokens_total"] = totalIn + totalOut;
    if (updates.cacheHitPct !== undefined) {
      nextFm["cache_hit_pct"] = updates.cacheHitPct;
    } else if (totalIn > 0) {
      nextFm["cache_hit_pct"] = Math.round((totalCached / totalIn) * 1000) / 10;
    }
    if (updates.costUsd !== undefined) {
      nextFm["cost_usd"] = Number(updates.costUsd.toFixed(4));
    }
    if (updates.durationMin !== undefined) {
      nextFm["duration_min"] = Number(updates.durationMin.toFixed(2));
    }
    if (updates.retries !== undefined) nextFm["retries"] = updates.retries;
    if (updates.qaVerdict !== undefined) nextFm["qa_verdict"] = updates.qaVerdict;
    if (updates.smartZoneOk !== undefined)
      nextFm["smart_zone_ok"] = updates.smartZoneOk;

    const nextBody = appendMarkdown
      ? `${body.trimEnd()}\n\n${appendMarkdown.trim()}\n`
      : body;
    await fsp.writeFile(
      absPath,
      serializeFrontmatter(nextFm, nextBody),
      "utf8"
    );
    this.invalidateStatusCache();
    return true;
  }

  appendCompoundLesson(input: {
    lesson: string;
    category: string;
    runId?: string;
  }): Promise<boolean> {
    const task = this.writeQueue.then(() =>
      this.appendCompoundLessonSerialized(input)
    );
    this.writeQueue = task.catch(() => undefined);
    return task;
  }

  private async appendCompoundLessonSerialized(input: {
    lesson: string;
    category: string;
    runId?: string;
  }): Promise<boolean> {
    if (!this.workflowDir || !(await this.isConnected())) return false;
    const lessonText = sanitizeInlineMarkdown(input.lesson);
    if (!lessonText) return false;
    const categoryText = sanitizeInlineMarkdown(input.category) || "rule";

    const lessonsFile = path.join(this.workflowDir, "Compound Lessons.md");
    const today = todayIsoDate();
    if (!(await pathExists(lessonsFile))) {
      const header = [
        "---",
        "title: Compound Engineering Lessons",
        "type: compound-log",
        "status: active",
        `updated: ${today}`,
        "tags: [compound-engineering, agentic-workflow, lessons]",
        "---",
        "",
        "# Compound Engineering Lessons",
        "",
      ].join("\n");
      await fsp.writeFile(lessonsFile, header, "utf8");
    }

    const suffix = input.runId ? ` (${sanitizeInlineMarkdown(input.runId)})` : "";
    const entry = `- [${today}] **${categoryText}**: ${lessonText}${suffix}\n`;
    await fsp.appendFile(lessonsFile, entry, "utf8");
    this.invalidateStatusCache();
    return true;
  }
}
