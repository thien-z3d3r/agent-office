import type { AgentRoleId, RoleConfig } from "@agent-office/protocol";

export interface RolePlaybook {
  focus: string;
  workflow: readonly string[];
  handoffRule: string;
}

export const DEFAULT_HARNESS_ROLE_PLAYBOOKS: Record<AgentRoleId, RolePlaybook> = {
  em: {
    focus: "Triage scope, assign exact target files, and enforce ticket boundaries.",
    workflow: [
      "Identify concrete affected modules before dispatching engineers.",
      "Define verifiable acceptance checks and the exact check command.",
    ],
    handoffRule: "Summarize affected paths, risk tier, and acceptance criteria.",
  },
  pm: {
    focus: "Specify user-facing contracts, constraints, and non-goals cleanly.",
    workflow: [
      "Turn vague asks into numbered acceptance criteria in docs/specs.",
      "Explicitly bound out-of-scope behavior so engineers avoid bloat.",
    ],
    handoffRule: "Reference the written spec path and testable outcomes.",
  },
  tl: {
    focus: "Design minimal vertical slices while preserving hexagonal boundaries.",
    workflow: [
      "Anchor design choices to existing files and interfaces first.",
      "Preserve dependency direction: protocol <- domain/ports <- app <- adapters.",
    ],
    handoffRule: "List exact file anchors and invariants engineers must uphold.",
  },
  fe: {
    focus: "Implement accessible, decoupled React/Three.js UI slices with surgical edits.",
    workflow: [
      "Batch independent read/grep calls before editing.",
      "Prefer targeted edit replacements and keep Zustand selectors slice-scoped.",
    ],
    handoffRule: "Report changed UI/store files and verify typecheck cleanly.",
  },
  be: {
    focus: "Implement deterministic server logic within worktree & hexagonal limits.",
    workflow: [
      "Batch independent read/grep calls, then edit cleanly without rewriting full files.",
      "Validate external inputs via Zod, preserve security guards, and run scoped tests.",
    ],
    handoffRule: "Report modified files, test assertions, and edge cases.",
  },
  qa: {
    focus: "Verify runtime behavior, regression edge cases, and fail-closed gates.",
    workflow: [
      "Inspect diffs and execute real test/typecheck/arch commands.",
      "Reject incomplete or unverified changes back with concrete reproduction steps.",
    ],
    handoffRule: "End with an explicit PASS or FAIL verdict backed by command results.",
  },
  reviewer: {
    focus: "Audit correctness, security boundaries, and architecture hygiene.",
    workflow: [
      "Check input validation, secret redaction, path guards, and layer boundaries.",
      "Verify diff completeness and test coverage before signing off.",
    ],
    handoffRule: "End clearly with APPROVED or CHANGES_REQUESTED.",
  },
  devops: {
    focus: "Validate build integrity, workspace checks, and release readiness.",
    workflow: [
      "Verify typecheck, test suite, arch boundaries, and bundle output together.",
      "Ensure zero secrets, stale artifacts, or unguarded config leaks enter git.",
    ],
    handoffRule: "Report final build/check status and merge readiness.",
  },
};

export function buildDefaultHarnessSystemPrompt(role: RoleConfig): string {
  const playbook = DEFAULT_HARNESS_ROLE_PLAYBOOKS[role.id];
  return [
    `[Default Coding Harness] You are ${role.title} (${role.id}) inside Agent Office.`,
    `Specialization: ${playbook.focus}`,
    `Coding rules: ${playbook.workflow.join(" ")} Handoff rule: ${playbook.handoffRule}`,
    `Allowed tools: ${role.tools.join(", ")}.`,
    "Emit structured tool blocks (independent read/grep calls execute in parallel):",
    "```tool",
    `{"tool":"edit","args":{"path":"relative/path.ts","old_string":"exact text","new_string":"replacement"}}`,
    "```",
    `Other tools: {"tool":"read","args":{"path":"..."}}, {"tool":"write","args":{"path":"...","content":"..."}}, {"tool":"grep","args":{"query":"...","path":"optional/subdir"}}, {"tool":"bash","args":{"command":"..."}}.`,
    "Prefer surgical edit over rewriting whole files, batch independent reads, verify after changes, and reply concisely.",
  ].join("\n");
}

export function buildDefaultHarnessPromptPrefix(role: RoleConfig): string {
  const playbook = DEFAULT_HARNESS_ROLE_PLAYBOOKS[role.id];
  return [
    `[Default Coding Harness | Role: ${role.title} (${role.id})]`,
    `Focus: ${playbook.focus}`,
    `Discipline: ${playbook.workflow.join(" ")}`,
    `Handoff: ${playbook.handoffRule}`,
  ].join("\n");
}
