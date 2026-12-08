import path from "node:path";

export type PolicyDecisionTier = "allow" | "ask" | "deny";

export interface CommandPolicyEvaluation {
  decision: PolicyDecisionTier;
  risk: "low" | "medium" | "high";
  reason: string;
}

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
    pattern: /(?:^|[\s;|&`(\r\n])(?:printenv|env|export\s+-p|set)(?:[\s;|&`)\r\n]|$)/,
    reason: "Dumping full process environment variables is hard-denied",
  },
  {
    pattern: /(?:^|[\s/=<>'"])\.\.(?:\/|[\s;|&`)'"]|$)/,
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

// Single '&', CR/LF, subshell parens, pipes, redirections, variable expansion, and chains require approval.
const COMPOUND_SHELL_PATTERN = /(?:;|&&|&|\|\||\||`|\$\(|\(|\)|[\r\n]|>|<|\$[A-Za-z_{])/;

function globToRegExp(glob: string): RegExp {
  const escaped = glob
    .trim()
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`);
}

export function isPathInsideWorktree(
  worktreePath: string,
  candidatePath: string
): boolean {
  const root = path.posix.resolve(worktreePath.replace(/\\/g, "/"));
  const resolved = path.posix.resolve(root, candidatePath.replace(/\\/g, "/"));
  return resolved === root || resolved.startsWith(root + "/");
}

function extractCandidateExternalPaths(rawToken: string): string[] {
  const cleaned = rawToken.replace(/^['"]|['"]$/g, "");
  const candidates: string[] = [];
  if (cleaned.startsWith("/") || cleaned === "~" || cleaned.startsWith("~/")) {
    candidates.push(cleaned);
  }
  const eqIdx = cleaned.indexOf("=");
  if (eqIdx > 0) {
    const rhs = cleaned.slice(eqIdx + 1).replace(/^['"]|['"]$/g, "");
    if (rhs.startsWith("/") || rhs === "~" || rhs.startsWith("~/")) {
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

  for (const rule of HARD_DENY_PATTERNS) {
    if (rule.pattern.test(cmd)) {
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
      if (candidate === "~" || candidate.startsWith("~/")) {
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
        "Compound shell expression (; & && || | () $() $VAR ` > < newline) requires Director approval",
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
