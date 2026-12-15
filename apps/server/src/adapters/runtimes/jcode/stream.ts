import { execFile, spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

const MAX_STDERR_TAIL_CHARS = 4096;
const MAX_LINE_BUFFER_CHARS = 2 * 1024 * 1024;
const POST_DONE_EXIT_GRACE_MS = 120;

export type JcodeLineStreamFactory = (args: {
  binary: string;
  cliArgs: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal: AbortSignal;
}) => AsyncIterable<string>;

function killChildTree(child: ReturnType<typeof spawn>): void {
  const pid = child.pid;
  if (!pid || child.exitCode !== null) return;
  if (process.platform === "win32") {
    execFile("taskkill", ["/pid", String(pid), "/T", "/F"], () => {});
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {
    try {
      child.kill("SIGTERM");
    } catch {
      // Child already exited.
    }
  }
}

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
    detached: process.platform !== "win32",
    stdio: ["ignore", "pipe", "pipe"],
  });
  const stdoutDecoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");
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
          killChildTree(child);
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
    buffer += stdoutDecoder.end();
    stderrTail = (stderrTail + stderrDecoder.end()).slice(
      -MAX_STDERR_TAIL_CHARS
    );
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

  const onAbort = () => {
    killChildTree(child);
    if (!error) {
      error = new Error("jcode process aborted");
    }
    finishStream(null);
  };
  signal.addEventListener("abort", onAbort, { once: true });

  child.stdout.on("data", (chunk: Buffer) => {
    buffer += stdoutDecoder.write(chunk);
    if (buffer.length > MAX_LINE_BUFFER_CHARS) {
      buffer = buffer.slice(-MAX_LINE_BUFFER_CHARS);
    }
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
    stderrTail = (stderrTail + stderrDecoder.write(chunk)).slice(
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

  try {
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
  } finally {
    signal.removeEventListener("abort", onAbort);
    clearTimers();
    if (!done) {
      killChildTree(child);
      done = true;
      child.stdout.destroy();
      child.stderr.destroy();
    }
  }
};
