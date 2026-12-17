import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  AgentEvent,
  RoleConfig,
  Ticket,
} from "@agent-office/protocol";
import { SQLiteOfficeStore } from "../src/adapters/sqlite/sqlite-store.ts";
import {
  createScrubbedEnv,
  GitWorktreeAdapter,
  truncateDiffOutput,
} from "../src/adapters/git/git-worktree.ts";
import {
  buildScrubbedJcodeEnv,
  clearJcodeAuthStatusCache,
  defaultLineStreamFactory,
  ensureSlimWorkerJcodeHome,
  JcodeRuntimeAdapter,
  parseJcodeNdjsonLineToEvents,
  probeJcodeAuthStatus,
} from "../src/adapters/runtimes/jcode/index.ts";
import { AiSdkRuntimeAdapter } from "../src/adapters/runtimes/ai-sdk/index.ts";
import { DefaultHarnessRuntimeAdapter } from "../src/adapters/runtimes/default-harness/index.ts";
import { buildDefaultHarnessSystemPrompt } from "../src/adapters/runtimes/default-harness/role-playbooks.ts";
import { runFastWorktreeGrep } from "../src/adapters/runtimes/ai-sdk/worktree-grep.ts";
import {
  ClaudeAgentSdkRuntimeAdapter,
  CodexSdkRuntimeAdapter,
} from "../src/adapters/runtimes/sdk-harnesses.ts";
import { getJcodeToolsFlagForRole } from "../src/domain/roles.ts";
import type { WorkspacePort } from "../src/ports/index.ts";

const rootDir = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../.."
);

const sampleTicket: Ticket = {
  id: "T-77",
  title: "Create hello.txt with 42",
  description: "Write 42 into hello.txt",
  size: "S",
  stage: "InProgress",
  assignee: "be",
  authorRole: "be",
  reviewRounds: 0,
  qaBounces: 0,
  spentUsd: 0,
  comments: [],
  createdAt: 1000,
  updatedAt: 1000,
};

const beRole: RoleConfig = {
  id: "be",
  title: "Backend Engineer",
  zone: "dev_pod_be",
  tint: "#10b981",
  accessory: "coffee_mug",
  tools: ["read", "grep", "write", "apply_patch", "bash"],
  allowCommands: ["git status"],
};

function createMemoryWorkspace(worktreePath: string): WorkspacePort {
  return {
    ensureWorktree: async (ticketId, roleId) => ({
      worktreePath,
      branch: `agent/${roleId}/${ticketId}`,
    }),
    getDiff: async () => "+export const ok = true;",
    mergeBranchToMain: async () => "merged",
    runShellCommand: async () => ({ exitCode: 0, stdout: "ok", stderr: "" }),
  };
}

test("JcodeRuntimeAdapter passes -p antigravity and --tools flags and converts NDJSON stream to AgentEvents", async () => {
  const store = new SQLiteOfficeStore(":memory:");
  let capturedArgs: string[] = [];

  const adapter = new JcodeRuntimeAdapter(
    store,
    "jcode",
    async function* ({ cliArgs }) {
      capturedArgs = cliArgs;
      yield JSON.stringify({ type: "text_delta", delta: "Inspecting repo..." });
      yield JSON.stringify({
        type: "tool_start",
        id: "call-1",
        tool: "write",
        summary: "hello.txt",
      });
      yield JSON.stringify({
        type: "tool_end",
        id: "call-1",
        ok: true,
        preview: "Wrote 42 to hello.txt",
      });
      yield JSON.stringify({
        type: "usage",
        input_tokens: 310,
        output_tokens: 80,
        cache_read_input_tokens: 200,
        cost_usd: 0.002,
      });
    }
  );

  const events: AgentEvent[] = [];
  for await (const ev of adapter.run({
    runId: "r-jcode-1",
    ticket: sampleTicket,
    role: beRole,
    provider: "antigravity",
    runtime: "jcode",
    prompt: "Create hello.txt containing 42",
    worktreePath: "/tmp/wt-test",
    signal: new AbortController().signal,
    requestApproval: async () => true,
  })) {
    events.push(ev);
  }

  assert.ok(capturedArgs.includes("--ndjson"));
  assert.ok(capturedArgs.includes("antigravity"));
  assert.ok(capturedArgs.includes("--tools"));
  assert.ok(events.some((e) => e.t === "agent.text"));
  assert.ok(
    events.some((e) => e.t === "agent.status" && e.status === "writing")
  );
  const usageEv = events.find((e) => e.t === "usage");
  assert.ok(usageEv && usageEv.t === "usage");
  assert.equal(usageEv.provider, "antigravity");
  assert.equal(usageEv.cachedTok, 200);
  assert.equal(events.at(-1)?.t, "agent.status");

  const scrubbed = buildScrubbedJcodeEnv({
    PATH: "/usr/bin",
    ANTHROPIC_API_KEY: "secret",
    OFFICE_MASTER_KEY: "master",
    OFFICE_ACCESS_TOKEN: "token-123",
  });
  assert.equal(scrubbed["ANTHROPIC_API_KEY"], undefined);
  assert.equal(scrubbed["OFFICE_MASTER_KEY"], undefined);
  assert.equal(scrubbed["OFFICE_ACCESS_TOKEN"], undefined);

  const authStatus = await probeJcodeAuthStatus();
  assert.equal(typeof authStatus, "object");
});

