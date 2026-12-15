import path from "node:path";

export type PolicyDecisionTier = "allow" | "ask" | "deny";

export interface CommandPolicyEvaluation {
  decision: PolicyDecisionTier;
  risk: "low" | "medium" | "high";
  reason: string;
}

const WINDOWS_DRIVE_RE = /^[A-Za-z]:(?:[/\\]|$)/;
const UNC_PATH_RE = /^(?:\\\\|\/\/)/;

const HARD_DENY_PATTERNS: Array<{ pattern: RegExp; reason: string }> = [
  {
    pattern:
      /(?:^|[\s;|&`(\r\n])(?:sudo|su|doas|pkexec|shutdown|reboot|poweroff|mkfs\b|fdisk\b|dd\s+if=)/i,
    reason:
      "Privilege escalation and destructive disk/system commands are hard-denied",
  },
  {
    pattern: /(?:curl|wget)\b[^|]*\|\s*(?:ba)?sh\b/i,
    reason:
      "Piping remote downloads into a shell (curl/wget | sh) is hard-denied",
  },
  {
    pattern: /\bgit\s+push\b[^\n]*(?:--force\b|-f\b|--force-with-lease\b)/i,
    reason: "Force-pushing git branches is hard-denied",
  },
  {
    pattern:
      /\brm\s+[^\n]*-[a-zA-Z]*[rR][a-zA-Z]*\s+(?:\/(?:\s|$)|~|\/(?:home|Users)\/[^/\s]+(?:\s|\/?$)|\$HOME|\.\.)/,
    reason:
      "Recursive deletion of root, home directory, or parent paths is hard-denied",
  },
  {
    pattern:
      /(?:~\/\.ssh|\/\.ssh\b|~\/\.jcode|\/\.jcode\b|~\/\.gemini|\/\.gemini\b|\/etc\/shadow|\/etc\/passwd|antigravity_oauth\.json)/i,
    reason:
      "Accessing sensitive credential/key directories (~/.ssh, ~/.jcode, ~/.gemini, /etc/passwd, /etc/shadow) is hard-denied",
  },
  {
    pattern:
      /(?:^|[\s;|&`(\r\n])(?:printenv|env|export\s+-p|set)(?:[\s;|&`)\r\n]|$)/,
    reason: "Dumping full process environment variables is hard-denied",
  },
  {
    pattern: /(?:^|[\s/=<>'"{,])\.\.(?:[/\\]|[\s;|&`)'"},]|$)/,
    reason: "Parent directory traversal (..) outside the worktree is hard-denied",
  },
  {
    pattern: /(?:^|[\s;|&`(\r\n])chmod\s+[^\n]*\b0?777\b/i,
    reason: "Setting world-writable permissions (chmod 777) is hard-denied",
  },
  {
    pattern: /:\(\)\s*\{[^}]*:\s*\|\s*:/,
    reason: "Fork bomb syntax is hard-denied",
  },
];

// Compound operators, redirections, and ANSI-C $'...' escapes require Director approval.
const COMPOUND_SHELL_PATTERN =
  /(?:;|&&|&|\|\||\||`|\$\(|\(|\)|[\r\n]|>|<|\$[A-Za-z_{'])/;

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}

function stripOuterQuotes(token: string): string {
  return token.replace(/^['"]+|['"]+$/g, "");
}

function normalizeTokenForPathScan(token: string): string {
  // Collapse empty quote pairs (e.g. ""/etc/hosts) and outer quotes used to evade prefix checks.
  return stripOuterQuotes(token.replace(/""|''/g, ""));
}

function normalizeCommandForDenyScan(cmd: string): string {
  // Strip shell backslash escapes and empty/paired quotes around command words (e.g. s\udo, "pr"intenv).
  return cmd
    .replace(/([A-Za-z])\\([A-Za-z])/g, "$1$2")
    .replace(/""|''/g, "")
    .replace(/(^|\s)["']([A-Za-z_-]+)["']([A-Za-z_-]*)/g, "$1$2$3");
}

function isWindowsPath(rawPath: string): boolean {
  return WINDOWS_DRIVE_RE.test(rawPath) || UNC_PATH_RE.test(rawPath);
}

export function isPathInsideWorktree(
  worktreePath: string,
  candidatePath: string
): boolean {
  const trimmedCandidate = candidatePath.trim();
  const trimmedRoot = worktreePath.trim();
  if (!trimmedRoot) return false;
  if (UNC_PATH_RE.test(trimmedCandidate)) {
    return false;
  }

  const rootIsWin = isWindowsPath(trimmedRoot);
  const candIsWin = isWindowsPath(trimmedCandidate);

  if (candIsWin && !rootIsWin) {
    return false;
  }

  if (rootIsWin) {
    if (trimmedCandidate.startsWith("/") && !candIsWin) {
      return false;
    }
    const winRoot = path.win32.resolve(trimmedRoot.replace(/\//g, "\\"));
    const winTarget = path.win32.resolve(
      winRoot,
      trimmedCandidate.replace(/\//g, "\\")
    );
    const rootLower = winRoot.toLowerCase();
    const targetLower = winTarget.toLowerCase();
    const rootWithSep = rootLower.endsWith("\\") ? rootLower : `${rootLower}\\`;
    return targetLower === rootLower || targetLower.startsWith(rootWithSep);
  }

  const posixRoot = path.posix.resolve(trimmedRoot.replace(/\\/g, "/"));
  const posixResolved = path.posix.resolve(
    posixRoot,
    trimmedCandidate.replace(/\\/g, "/")
  );
  const rootWithSlash = posixRoot === "/" ? "/" : `${posixRoot}/`;
  return posixResolved === posixRoot || posixResolved.startsWith(rootWithSlash);
}

function isExternalPathCandidate(value: string): boolean {
  return (
    value.startsWith("/") ||
    value === "~" ||
    value.startsWith("~/") ||
    /^~[A-Za-z0-9._-]+(?:[/\\]|$)/.test(value) ||
    WINDOWS_DRIVE_RE.test(value) ||
    UNC_PATH_RE.test(value)
  );
}

function extractCandidateExternalPaths(rawToken: string): string[] {
  const cleaned = normalizeTokenForPathScan(rawToken);
  const candidates: string[] = [];
  if (isExternalPathCandidate(cleaned)) {
    candidates.push(cleaned);
  }
  const eqIdx = cleaned.indexOf("=");
  if (eqIdx > 0) {
    const rhs = normalizeTokenForPathScan(cleaned.slice(eqIdx + 1));
    if (isExternalPathCandidate(rhs)) {
      candidates.push(rhs);
    }
  }
  return candidates;
}

export function evaluateCommandPolicy(
  rawCommand: string,
  allowCommands: readonly string[],
  worktreePath: string = "/worktree"
): CommandPolicyEvaluation {
  const cmd = rawCommand.trim();
  if (!cmd) {
    return {
      decision: "deny",
      risk: "low",
      reason: "Empty command is denied",
    };
  }

  const normalizedForDeny = normalizeCommandForDenyScan(cmd);
  for (const rule of HARD_DENY_PATTERNS) {
    if (rule.pattern.test(cmd) || rule.pattern.test(normalizedForDeny)) {
      return {
        decision: "deny",
        risk: "high",
        reason: rule.reason,
      };
    }
  }

  // Split on shell separators including redirections (<, >) so attached paths like cat</etc/hosts are inspected.
  const tokens = cmd.split(/[\s;|&`()<>]+/).filter(Boolean);
  for (const rawTok of tokens) {
    for (const candidate of extractCandidateExternalPaths(rawTok)) {
      if (
        candidate === "~" ||
        candidate.startsWith("~/") ||
        /^~[A-Za-z0-9._-]+(?:[/\\]|$)/.test(candidate)
      ) {
        return {
          decision: "deny",
          risk: "high",
          reason: `Home directory path "${candidate}" escapes worktree "${worktreePath}"`,
        };
      }
      if (candidate !== "/dev/null") {
        if (!isPathInsideWorktree(worktreePath, candidate)) {
          return {
            decision: "deny",
            risk: "high",
            reason: `Absolute path "${candidate}" escapes worktree "${worktreePath}"`,
          };
        }
      }
    }
  }

  if (COMPOUND_SHELL_PATTERN.test(cmd)) {
    return {
      decision: "ask",
      risk: "high",
      reason:
        "Compound shell expression (; & && || | () $() $VAR $'...' ` > < newline) requires Director approval",
    };
  }

  for (const pattern of allowCommands) {
    if (globToRegExp(pattern).test(cmd)) {
      return {
        decision: "allow",
        risk: "low",
        reason: `Matches role allowlist pattern "${pattern}"`,
      };
    }
  }

  return {
    decision: "ask",
    risk: "medium",
    reason:
      "Command is not in the role's allowCommands list; requires Director approval",
  };
}
