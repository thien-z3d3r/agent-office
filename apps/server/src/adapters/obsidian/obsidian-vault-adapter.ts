import fs from "node:fs";
import path from "node:path";
import YAML from "yaml";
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

export const DEFAULT_OBSIDIAN_WORKFLOW_DIR =
  "/home/skadi/Documents/Obsidian Vault/Agentic Workflows";

const EMPTY_KPIS: ObsidianVaultKpis = {
  totalRuns: 0,
  cloudRuns: 0,
  localRuns: 0,
  firstPassQaRatePct: 0,
  cloudAvgCacheHitPct: 0,
  localOffloadRatioPct: 0,
  smartZoneCompliancePct: 0,
  totalCostUsd: 0,
};

function splitFrontmatter(raw: string): {
  frontmatter: Record<string, unknown>;
  body: string;
} {
  const match = raw.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { frontmatter: {}, body: raw };
  }
  try {
    const parsed = YAML.parse(match[1] ?? "");
    const fm =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    return { frontmatter: fm, body: match[2] ?? "" };
  } catch {
    return { frontmatter: {}, body: raw };
  }
}

function serializeFrontmatter(
  frontmatter: Record<string, unknown>,
  body: string
): string {
  const yamlText = YAML.stringify(frontmatter).trimEnd();
  return `---\n${yamlText}\n---\n${body.startsWith("\n") ? body : `\n${body}`}`;
}

function sanitizeSlug(title: string): string {
  return (
    title
      .replace(/[^a-zA-Z0-9\s-]/g, "")
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 48) || "Agent Run"
  );
}

function todayIsoDate(): string {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

function toNum(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function toBool(value: unknown, fallback = true): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.toLowerCase() === "true") return true;
    if (value.toLowerCase() === "false") return false;
  }
  return fallback;
}

function parseCompoundLessons(markdown: string): ObsidianCompoundLesson[] {
  const lessons: ObsidianCompoundLesson[] = [];
  const lines = markdown.split(/\r?\n/);
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line.startsWith("- ")) continue;
    const match = line.match(
      /^-\s+(?:\[([^\]]+)\]\s*)?(?:\*\*([^:*]+)\*\*:\s*)?(.*)$/
    );
    if (!match) continue;
    const meta = (match[1] ?? "").trim();
    const category = (match[2] ?? "rule").trim();
    let lesson = (match[3] ?? "").trim();
    if (!lesson) continue;
    let runId: string | undefined;
    const runMatch = lesson.match(/\b((?:RUN|LOCAL)-\d{4}-\d{4}-\d{3})\b/);
    if (runMatch) {
      runId = runMatch[1];
    }
    const dateMatch = meta.match(/(\d{4}-\d{2}-\d{2})/);
    const date = dateMatch ? dateMatch[1]! : todayIsoDate();
    lessons.push({ date, category, runId, lesson });
  }
  return lessons.reverse().slice(0, 20);
}

export class ObsidianVaultPipelineAdapter implements ObsidianPipelinePort {
  private readonly workflowDir: string | null;
  private readonly runFileById = new Map<string, string>();

  constructor(workflowDir?: string | null) {
    this.workflowDir =
      workflowDir === undefined
        ? process.env["OBSIDIAN_WORKFLOW_DIR"] ?? DEFAULT_OBSIDIAN_WORKFLOW_DIR
        : workflowDir;
  }

  private isConnected(): boolean {
    return Boolean(this.workflowDir && fs.existsSync(this.workflowDir));
  }

  private resolveRunsDir(): string | null {
    if (!this.workflowDir) return null;
    return path.join(this.workflowDir, "Runs");
  }

  async getVaultStatus(): Promise<ObsidianVaultStatus> {
    if (!this.isConnected() || !this.workflowDir) {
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

    let workflowVersion = "2.0.0";
    if (fs.existsSync(workflowDoc)) {
      try {
        const { frontmatter } = splitFrontmatter(
          fs.readFileSync(workflowDoc, "utf8")
        );
        if (typeof frontmatter["version"] === "string") {
          workflowVersion = frontmatter["version"];
        }
      } catch {
      }
    }

    const canvasCount = fs.existsSync(canvasesDir)
      ? fs.readdirSync(canvasesDir).filter((f) => f.endsWith(".canvas")).length
      : 0;
    const moduleCount = fs.existsSync(modulesDir)
      ? fs.readdirSync(modulesDir).filter((f) => f.endsWith(".md")).length
      : 0;

    const runs: ObsidianRunSummary[] = [];
    if (fs.existsSync(runsDir)) {
      for (const file of fs.readdirSync(runsDir)) {
        if (!file.endsWith(".md")) continue;
        const abs = path.join(runsDir, file);
        try {
          const { frontmatter } = splitFrontmatter(fs.readFileSync(abs, "utf8"));
          const runId = String(frontmatter["run_id"] ?? "").trim();
          if (!runId) continue;
          this.runFileById.set(runId, abs);
          const profile =
            frontmatter["profile"] === "local-model-lean"
              ? "local-model-lean"
              : "full-cloud-agent";
          const tokensTotal =
            toNum(frontmatter["tokens_total"], 0) ||
            toNum(frontmatter["tokens_input"], 0) +
              toNum(frontmatter["tokens_output"], 0);
          runs.push({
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
          });
        } catch {
        }
      }
    }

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
        ? measuredCloudRuns.reduce((acc, r) => acc + r.cacheHitPct, 0) /
          measuredCloudRuns.length
        : 0;
    const totalCostUsd = Number(
      runs.reduce((acc, r) => acc + r.costUsd, 0).toFixed(4)
    );

    let recentLessons: ObsidianCompoundLesson[] = [];
    if (fs.existsSync(lessonsFile)) {
      try {
        recentLessons = parseCompoundLessons(
          fs.readFileSync(lessonsFile, "utf8")
        );
      } catch {
      }
    }

    return {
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
            : 100,
        cloudAvgCacheHitPct: Math.round(cloudCacheAvg * 10) / 10,
        localOffloadRatioPct:
          totalRuns > 0
            ? Math.round((localRunsList.length / totalRuns) * 1000) / 10
            : 0,
        smartZoneCompliancePct:
          totalRuns > 0
            ? Math.round((smartZoneCount / totalRuns) * 1000) / 10
            : 100,
        totalCostUsd,
      },
      recentRuns: runs.slice(0, 12),
      recentLessons,
    };
  }

