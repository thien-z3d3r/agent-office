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
  removeWorktree?(ticketId: string): Promise<void>;
  runShellCommand(
    worktreePath: string,
    command: string,
    timeoutMs?: number,
    signal?: AbortSignal
  ): Promise<{ exitCode: number; stdout: string; stderr: string }>;
}
