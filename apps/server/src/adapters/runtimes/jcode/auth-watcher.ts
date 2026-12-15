import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { OAuthWatcherPort } from "../../../ports/index.ts";
import { clearJcodeAuthStatusCache } from "./auth-probe.ts";
import { ensureSlimWorkerJcodeHome } from "./worker-home.ts";

const AUTH_FILE_PATTERN = /(oauth|auth|credentials|token)/i;

export function createJcodeAuthWatcher(
  jcodeHomeDir: string = process.env["JCODE_HOME"]?.trim() ||
    path.join(os.homedir(), ".jcode"),
  debounceMs = 500
): OAuthWatcherPort {
  return {
    start(onChange: () => void): () => void {
      const resolvedDir = path.resolve(jcodeHomeDir);
      if (!fs.existsSync(resolvedDir)) {
        return () => {};
      }

      let timer: ReturnType<typeof setTimeout> | null = null;
      let watcher: fs.FSWatcher | null = null;

      try {
        watcher = fs.watch(resolvedDir, (_eventType, filename) => {
          if (filename && !AUTH_FILE_PATTERN.test(String(filename))) {
            return;
          }
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            timer = null;
            clearJcodeAuthStatusCache();
            ensureSlimWorkerJcodeHome(resolvedDir, undefined, true);
            onChange();
          }, debounceMs);
          timer.unref?.();
        });
        watcher.on("error", () => {
          // Ignore transient watcher errors when jcode rotates auth files atomically.
        });
      } catch {
        return () => {};
      }

      return () => {
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        watcher?.close();
        watcher = null;
      };
    },
  };
}