  async getPipelineCanvas(
    profile: "cloud" | "local" = "cloud"
  ): Promise<ObsidianCanvasGraph | null> {
    if (!this.isConnected() || !this.workflowDir) return null;
    const filename =
      profile === "local"
        ? "Local Model Lean Pipeline.canvas"
        : "Full AI Agent Pipeline.canvas";
    const abs = path.join(this.workflowDir, "Canvases", filename);
    if (!fs.existsSync(abs)) return null;

    try {
      const parsed = JSON.parse(fs.readFileSync(abs, "utf8")) as {
        nodes?: Array<Record<string, unknown>>;
        edges?: Array<Record<string, unknown>>;
      };
      const nodes: ObsidianCanvasNode[] = (parsed.nodes ?? []).map((n) => {
        const text = String(n["text"] ?? "");
        const label = String(n["label"] ?? "");
        const firstLine = (label || text.split(/\r?\n/)[0] || String(n["id"] ?? "")).trim();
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
      return {
        name: filename.replace(/\.canvas$/, ""),
        path: `Agentic Workflows/Canvases/${filename}`,
        nodes,
        edges,
      };
    } catch {
      return null;
    }
  }

  async createRunNote(
    input: CreateObsidianRunInput
  ): Promise<{ runId: string; filePath: string } | null> {
    if (!this.isConnected() || !this.workflowDir) return null;
    const runsDir = this.resolveRunsDir()!;
    fs.mkdirSync(runsDir, { recursive: true });

    const today = todayIsoDate();
    const dateStamp = today.replace(/-/g, "");
    const prefix =
      input.profile === "local-model-lean"
        ? `LOCAL-${dateStamp.slice(0, 4)}-${dateStamp.slice(4)}`
        : `RUN-${dateStamp.slice(0, 4)}-${dateStamp.slice(4)}`;

    let maxSeq = 0;
    for (const file of fs.readdirSync(runsDir)) {
      const m = file.match(new RegExp(`${prefix}-(\\d{3})`));
      if (m) {
        maxSeq = Math.max(maxSeq, Number(m[1]));
      }
    }
    const runId = `${prefix}-${String(maxSeq + 1).padStart(3, "0")}`;
    const slug = sanitizeSlug(input.title);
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

    fs.writeFileSync(absPath, serializeFrontmatter(frontmatter, body), "utf8");
    this.runFileById.set(runId, absPath);
    return {
      runId,
      filePath: `Agentic Workflows/Runs/${filename}`,
    };
  }

  async updateRunNote(
    runId: string,
    updates: UpdateObsidianRunInput,
    appendMarkdown?: string
  ): Promise<boolean> {
    if (!this.isConnected() || !this.workflowDir) return false;
    let absPath = this.runFileById.get(runId);
    if (!absPath || !fs.existsSync(absPath)) {
      const runsDir = this.resolveRunsDir()!;
      if (fs.existsSync(runsDir)) {
        const match = fs
          .readdirSync(runsDir)
          .find((f) => f.startsWith(runId) && f.endsWith(".md"));
        if (match) {
          absPath = path.join(runsDir, match);
          this.runFileById.set(runId, absPath);
        }
      }
    }
    if (!absPath || !fs.existsSync(absPath)) return false;

    const raw = fs.readFileSync(absPath, "utf8");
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
    fs.writeFileSync(absPath, serializeFrontmatter(nextFm, nextBody), "utf8");
    return true;
  }

  async appendCompoundLesson(input: {
    lesson: string;
    category: string;
    runId?: string;
  }): Promise<boolean> {
    if (!this.isConnected() || !this.workflowDir) return false;
    const lessonText = input.lesson.trim();
    if (!lessonText) return false;

    const lessonsFile = path.join(this.workflowDir, "Compound Lessons.md");
    const today = todayIsoDate();
    if (!fs.existsSync(lessonsFile)) {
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
      fs.writeFileSync(lessonsFile, header, "utf8");
    }

    const suffix = input.runId ? ` (${input.runId})` : "";
    const entry = `- [${today}] **${input.category}**: ${lessonText}${suffix}\n`;
    fs.appendFileSync(lessonsFile, entry, "utf8");
    return true;
  }
}