test("AiSdkRuntimeAdapter executes ReAct tool loop, enforces command policy approvals, uses configured baseUrl, and fails cleanly on missing key", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "office-aisdk-"));
  const store = new SQLiteOfficeStore(":memory:");
  const workspace = new GitWorktreeAdapter(
    path.join(rootDir, "sandbox-repo"),
    tmpDir
  );

  try {
    const adapterNoKey = new AiSdkRuntimeAdapter(store, workspace);
    const errEvents: AgentEvent[] = [];
    await assert.rejects(async () => {
      for await (const ev of adapterNoKey.run({
        runId: "r-nokey",
        ticket: sampleTicket,
        role: beRole,
        provider: "kimi_code",
        runtime: "ai-sdk",
        prompt: "Test missing key",
        worktreePath: tmpDir,
        signal: new AbortController().signal,
        requestApproval: async () => true,
      })) {
        errEvents.push(ev);
      }
    });
    assert.ok(
      errEvents.some((e) => e.t === "agent.status" && e.status === "error")
    );

    store.setSecret("KIMI_API_KEY", "sk-kimi-test-key");
    let turnCount = 0;
    let approvalAskedFor = "";
    let seenBaseUrl: string | undefined;

    const adapterWithMockModel = new AiSdkRuntimeAdapter(
      store,
      workspace,
      async ({ provider, baseUrl }) => {
        assert.equal(provider, "kimi_code");
        seenBaseUrl = baseUrl;
        turnCount++;
        if (turnCount === 1) {
          return {
            text: "Writing hello.txt and checking node version",
            toolCalls: [
              {
                id: "tc-write",
                tool: "write",
                args: { path: "hello.txt", content: "42" },
              },
              {
                id: "tc-cmd",
                tool: "run_command",
                args: { command: "echo approved-check" },
              },
            ],
            inTok: 120,
            outTok: 60,
            cachedTok: 40,
            costUsd: 0.001,
          };
        }
        return {
          text: "All done!",
          toolCalls: [],
          inTok: 80,
          outTok: 20,
          costUsd: 0.0005,
        };
      },
      10,
      {
        kimi_code: {
          authMode: "api-key",
          envKey: "KIMI_API_KEY",
          baseUrl: "https://custom.kimi.local/v1",
          jcodeProvider: "kimi",
        },
      }
    );

    const runEvents: AgentEvent[] = [];
    for await (const ev of adapterWithMockModel.run({
      runId: "r-kimi-1",
      ticket: sampleTicket,
      role: {
        ...beRole,
        tools: ["write", "run_command"],
      },
      provider: "kimi_code",
      runtime: "ai-sdk",
      prompt: "Create hello.txt with 42",
      worktreePath: tmpDir,
      signal: new AbortController().signal,
      requestApproval: async (req) => {
        approvalAskedFor = req.action;
        return true;
      },
    })) {
      runEvents.push(ev);
    }

    assert.equal(seenBaseUrl, "https://custom.kimi.local/v1");
    assert.equal(fs.readFileSync(path.join(tmpDir, "hello.txt"), "utf8"), "42");
    assert.equal(approvalAskedFor, "echo approved-check");
    assert.ok(
      runEvents.some((e) => e.t === "usage" && e.cachedTok === 40)
    );
    assert.ok(
      runEvents.some((e) => e.t === "agent.status" && e.status === "done")
    );
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("ClaudeAgentSdkRuntimeAdapter and CodexSdkRuntimeAdapter map recorded SDK streams and block denied PreToolUse commands", async () => {
  const claudeAdapter = new ClaudeAgentSdkRuntimeAdapter(async function* () {
    yield { type: "assistant", text: "Checking files via Claude Agent SDK" };
    yield {
      type: "tool_use",
      callId: "c-bad",
      toolName: "Bash",
      input: { command: "rm -rf /" },
    };
    yield {
      type: "tool_use",
      callId: "c-ok",
      toolName: "Read",
      input: { path: "src/math.ts" },
    };
    yield {
      type: "tool_result",
      callId: "c-ok",
      ok: true,
      output: "export function add...",
    };
    yield {
      type: "result",
      subtype: "success",
      inTok: 500,
      outTok: 150,
      total_cost_usd: 0.004,
    };
  });

  const claudeEvents: AgentEvent[] = [];
  for await (const ev of claudeAdapter.run({
    runId: "r-cas",
    ticket: sampleTicket,
    role: beRole,
    provider: "claude",
    runtime: "claude-agent-sdk",
    prompt: "Audit repo",
    worktreePath: "/tmp/wt",
    signal: new AbortController().signal,
    requestApproval: async () => false,
  })) {
    claudeEvents.push(ev);
  }

  assert.ok(
    claudeEvents.some(
      (e) =>
        e.t === "tool.end" &&
        e.callId === "c-bad" &&
        e.ok === false &&
        e.preview?.includes("PreToolUse Blocked")
    )
  );
  assert.ok(
    claudeEvents.some((e) => e.t === "agent.status" && e.status === "done")
  );

  const codexAdapter = new CodexSdkRuntimeAdapter(async function* () {
    yield {
      type: "item.started",
      item: {
        id: "item-1",
        type: "file_change",
        summary: "Editing Component.tsx",
      },
    };
    yield {
      type: "item.completed",
      item: {
        id: "item-1",
        type: "file_change",
        text: "Updated Component.tsx",
        ok: true,
      },
    };
    yield {
      type: "turn.completed",
      turn: { status: "completed" },
      usage: { input_tokens: 450, output_tokens: 200 },
    };
  });

  const codexEvents: AgentEvent[] = [];
  for await (const ev of codexAdapter.run({
    runId: "r-cdx",
    ticket: sampleTicket,
    role: beRole,
    provider: "openai_oauth",
    runtime: "codex-sdk",
    prompt: "Update UI",
    worktreePath: "/tmp/wt",
    signal: new AbortController().signal,
    requestApproval: async () => true,
  })) {
    codexEvents.push(ev);
  }
  assert.ok(
    codexEvents.some((e) => e.t === "agent.status" && e.status === "writing")
  );
  assert.ok(
    codexEvents.some((e) => e.t === "usage" && e.provider === "openai_oauth")
  );
});

test("JcodeRuntimeAdapter scrubs unrelated secrets and passes -m model; AiSdkRuntimeAdapter rejects OAuth providers", async () => {
  const store = new SQLiteOfficeStore(":memory:");
  store.setSecret("ANTHROPIC_API_KEY", "sk-ant-secret");
  store.setSecret("KIMI_API_KEY", "sk-kimi-secret");
  store.setSecret("OPENAI_API_KEY", "sk-openai-secret");

  const prevGemini = process.env["GEMINI_API_KEY"];
  const prevMaster = process.env["OFFICE_MASTER_KEY"];
  const prevAccess = process.env["OFFICE_ACCESS_TOKEN"];
  process.env["GEMINI_API_KEY"] = "leaked-env-gemini";
  process.env["OFFICE_MASTER_KEY"] = "leaked-master";
  process.env["OFFICE_ACCESS_TOKEN"] = "leaked-access";

  try {
    let capturedArgs: string[] = [];
    let capturedEnv: NodeJS.ProcessEnv = {};

    const adapter = new JcodeRuntimeAdapter(
      store,
      "jcode",
      async function* ({ cliArgs, env }) {
        capturedArgs = cliArgs;
        capturedEnv = env;
        yield JSON.stringify({ type: "text", delta: "ok" });
      }
    );

    for await (const _ev of adapter.run({
      runId: "r-oauth",
      ticket: sampleTicket,
      role: beRole,
      provider: "antigravity",
      runtime: "jcode",
      model: "gemini-2.5-pro",
      prompt: "Check OAuth isolation",
      worktreePath: "/tmp/wt",
      signal: new AbortController().signal,
      requestApproval: async () => true,
    })) {
      void _ev;
    }
    assert.ok(capturedArgs.includes("-m"));
    assert.ok(capturedArgs.includes("gemini-2.5-pro"));
    assert.equal(capturedEnv["ANTHROPIC_API_KEY"], undefined);
    assert.equal(capturedEnv["KIMI_API_KEY"], undefined);
    assert.equal(capturedEnv["OPENAI_API_KEY"], undefined);
    assert.equal(capturedEnv["GEMINI_API_KEY"], undefined);
    assert.equal(capturedEnv["OFFICE_MASTER_KEY"], undefined);
    assert.equal(capturedEnv["OFFICE_ACCESS_TOKEN"], undefined);

    for await (const _ev of adapter.run({
      runId: "r-kimi-jcode",
      ticket: sampleTicket,
      role: beRole,
      provider: "kimi_code",
      runtime: "jcode",
      prompt: "Check single API key isolation",
      worktreePath: "/tmp/wt",
      signal: new AbortController().signal,
      requestApproval: async () => true,
    })) {
      void _ev;
    }
    assert.equal(capturedEnv["KIMI_API_KEY"], "sk-kimi-secret");
    assert.equal(capturedEnv["ANTHROPIC_API_KEY"], undefined);
    assert.equal(capturedEnv["OPENAI_API_KEY"], undefined);
    assert.equal(capturedEnv["GEMINI_API_KEY"], undefined);

    const aiSdk = new AiSdkRuntimeAdapter(
      store,
      createMemoryWorkspace("/tmp/wt")
    );
    await assert.rejects(async () => {
      for await (const _ev of aiSdk.run({
        runId: "r-invalid-oauth",
        ticket: sampleTicket,
        role: beRole,
        provider: "antigravity",
        runtime: "ai-sdk",
        prompt: "Should fail",
        worktreePath: "/tmp/wt",
        signal: new AbortController().signal,
        requestApproval: async () => true,
      })) {
        void _ev;
      }
    }, /jcode OAuth/);
  } finally {
    if (prevGemini === undefined) delete process.env["GEMINI_API_KEY"];
    else process.env["GEMINI_API_KEY"] = prevGemini;
    if (prevMaster === undefined) delete process.env["OFFICE_MASTER_KEY"];
    else process.env["OFFICE_MASTER_KEY"] = prevMaster;
    if (prevAccess === undefined) delete process.env["OFFICE_ACCESS_TOKEN"];
    else process.env["OFFICE_ACCESS_TOKEN"] = prevAccess;
    store.close();
  }
});

test("defaultLineStreamFactory drains >64 KiB stderr without pipe deadlock and probeJcodeAuthStatus caches results", async () => {
  const lines: string[] = [];
  const script = [
    "process.stderr.write('e'.repeat(90000));",
    "process.stdout.write(JSON.stringify({ type: 'text', delta: 'ok1' }) + '\\n');",
    "process.stdout.write(JSON.stringify({ type: 'text', delta: 'ok2' }) + '\\n');",
  ].join("");

  for await (const line of defaultLineStreamFactory({
    binary: process.execPath,
    cliArgs: ["-e", script],
    cwd: os.tmpdir(),
    env: process.env,
    signal: new AbortController().signal,
  })) {
    lines.push(line);
  }
  assert.equal(lines.length, 2);

  clearJcodeAuthStatusCache();
  const first = await probeJcodeAuthStatus();
  const second = await probeJcodeAuthStatus();
  assert.equal(first, second);
});

test("Task-completion performance: slim worker JCODE_HOME, role tool flags, NDJSON filtering, and fast post-done exit", async () => {
  const beTools = getJcodeToolsFlagForRole("be", beRole).split(",");
  assert.ok(beTools.includes("edit"));
  assert.ok(beTools.includes("agentgrep"));
  assert.ok(beTools.includes("batch"));
  assert.ok(beTools.includes("write"));
  assert.ok(beTools.includes("bash"));

  const reviewerTools = getJcodeToolsFlagForRole("reviewer", {
    ...beRole,
    id: "reviewer",
    tools: ["read", "grep", "git.diff", "git.log", "review.submit"],
  }).split(",");
  assert.ok(reviewerTools.includes("read"));
  assert.ok(reviewerTools.includes("agentgrep"));
  assert.ok(reviewerTools.includes("batch"));
  assert.equal(reviewerTools.includes("write"), false);
  assert.equal(reviewerTools.includes("edit"), false);
  assert.equal(reviewerTools.includes("bash"), false);

  const ctx = {
    agentId: "be" as const,
    runId: "r-perf-1",
    ticketId: "T-PERF",
    provider: "antigravity" as const,
    zone: "dev_pod_be",
  };
  const streamState = { streamedText: false };
  assert.deepEqual(
    parseJcodeNdjsonLineToEvents(
      JSON.stringify({
        type: "tool_input",
        delta: '{"file_path":"src/math.ts"}',
      }),
      ctx,
      streamState
    ),
    []
  );
  assert.deepEqual(
    parseJcodeNdjsonLineToEvents(
      JSON.stringify({ type: "tokens", input: 1800, output: 12 }),
      ctx,
      streamState
    ),
    []
  );
  const deltaEvents = parseJcodeNdjsonLineToEvents(
    JSON.stringify({ type: "text_delta", text: "Done." }),
    ctx,
    streamState
  );
  assert.equal(deltaEvents.length, 1);
  assert.equal(deltaEvents[0]?.t, "agent.text");

  const toolDoneEvents = parseJcodeNdjsonLineToEvents(
    JSON.stringify({
      type: "tool_done",
      id: "call-42",
      name: "edit",
      error: null,
      output: "Edited src/math.ts",
    }),
    ctx,
    streamState
  );
  assert.equal(toolDoneEvents.length, 1);
  assert.equal(toolDoneEvents[0]?.t, "tool.end");
  if (toolDoneEvents[0]?.t === "tool.end") {
    assert.equal(toolDoneEvents[0].ok, true);
    assert.equal(toolDoneEvents[0].callId, "call-42");
  }

  const doneEvents = parseJcodeNdjsonLineToEvents(
    JSON.stringify({
      type: "done",
      text: "Done.",
      usage: { input_tokens: 1850, output_tokens: 45, cached_tokens: 1200 },
    }),
    ctx,
    streamState
  );
  assert.equal(doneEvents.length, 1);
  assert.equal(doneEvents[0]?.t, "usage");
  if (doneEvents[0]?.t === "usage") {
    assert.equal(doneEvents[0].inTok, 1850);
    assert.equal(doneEvents[0].outTok, 45);
    assert.equal(doneEvents[0].cachedTok, 1200);
  }

  const t0 = Date.now();
  const lines: string[] = [];
  for await (const line of defaultLineStreamFactory({
    binary: process.execPath,
    cliArgs: [
      "-e",
      'console.log(JSON.stringify({type:"done",text:"ok",usage:{input_tokens:10,output_tokens:2}})); setTimeout(() => {}, 5000);',
    ],
    cwd: process.cwd(),
    env: process.env,
    signal: new AbortController().signal,
  })) {
    lines.push(line);
  }
  const elapsed = Date.now() - t0;
  assert.equal(lines.length, 1);
  assert.ok(elapsed < 1500, `Expected fast exit after done, took ${elapsed}ms`);

  const tmpHomeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ao-slim-home-"));
  const fakeSrc = path.join(tmpHomeRoot, "src");
  const fakeDst = path.join(tmpHomeRoot, "dst");
  fs.mkdirSync(fakeSrc, { recursive: true });
  fs.writeFileSync(
    path.join(fakeSrc, "antigravity_oauth.json"),
    '{"token":"secret"}'
  );
  fs.writeFileSync(
    path.join(fakeSrc, "mcp.json"),
    '{"mcpServers":{"slow":{}}}'
  );
  fs.writeFileSync(path.join(fakeSrc, "prompt-overlay.md"), "HUGE OVERLAY");
  try {
    const slimDir = ensureSlimWorkerJcodeHome(fakeSrc, fakeDst);
    assert.equal(slimDir, fakeDst);
    const dstOauthPath = path.join(fakeDst, "antigravity_oauth.json");
    assert.equal(fs.existsSync(dstOauthPath), true);
    assert.equal(
      fs.readFileSync(dstOauthPath, "utf8"),
      '{"token":"secret"}'
    );
    assert.equal(
      fs.readFileSync(path.join(fakeDst, "mcp.json"), "utf8").trim(),
      '{"mcpServers":{}}'
    );
    assert.equal(fs.existsSync(path.join(fakeDst, "prompt-overlay.md")), false);
    assert.ok(
      fs
        .readFileSync(path.join(fakeDst, "config.toml"), "utf8")
        .includes("prevent_sleep_while_streaming = false")
    );
  } finally {
    fs.rmSync(tmpHomeRoot, { recursive: true, force: true });
  }
});

test("GitWorktreeAdapter shares worktree, enforces standalone git repo guard, avoids index mutation in getDiff, and caps oversized diffs", async () => {
  const scrubbed = createScrubbedEnv({
    PATH: "/usr/bin",
    ANTHROPIC_API_KEY: "sk-ant-secret",
    OPENAI_API_KEY: "sk-proj-secret",
    KIMI_API_KEY: "sk-kimi-secret",
    GEMINI_API_KEY: "AIza-secret",
    OFFICE_MASTER_KEY: "master-secret",
    OFFICE_ACCESS_TOKEN: "token-secret",
  });
  assert.equal(scrubbed["ANTHROPIC_API_KEY"], undefined);
  assert.equal(scrubbed["OFFICE_ACCESS_TOKEN"], undefined);

  const manyLines = Array.from({ length: 400 }, (_, i) => `+line ${i}`).join(
    "\n"
  );
  const cappedLines = truncateDiffOutput(manyLines);
  assert.ok(cappedLines.endsWith("\n... [diff truncated]"));
  assert.ok(cappedLines.split("\n").length <= 302);

  const wideLine = "a".repeat(20_000);
  const cappedBytes = truncateDiffOutput(wideLine, 16_384, 300);
  assert.ok(cappedBytes.endsWith("\n... [diff truncated]"));
  assert.ok(Buffer.byteLength(cappedBytes, "utf8") <= 16_384);

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ao-shared-wt-"));
  const repoDir = path.join(tmpRoot, "repo");
  const nestedDir = path.join(repoDir, "nested-seed");
  const wtDir = path.join(tmpRoot, "wt");
  fs.mkdirSync(path.join(repoDir, "src"), { recursive: true });
  fs.mkdirSync(nestedDir, { recursive: true });
  fs.writeFileSync(
    path.join(repoDir, "src/math.ts"),
    "export const add = (a: number, b: number) => a + b;\n"
  );
  fs.writeFileSync(
    path.join(repoDir, "package.json"),
    JSON.stringify({ name: "demo", scripts: { test: "node --test" } })
  );
  execFileSync("git", ["init", "-b", "main"], {
    cwd: repoDir,
    stdio: "ignore",
  });
  execFileSync("git", ["config", "user.email", "test@local"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
  execFileSync("git", ["add", "."], { cwd: repoDir });
  execFileSync("git", ["commit", "-m", "init"], {
    cwd: repoDir,
    stdio: "ignore",
  });

  try {
    const nestedGuard = new GitWorktreeAdapter(nestedDir, wtDir);
    await assert.rejects(
      () => nestedGuard.ensureWorktree("T-BAD", "be"),
      /nested inside parent git repo/
    );

    const adapter = new GitWorktreeAdapter(repoDir, wtDir);
    const pmWt = await adapter.ensureWorktree("T-42", "pm");
    const beWt = await adapter.ensureWorktree("T-42", "be");
    const qaWt = await adapter.ensureWorktree("T-42", "qa");
    assert.equal(pmWt.worktreePath, beWt.worktreePath);
    assert.equal(beWt.worktreePath, qaWt.worktreePath);
    assert.equal(beWt.branch, "agent/T-42");

    fs.appendFileSync(
      path.join(beWt.worktreePath, "src/math.ts"),
      "export const sub = (a: number, b: number) => a - b;\n"
    );
    fs.writeFileSync(
      path.join(beWt.worktreePath, "src/new-helper.ts"),
      "export const mul = (a: number, b: number) => a * b;\n"
    );

    const diff = await adapter.getDiff(beWt.worktreePath);
    assert.ok(diff.includes("export const sub"));
    assert.ok(diff.includes("src/new-helper.ts"));
    assert.ok(diff.includes("export const mul"));

    const statusAfterDiff = execFileSync("git", ["status", "--short"], {
      cwd: beWt.worktreePath,
      encoding: "utf8",
    });
    assert.ok(statusAfterDiff.includes("?? src/new-helper.ts"));

    const summary = await adapter.getWorkspaceSummary(
      qaWt.worktreePath,
      "Update src/math.ts to add sub"
    );
    assert.ok(summary.files.includes("src/math.ts"));
    assert.equal(summary.scripts["test"], "node --test");
    assert.ok(summary.statusShort.some((line) => line.includes("src/math.ts")));
    assert.equal(summary.referencedFiles?.length, 1);
    assert.equal(summary.referencedFiles?.[0]?.path, "src/math.ts");
    assert.ok(summary.referencedFiles?.[0]?.content.includes("sub"));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("AiSdkRuntimeAdapter supports surgical edit, async grep, and parallel read/grep batching within worktree", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ao-aisdk-edit-"));
  fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(tmpDir, "src/calc.ts"),
    "export function add(a: number, b: number) {\n  return a + b;\n}\n"
  );
  fs.writeFileSync(path.join(tmpDir, "src/const.ts"), "export const PI = 3.14;\n");
  const store = new SQLiteOfficeStore(":memory:");
  store.setSecret("KIMI_API_KEY", "sk-kimi-edit");
  const workspace = createMemoryWorkspace(tmpDir);

  let turn = 0;
  const adapter = new AiSdkRuntimeAdapter(
    store,
    workspace,
    async ({ messages }) => {
      turn++;
      if (turn === 1) {
        return {
          text: "Searching, reading, and editing src/calc.ts",
          toolCalls: [
            { id: "c-grep", tool: "grep", args: { query: "return a + b" } },
            { id: "c-read", tool: "read", args: { path: "src/const.ts" } },
            {
              id: "c-edit",
              tool: "edit",
              args: {
                path: "src/calc.ts",
                old_string: "return a + b;\n}",
                new_string:
                  "return a + b;\n}\nexport function mul(a: number, b: number) { return a * b; }",
              },
            },
          ],
          inTok: 100,
          outTok: 50,
          costUsd: 0.001,
        };
      }
      const lastObs = messages.at(-1)?.content ?? "";
      assert.ok(lastObs.includes("src/calc.ts:2"));
      assert.ok(lastObs.includes("export const PI = 3.14;"));
      assert.ok(lastObs.includes("Edited src/calc.ts successfully."));
      return {
        text: "Done",
        toolCalls: [],
        inTok: 80,
        outTok: 10,
        costUsd: 0.0005,
      };
    }
  );

  try {
    for await (const _ev of adapter.run({
      runId: "r-edit-1",
      ticket: sampleTicket,
      role: beRole,
      provider: "kimi_code",
      runtime: "ai-sdk",
      prompt: "Add mul to src/calc.ts",
      worktreePath: tmpDir,
      signal: new AbortController().signal,
      requestApproval: async () => true,
    })) {
      void _ev;
    }
    const updated = fs.readFileSync(path.join(tmpDir, "src/calc.ts"), "utf8");
    assert.ok(updated.includes("export function mul"));
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("runFastWorktreeGrep searches a single target file path and rejects path escapes", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ao-grep-file-"));
  fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });
  fs.writeFileSync(
    path.join(tmpDir, "src/target.ts"),
    "export const ALPHA = 1;\nexport const NEEDLE = 'found-me';\n"
  );
  try {
    const res = await runFastWorktreeGrep(tmpDir, "NEEDLE", "src/target.ts");
    assert.ok(res.includes("src/target.ts:2: export const NEEDLE = 'found-me';"));

    const escaped = await runFastWorktreeGrep(tmpDir, "root", "../../etc/passwd");
    assert.match(escaped, /Escaped worktree/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("GitWorktreeAdapter defers worktreesDir creation until ensureWorktree and skips untracked symlinks in getDiff", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ao-git-symlink-"));
  const repoDir = path.join(tmpRoot, "repo");
  const worktreesDir = path.join(tmpRoot, "nested-worktrees");
  const outsideFile = path.join(tmpRoot, "outside-secret.txt");
  fs.mkdirSync(repoDir, { recursive: true });
  fs.writeFileSync(outsideFile, "TOP_SECRET_OUTSIDE_CONTENT\n", "utf8");

  execFileSync("git", ["init", "-b", "main"], { cwd: repoDir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repoDir });
  execFileSync("git", ["config", "user.name", "Test"], { cwd: repoDir });
  fs.writeFileSync(path.join(repoDir, "README.md"), "hello\n", "utf8");
  execFileSync("git", ["add", "README.md"], { cwd: repoDir });
  execFileSync("git", ["commit", "-m", "init"], { cwd: repoDir });

  try {
    const adapter = new GitWorktreeAdapter(repoDir, worktreesDir);
    assert.equal(
      fs.existsSync(worktreesDir),
      false,
      "Constructor must not eagerly create empty worktrees directory"
    );

    const { worktreePath } = await adapter.ensureWorktree("T-SYM", "be");
    assert.equal(fs.existsSync(worktreesDir), true);

    const outsideSubdir = path.join(tmpRoot, "outside-dir");
    fs.mkdirSync(outsideSubdir, { recursive: true });
    fs.writeFileSync(path.join(outsideSubdir, "secret.txt"), "OUTSIDE_DIR_SECRET\n", "utf8");
    let createdFileSymlink = false;
    try {
      fs.symlinkSync(outsideFile, path.join(worktreePath, "leak-link.txt"));
      createdFileSymlink = true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EPERM") throw err;
    }
    fs.symlinkSync(
      outsideSubdir,
      path.join(worktreePath, "leak-dir"),
      process.platform === "win32" ? "junction" : "dir"
    );
    fs.writeFileSync(path.join(worktreePath, "normal.txt"), "safe-file\n", "utf8");

    const diff = await adapter.getDiff(worktreePath);
    if (createdFileSymlink) {
      assert.equal(
        diff.includes("TOP_SECRET_OUTSIDE_CONTENT"),
        false,
        "getDiff must never dereference untracked symlinks outside worktree"
      );
    }
    assert.equal(diff.includes("OUTSIDE_DIR_SECRET"), false);
    assert.ok(diff.includes("safe-file"));

    const missingRes = await adapter.runShellCommand(
      path.join(tmpRoot, "does-not-exist"),
      "echo should-not-run"
    );
    assert.equal(missingRes.exitCode, 1);
    assert.match(missingRes.stderr, /does not exist/i);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});


test("getJcodeToolsFlagForRole does not grant unconfigured read access and ai-sdk + grep block symlink/junction escapes", async () => {
  const emTools = getJcodeToolsFlagForRole("em", {
    ...beRole,
    id: "em",
    tools: ["board.triage", "board.assign", "ask_agent"],
  });
  assert.equal(emTools, "");

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ao-junction-esc-"));
  const wtDir = path.join(tmpRoot, "wt");
  const outsideDir = path.join(tmpRoot, "outside");
  fs.mkdirSync(wtDir, { recursive: true });
  fs.mkdirSync(outsideDir, { recursive: true });
  fs.writeFileSync(path.join(outsideDir, "secret.txt"), "OUTSIDE_SECRET\n", "utf8");
  fs.symlinkSync(
    outsideDir,
    path.join(wtDir, "escape-dir"),
    process.platform === "win32" ? "junction" : "dir"
  );

  const grepRes = await runFastWorktreeGrep(wtDir, "OUTSIDE_SECRET", "escape-dir");
  assert.match(grepRes, /Escaped worktree/);

  const store = new SQLiteOfficeStore(":memory:");
  store.setSecret("KIMI_API_KEY", "sk-kimi-sec");
  const workspace = createMemoryWorkspace(wtDir);
  let turn = 0;
  let observed = "";
  const adapter = new AiSdkRuntimeAdapter(store, workspace, async ({ messages }) => {
    turn++;
    if (turn === 1) {
      return {
        text: "Trying escape",
        toolCalls: [
          { id: "c1", tool: "read", args: { path: "escape-dir/secret.txt" } },
          { id: "c2", tool: "write", args: { path: "escape-dir/pwn.txt", content: "pwn" } },
        ],
        inTok: 10,
        outTok: 10,
        costUsd: 0.001,
      };
    }
    observed = messages.at(-1)?.content ?? "";
    return { text: "Done", toolCalls: [], inTok: 10, outTok: 5, costUsd: 0.001 };
  });

  try {
    for await (const _ev of adapter.run({
      runId: "r-esc",
      ticket: sampleTicket,
      role: beRole,
      provider: "kimi_code",
      runtime: "ai-sdk",
      prompt: "Check security",
      worktreePath: wtDir,
      signal: new AbortController().signal,
      requestApproval: async () => true,
    })) {
      void _ev;
    }
    assert.ok(!observed.includes("OUTSIDE_SECRET"));
    assert.equal(fs.existsSync(path.join(outsideDir, "pwn.txt")), false);
  } finally {
    store.close();
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("Task 5 runtime hardening: tool-parser handles inner code fences, provider-invokers enforce SSRF + capability dispatch + retries + pricing, and jcode handles stream errors & UTF-8 splits", async () => {
  const { parseStructuredToolBlocks } = await import(
    "../src/adapters/runtimes/ai-sdk/tool-parser.ts"
  );
  const { defaultProviderInvoker } = await import(
    "../src/adapters/runtimes/ai-sdk/provider-invokers.ts"
  );

  // Embedded ```ts fence inside JSON string content must not truncate the ```tool block.
  const fencedMd = [
    "Writing docs now:",
    "```tool",
    JSON.stringify({
      tool: "write",
      args: {
        path: "GUIDE.md",
        content: "# Guide\n\n```ts\nconst x = 1;\n```\nDone.",
      },
    }),
    "```",
  ].join("\n");
  const parsedBlocks = parseStructuredToolBlocks(fencedMd);
  assert.equal(parsedBlocks.length, 1);
  assert.equal(parsedBlocks[0]?.tool, "write");
  assert.ok(parsedBlocks[0]?.args["content"]?.includes("```ts"));

  // SSRF baseUrl validation in defaultProviderInvoker
  await assert.rejects(
    () =>
      defaultProviderInvoker({
        provider: "openai_api",
        apiKey: "sk-test",
        model: "gpt-4o",
        baseUrl: "http://169.254.169.254/v1",
        systemPrompt: "sys",
        messages: [{ role: "user", content: "hi" }],
        signal: new AbortController().signal,
      }),
    /https:\/\/|private|loopback/i
  );

  // Gemini uses x-goog-api-key header + systemInstruction + multi-turn contents + pricing
  const origFetch = globalThis.fetch;
  try {
    let seenUrl = "";
    let seenHeaders: Record<string, string> = {};
    let seenBody: Record<string, unknown> = {};
    globalThis.fetch = (async (input, init) => {
      seenUrl = String(input);
      seenHeaders = Object.fromEntries(new Headers(init?.headers).entries());
      seenBody = JSON.parse(String(init?.body ?? "{}"));
      return new Response(
        JSON.stringify({
          candidates: [{ content: { parts: [{ text: "ok-gem" }] } }],
          usageMetadata: {
            promptTokenCount: 1000,
            candidatesTokenCount: 500,
            cachedContentTokenCount: 200,
          },
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const gemRes = await defaultProviderInvoker({
      provider: "gemini",
      apiKey: "AIza-secret",
      model: "gemini-2.5-pro",
      systemPrompt: "Be strict",
      messages: [
        { role: "user", content: "q1" },
        { role: "assistant", content: "a1" },
        { role: "user", content: "q2" },
      ],
      pricing: { inputPer1M: 1.25, outputPer1M: 10, cachedInputPer1M: 0.31 },
      signal: new AbortController().signal,
    });
    assert.equal(seenUrl.includes("key="), false);
    assert.equal(seenHeaders["x-goog-api-key"], "AIza-secret");
    assert.ok(seenBody["systemInstruction"]);
    assert.equal((seenBody["contents"] as Array<{ role: string }>).length, 3);
    assert.equal((seenBody["contents"] as Array<{ role: string }>)[1]?.role, "model");
    assert.equal(gemRes.inTok, 1000);

    // OpenAI o3/gpt-5 capability dispatch + 429 retry + /responses mode
    let openaiAttempts = 0;
    let openaiBodies: Array<{ url: string; body: Record<string, unknown> }> = [];
    globalThis.fetch = (async (input, init) => {
      openaiAttempts++;
      const urlStr = String(input);
      const parsedBody = JSON.parse(String(init?.body ?? "{}"));
      openaiBodies.push({ url: urlStr, body: parsedBody });
      if (openaiAttempts === 1) {
        return new Response("rate limited", {
          status: 429,
          headers: { "retry-after": "0" },
        });
      }
      if (urlStr.endsWith("/responses")) {
        return new Response(
          JSON.stringify({
            output_text: "ok-responses",
            usage: { input_tokens: 100, output_tokens: 50 },
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "ok-chat" } }],
          usage: { prompt_tokens: 100, completion_tokens: 50 },
        }),
        { status: 200 }
      );
    }) as typeof fetch;

    const chatRes = await defaultProviderInvoker({
      provider: "openai_api",
      apiKey: "sk-test",
      model: "o3",
      capabilities: {
        tools: true,
        reasoning: true,
        vision: false,
        promptCaching: true,
        streaming: true,
        apiStyle: "openai-chat",
      },
      systemPrompt: "Reason deeply",
      messages: [{ role: "user", content: "solve" }],
      signal: new AbortController().signal,
    });
    assert.equal(chatRes.text, "ok-chat");
    assert.equal(openaiAttempts, 2);
    assert.equal("max_tokens" in openaiBodies[1]!.body, false);
    assert.equal("temperature" in openaiBodies[1]!.body, false);
    assert.ok("max_completion_tokens" in openaiBodies[1]!.body);

    const respRes = await defaultProviderInvoker({
      provider: "openai_api",
      apiKey: "sk-test",
      model: "gpt-5.3-codex",
      capabilities: {
        tools: true,
        reasoning: true,
        vision: true,
        promptCaching: true,
        streaming: true,
        apiStyle: "openai-responses",
      },
      systemPrompt: "Code",
      messages: [{ role: "user", content: "write" }],
      signal: new AbortController().signal,
    });
    assert.equal(respRes.text, "ok-responses");
    assert.ok(openaiBodies.at(-1)!.url.endsWith("/responses"));

    // 404 model_not_found sets isModelNotFound and invokes onModelError hook in AiSdkRuntimeAdapter
    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ error: { code: "model_not_found", message: "No such model" } }),
        { status: 404 }
      )) as typeof fetch;

    const store = new SQLiteOfficeStore(":memory:");
    store.setSecret("OPENAI_API_KEY", "sk-oai");
    let reportedDriftModel = "";
    const wtTmp = fs.mkdtempSync(path.join(os.tmpdir(), "ao-aisdk-drift-"));
    try {
      const aiAdapter = new AiSdkRuntimeAdapter(
        store,
        createMemoryWorkspace(wtTmp),
        defaultProviderInvoker,
        3,
        undefined,
        {
          onModelError: (_provider, modelId) => {
            reportedDriftModel = modelId;
          },
          resolveModelEntry: (_provider, spec) =>
            spec === "auto:reasoning"
              ? {
                  id: "o3-live",
                  label: "o3 Live",
                  tier: "reasoning",
                  capabilitySummary: "test",
                  source: "live",
                  available: true,
                }
              : undefined,
        }
      );

      await assert.rejects(async () => {
        for await (const _ev of aiAdapter.run({
          runId: "r-drift",
          ticket: sampleTicket,
          role: beRole,
          provider: "openai_api",
          runtime: "ai-sdk",
          model: "auto:reasoning",
          prompt: "hello",
          worktreePath: wtTmp,
          signal: new AbortController().signal,
          requestApproval: async () => true,
        })) {
          void _ev;
        }
      });
      assert.equal(reportedDriftModel, "o3-live");
    } finally {
      store.close();
      fs.rmSync(wtTmp, { recursive: true, force: true });
    }
  } finally {
    globalThis.fetch = origFetch;
  }

  // parseJcodeNdjsonLineToEvents serializes object tool input cleanly (no [object Object])
  const objToolEvents = parseJcodeNdjsonLineToEvents(
    JSON.stringify({
      type: "tool_start",
      tool: "bash",
      call_id: "c-obj",
      input: { command: "npm test" },
    }),
    {
      agentId: "be",
      runId: "r-ndjson",
      ticketId: "T-1",
      provider: "antigravity",
      zone: "engineering",
    }
  );
  assert.equal(objToolEvents[0]?.t, "tool.start");
  if (objToolEvents[0]?.t === "tool.start") {
    assert.equal(objToolEvents[0].summary.includes("[object Object]"), false);
    assert.equal(objToolEvents[0].summary.includes("npm test"), true);
  }

  // JcodeRuntimeAdapter rejects when NDJSON emits { type: "error" } instead of completing as done
  const storeErr = new SQLiteOfficeStore(":memory:");
  const jcodeErrAdapter = new JcodeRuntimeAdapter(
    storeErr,
    "jcode",
    async function* () {
      yield JSON.stringify({ type: "error", message: "Upstream model overloaded" });
    }
  );
  const errEvents: AgentEvent[] = [];
  await assert.rejects(async () => {
    for await (const ev of jcodeErrAdapter.run({
      runId: "r-jcode-err",
      ticket: sampleTicket,
      role: beRole,
      provider: "antigravity",
      runtime: "jcode",
      prompt: "Run",
      worktreePath: process.cwd(),
      signal: new AbortController().signal,
      requestApproval: async () => false,
    })) {
      errEvents.push(ev);
    }
  }, /Upstream model overloaded/);
  assert.equal(errEvents.some((e) => e.t === "agent.status" && e.status === "done"), false);
  storeErr.close();

  // defaultLineStreamFactory preserves split multi-byte UTF-8 sequences without U+FFFD
  const utfChunks: string[] = [];
  for await (const line of defaultLineStreamFactory({
    binary: process.execPath,
    cliArgs: [
      "-e",
      'const b = Buffer.from(JSON.stringify({ type: "text", delta: "héllo 🚀" }) + "\\n", "utf8"); process.stdout.write(b.subarray(0, 29)); setTimeout(() => process.stdout.end(b.subarray(29)), 20);',
    ],
    cwd: process.cwd(),
    env: process.env,
    signal: new AbortController().signal,
  })) {
    utfChunks.push(line);
  }
  assert.equal(utfChunks.join("").includes("\uFFFD"), false);
  assert.ok(utfChunks.join("").includes("🚀"));
});

test("createOfficeSystem forwards runtimeHooks and resolveCatalogModelEntry resolves auto:<tier> aliases with curated fallback", async () => {
  const { createOfficeSystem, resolveCatalogModelEntry } = await import(
    "../src/index.ts"
  );

  const liveEntry = resolveCatalogModelEntry("claude", "auto:coding", [
    {
      id: "claude-sonnet-4-6-live",
      label: "Sonnet 4.6",
      tier: "coding",
      capabilitySummary: "coding",
      source: "live",
      available: true,
    },
  ]);
  assert.equal(liveEntry?.id, "claude-sonnet-4-6-live");

  const curatedFallback = resolveCatalogModelEntry("claude", "auto:fast");
  assert.ok(curatedFallback?.id.includes("haiku"));

  let errorHookCalled = false;
  const sys = createOfficeSystem({
    dbPath: ":memory:",
    runtimeHooks: {
      resolveModelEntry: (_p, spec) => ({
        id: spec === "auto:coding" ? "resolved-hook-model" : spec,
        label: "Hook",
        tier: "coding",
        capabilitySummary: "hook",
        source: "live",
        available: true,
      }),
      onModelError: () => {
        errorHookCalled = true;
      },
    },
  });
  try {
    sys.store.setSecret("OPENAI_API_KEY", "sk-test-hook");
    const aiSdk = sys.runtimes.get("ai-sdk") as unknown as {
      options?: {
        resolveModelEntry?: (p: string, s: string) => { id: string } | undefined;
        onModelError?: (p: string, m: string) => void;
      };
    };
    assert.equal(
      aiSdk.options?.resolveModelEntry?.("openai_api", "auto:coding")?.id,
      "resolved-hook-model"
    );
    aiSdk.options?.onModelError?.("openai_api", "resolved-hook-model");
    assert.equal(errorHookCalled, true);
  } finally {
    sys.store.close();
  }
});

test("DefaultHarnessRuntimeAdapter injects coding playbooks per role and StageRunner honors roleRuntimes overrides", async () => {
  const store = new SQLiteOfficeStore(":memory:");
  store.setSecret("ANTIGRAVITY_OAUTH_TOKEN", "ag-oauth-tok");
  let capturedSystem = "";
  let jcodePromptSeen = "";

  const directAdapter = new AiSdkRuntimeAdapter(
    store,
    {
      ensureWorktree: async () => ({ worktreePath: process.cwd(), branch: "main" }),
      getDiff: async () => "",
      mergeBranchToMain: async () => "merged",
      runShellCommand: async () => ({ exitCode: 0, stdout: "", stderr: "" }),
    },
    async (args) => {
      capturedSystem = args.systemPrompt;
      return { text: "implemented", inTok: 10, outTok: 5, costUsd: 0.001 };
    },
    2,
    undefined,
    {
      systemPromptBuilder: buildDefaultHarnessSystemPrompt,
      runtimeKindForValidation: "default-harness",
    }
  );
  const jcodeAdapter = new JcodeRuntimeAdapter(
    store,
    "jcode",
    ({ cliArgs }) => {
      jcodePromptSeen = cliArgs[cliArgs.length - 1] ?? "";
      return (async function* () {
        yield JSON.stringify({ type: "done" });
      })();
    }
  );

  const harness = new DefaultHarnessRuntimeAdapter({
    directAdapter,
    jcodeAdapter,
  });

  const beRole: RoleConfig = {
    id: "be",
    title: "Backend Engineer",
    zone: "dev_pod_be",
    tint: "#10b981",
    accessory: "coffee_mug",
    tools: ["read", "edit", "bash"],
    allowCommands: ["npm test"],
  };
  const ticket: Ticket = {
    id: "T-DH",
    title: "Harness check",
    description: "Verify role playbook",
    size: "S",
    stage: "InProgress",
    assignee: "be",
    authorRole: "be",
    reviewRounds: 0,
    qaBounces: 0,
    spentUsd: 0,
    comments: [],
    createdAt: 1,
    updatedAt: 1,
  };

  const directEvents: AgentEvent[] = [];
  for await (const ev of harness.run({
    runId: "r-dh-1",
    ticket,
    role: beRole,
    provider: "antigravity_oauth",
    model: "gemini-2.5-pro",
    prompt: "Implement feature",
    worktreePath: process.cwd(),
    signal: new AbortController().signal,
    requestApproval: async () => true,
  })) {
    directEvents.push(ev);
  }
  assert.ok(capturedSystem.includes("[Default Coding Harness]"));
  assert.ok(capturedSystem.includes("worktree & hexagonal limits"));
  assert.ok(directEvents.some((e) => e.t === "agent.status" && e.status === "done"));

  for await (const _ev of harness.run({
    runId: "r-dh-2",
    ticket,
    role: beRole,
    provider: "antigravity",
    model: "gemini-2.5-pro",
    prompt: "Implement via jcode",
    worktreePath: process.cwd(),
    signal: new AbortController().signal,
    requestApproval: async () => true,
  })) {
    // Drain jcode delegated stream.
  }
  assert.ok(jcodePromptSeen.startsWith("[Default Coding Harness | Role: Backend Engineer (be)]"));

  store.close();
});

test("resolveAnthropicApiRoot, buildAnthropicAuthHeaders, and AiSdkRuntimeAdapter support custom Claude base URL & 3rd-party keys", async () => {
  const {
    buildAnthropicAuthHeaders,
    resolveAnthropicApiRoot,
  } = await import("../src/adapters/runtimes/ai-sdk/provider-invokers.ts");

  assert.deepEqual(resolveAnthropicApiRoot(undefined), {
    root: "https://api.anthropic.com/v1",
    isCustomBase: false,
  });
  assert.deepEqual(resolveAnthropicApiRoot("https://proxy.example.com"), {
    root: "https://proxy.example.com/v1",
    isCustomBase: true,
  });
  assert.deepEqual(resolveAnthropicApiRoot("https://proxy.example.com/v1/"), {
    root: "https://proxy.example.com/v1",
    isCustomBase: true,
  });

  const officialHeaders = buildAnthropicAuthHeaders("sk-ant-api03-test", false);
  assert.equal(officialHeaders["x-api-key"], "sk-ant-api03-test");
  assert.equal(officialHeaders["authorization"], undefined);

  const thirdPartyHeaders = buildAnthropicAuthHeaders("sk-ant-fai-test-token", true);
  assert.equal(thirdPartyHeaders["x-api-key"], "sk-ant-fai-test-token");
  assert.equal(thirdPartyHeaders["authorization"], "Bearer sk-ant-fai-test-token");

  const store = new SQLiteOfficeStore(":memory:");
  store.setSecret("ANTHROPIC_API_KEY", "sk-ant-fai-test-token");
  store.setSecret("ANTHROPIC_BASE_URL", "https://proxy.example.com");

  let capturedBaseUrl: string | undefined;
  const adapter = new AiSdkRuntimeAdapter(
    store,
    createMemoryWorkspace(process.cwd()),
    async (args) => {
      capturedBaseUrl = args.baseUrl;
      return { text: "ok", inTok: 1, outTok: 1, costUsd: 0 };
    },
    1
  );

  for await (const _ev of adapter.run({
    runId: "r-claude-proxy",
    ticket: sampleTicket,
    role: beRole,
    provider: "claude",
    model: "claude-sonnet-4-6",
    prompt: "Say ok",
    worktreePath: process.cwd(),
    signal: new AbortController().signal,
    requestApproval: async () => true,
  })) {
    // Drain events.
  }

  assert.equal(capturedBaseUrl, "https://proxy.example.com");
  store.close();
});

test("AiSdkRuntimeAdapter enforces file_write approval gate on edit and write when fileApprovalMode is ask", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ao-file-gate-"));
  const targetFile = path.join(tmpDir, "notes.txt");
  fs.writeFileSync(targetFile, "initial", "utf8");

  const store = new SQLiteOfficeStore(":memory:");
  store.setSecret("OPENAI_API_KEY", "sk-test-gate");

  const approvalCalls: Array<{ kind: string; action: string }> = [];
  let approveNext = false;
  let turn = 0;

  const adapter = new AiSdkRuntimeAdapter(
    store,
    {
      ...createMemoryWorkspace(tmpDir),
      getFileApprovalMode: () => "ask",
    },
    async () => {
      turn++;
      if (turn === 1) {
        return {
          text: "",
          toolCalls: [
            {
              id: "c-edit",
              tool: "edit",
              args: { path: "notes.txt", old_string: "initial", new_string: "updated" },
            },
            {
              id: "c-write",
              tool: "write",
              args: { path: "new.txt", content: "hello" },
            },
          ],
          inTok: 5,
          outTok: 5,
          costUsd: 0,
        };
      }
      return { text: "done", inTok: 5, outTok: 5, costUsd: 0 };
    },
    3
  );

  try {
    const denyEvents: AgentEvent[] = [];
    for await (const ev of adapter.run({
      runId: "r-deny",
      ticket: sampleTicket,
      role: beRole,
      provider: "openai_api",
      model: "gpt-6.2-sol",
      prompt: "Edit files",
      worktreePath: tmpDir,
      signal: new AbortController().signal,
      requestApproval: async (req) => {
        approvalCalls.push({ kind: req.kind, action: req.action });
        return approveNext;
      },
    })) {
      denyEvents.push(ev);
    }

    assert.deepEqual(
      approvalCalls.map((c) => c.kind),
      ["file_write", "file_write"]
    );
    assert.equal(fs.readFileSync(targetFile, "utf8"), "initial");
    assert.equal(fs.existsSync(path.join(tmpDir, "new.txt")), false);

    turn = 0;
    approveNext = true;
    for await (const _ev of adapter.run({
      runId: "r-allow",
      ticket: sampleTicket,
      role: beRole,
      provider: "openai_api",
      model: "gpt-6.2-sol",
      prompt: "Edit files",
      worktreePath: tmpDir,
      signal: new AbortController().signal,
      requestApproval: async () => approveNext,
    })) {
      // Drain events.
    }

    assert.equal(fs.readFileSync(targetFile, "utf8"), "updated");
    assert.equal(fs.readFileSync(path.join(tmpDir, "new.txt"), "utf8"), "hello");
  } finally {
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("createOAuthSsoManager handles PKCE authorization, token exchange, refresh, and disconnect", async () => {
  const { createOAuthSsoManager, ensureFreshAntigravityOAuthToken } =
    await import("../src/adapters/runtimes/oauth-sso.ts");
  const store = new SQLiteOfficeStore(":memory:");
  store.setSecret("ANTIGRAVITY_OAUTH_CLIENT_ID", "free-student-client.apps.googleusercontent.com");

  let now = 1_700_000_000_000;
  let tokenGrantSeen = "";
  const mgr = createOAuthSsoManager(store, {
    nowFn: () => now,
    fetchFn: async (_url, init) => {
      const body = String(init?.body ?? "");
      tokenGrantSeen = body;
      if (body.includes("grant_type=authorization_code")) {
        return new Response(
          JSON.stringify({
            access_token: "oauth-acc-1",
            refresh_token: "oauth-ref-1",
            expires_in: 120,
          }),
          { status: 200 }
        );
      }
      return new Response(
        JSON.stringify({
          access_token: "oauth-acc-refreshed",
          expires_in: 3600,
        }),
        { status: 200 }
      );
    },
  });

  const started = mgr.startAuthorization("http://127.0.0.1:4173/api/auth/oauth/callback");
  const parsedAuth = new URL(started.authorizeUrl);
  assert.equal(parsedAuth.searchParams.get("code_challenge_method"), "S256");
  assert.equal(parsedAuth.searchParams.get("client_id"), "free-student-client.apps.googleusercontent.com");

  await mgr.handleCallback("auth-code-123", started.state);
  assert.ok(tokenGrantSeen.includes("code_verifier="));
  assert.equal(store.getSecret("ANTIGRAVITY_OAUTH_TOKEN"), "oauth-acc-1");
  assert.equal(store.getSecret("ANTIGRAVITY_OAUTH_REFRESH_TOKEN"), "oauth-ref-1");

  const validTok = await ensureFreshAntigravityOAuthToken(store, {
    nowFn: () => now + 10_000,
    fetchFn: async () => {
      throw new Error("Should not refresh before leeway");
    },
  });
  assert.equal(validTok, "oauth-acc-1");

  const refreshed = await ensureFreshAntigravityOAuthToken(store, {
    nowFn: () => now + 90_000,
    fetchFn: async (_url, init) => {
      assert.ok(String(init?.body ?? "").includes("grant_type=refresh_token"));
      return new Response(
        JSON.stringify({ access_token: "oauth-acc-refreshed", expires_in: 3600 }),
        { status: 200 }
      );
    },
  });
  assert.equal(refreshed, "oauth-acc-refreshed");

  mgr.disconnect();
  assert.equal(mgr.getStatus("http://127.0.0.1:4173/api/auth/oauth/callback").connected, false);
  store.close();
});
