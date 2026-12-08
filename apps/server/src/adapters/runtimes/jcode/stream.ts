import { spawn } from "node:child_process";

const MAX_STDERR_TAIL_CHARS = 4096;
const POST_DONE_EXIT_GRACE_MS = 120;

export type JcodeLineStreamFactory = (args: {
  binary: string;
  cliArgs: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
}) => AsyncIterable<string>;

export const defaultLineStreamFactory: JcodeLineStreamFactory = async function* ({
  binary,
  cliArgs,
  cwd,
  env,
  signal,
}) {
  const child = spawn(binary, cliArgs, {
    cwd,
    env,
    signal,
    stdio: ["ignore", "pipe", "pipe"],
  });
  let buffer = "";
  let stderrTail = "";

  const queue: string[] = [];
  let head = 0;
  let done = false;
  let sawDoneEvent = false;
  let graceTimer: ReturnType<typeof setTimeout> | null = null;
  let exitTimer: ReturnType<typeof setTimeout> | null = null;
  let error: Error | null = null;
  let notify: (() => void) | null = null;

  const clearTimers = () => {
    if (graceTimer) {
      clearTimeout(graceTimer);
      graceTimer = null;
    }
    if (exitTimer) {
      clearTimeout(exitTimer);
      exitTimer = null;
    }
  };

  const wake = () => {
    if (notify) {
      const fn = notify;
      notify = null;
      fn();
    }
  };

  const checkForDoneEvent = (line: string) => {
    if (sawDoneEvent || !line.includes('"done"')) return;
    try {
      const parsed = JSON.parse(line) as { type?: unknown };
      if (parsed.type === "done") {
        sawDoneEvent = true;
        graceTimer = setTimeout(() => {
          graceTimer = null;
          if (child.exitCode === null && !child.killed) {
            child.kill("SIGTERM");
          }
          finishStream(0);
        }, POST_DONE_EXIT_GRACE_MS);
        graceTimer.unref?.();
      }
    } catch {
      // Ignore non-JSON lines.
    }
  };

  const finishStream = (code: number | null) => {
    if (done) return;
    clearTimers();
    if (buffer.trim()) {
      queue.push(buffer);
      checkForDoneEvent(buffer);
      buffer = "";
    }
    if (!sawDoneEvent && code !== 0 && code !== null && !error) {
      const detail = stderrTail.trim();
      error = new Error(
        detail
          ? `jcode exited with code ${code}: ${detail}`
          : `jcode exited with code ${code}`
      );
    }
    done = true;
    child.stdout.destroy();
    child.stderr.destroy();
    wake();
  };

  child.stdout.on("data", (chunk: Buffer) => {
    buffer += chunk.toString("utf8");
    const lines = buffer.split("\n");
    buffer = lines.pop() ?? "";
    for (const l of lines) {
      if (l.trim()) {
        queue.push(l);
        checkForDoneEvent(l);
      }
    }
    wake();
  });

  // Drain stderr continuously so verbose child output never fills the 64 KiB OS pipe buffer.
  child.stderr.on("data", (chunk: Buffer) => {
    stderrTail = (stderrTail + chunk.toString("utf8")).slice(
      -MAX_STDERR_TAIL_CHARS
    );
  });

  child.on("error", (err) => {
    clearTimers();
    error = err;
    done = true;
    wake();
  });

  // Guard against grandchildren holding inherited stdio pipes open after jcode exits.
  child.on("exit", (code) => {
    if (done || exitTimer) return;
    exitTimer = setTimeout(() => {
      exitTimer = null;
      finishStream(code);
    }, POST_DONE_EXIT_GRACE_MS);
    exitTimer.unref?.();
  });

  child.on("close", (code) => {
    finishStream(code);
  });

  while (!done || head < queue.length) {
    if (head < queue.length) {
      const line = queue[head++]!;
      if (head >= 256 && head * 2 >= queue.length) {
        queue.splice(0, head);
        head = 0;
      }
      yield line;
    } else if (!done) {
      await new Promise<void>((r) => {
        notify = r;
      });
    }
  }

  if (error) throw error;
};
