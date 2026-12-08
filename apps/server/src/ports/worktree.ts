import type { AgentRoleId } from "@agent-office/protocol";

export interface WorkspaceSummary {
  files: string[];
  statusShort: string[];
  diffStat?: string;
  scripts: Record<string, string>;
  referencedFiles?: Array<{ path: string; content: string }>;
}

export interface WorkspacePort {
  ensureWorktree(
    ticketId: string,
    roleId: AgentRoleId
  ): Promise<{ worktreePath: string; branch: string }>;
  getDiff(worktreePath: string): Promise<string>;
  getWorkspaceSummary?(
    worktreePath: string,
    hintText?: string
  ): Promise<WorkspaceSummary>;
  mergeBranchToMain(branch: string, commitMessage: string): Promise<string>;
  runShellCommand(
    worktreePath: string,
    command: string,
    timeoutMs?: number
  ): Promise<{ exitCode: number; stdout: string; stderr: string }>;
}
