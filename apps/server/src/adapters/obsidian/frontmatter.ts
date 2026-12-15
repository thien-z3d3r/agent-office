import YAML from "yaml";
import type { ObsidianCompoundLesson } from "../../ports/index.ts";

export function splitFrontmatter(raw: string): {
  frontmatter: Record<string, unknown>;
  body: string;
} {
  const normalized = raw.replace(/^\uFEFF/, "");
  const emptyMatch = normalized.match(/^---\r?\n---\r?\n?([\s\S]*)$/);
  if (emptyMatch) {
    return { frontmatter: {}, body: emptyMatch[1] ?? "" };
  }
  const match = normalized.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/);
  if (!match) {
    return { frontmatter: {}, body: normalized };
  }
  try {
    const parsed = YAML.parse(match[1] ?? "");
    const fm =
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : {};
    return { frontmatter: fm, body: match[2] ?? "" };
  } catch {
    // Strip the broken frontmatter fence so updateRunNote never emits duplicate delimiters.
    return { frontmatter: {}, body: match[2] ?? "" };
  }
}

export function serializeFrontmatter(
  frontmatter: Record<string, unknown>,
  body: string
): string {
  const yamlText = YAML.stringify(frontmatter).trimEnd();
  return `---\n${yamlText}\n---\n${body.startsWith("\n") ? body : `\n${body}`}`;
}

export function sanitizeSlug(title: string): string {
  return (
    title
      .replace(/[^a-zA-Z0-9\s-]/g, "")
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 48) || "Agent Run"
  );
}

export function todayIsoDate(): string {
  const d = new Date();
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${yyyy}-${mm}-${dd}`;
}

export function toNum(value: unknown, fallback = 0): number {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function toBool(value: unknown, fallback = true): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    if (value.toLowerCase() === "true") return true;
    if (value.toLowerCase() === "false") return false;
  }
  return fallback;
}

export function parseCompoundLessons(
  markdown: string
): ObsidianCompoundLesson[] {
  const lessons: ObsidianCompoundLesson[] = [];
  const seen = new Set<string>();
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
    const lesson = (match[3] ?? "").trim();
    if (!lesson) continue;
    const dedupeKey = `${category.toLowerCase()}::${lesson.toLowerCase()}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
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
