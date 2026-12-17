import type {
  AgentEvent,
  AgentRoleId,
  ProviderId,
  RoleConfig,
  RuntimeKind,
  Ticket,
} from "@agent-office/protocol";

export interface ApprovalCallbackRequest {
  kind: "command" | "merge" | "escalation" | "file_write";
  action: string;
  risk: "low" | "medium" | "high";
  reason: string;
}

export interface AgentRunRequest {
  runId: string;
  ticket: Ticket;
  role: RoleConfig;
  provider: ProviderId;
  runtime?: RuntimeKind;
  model?: string;
  prompt: string;
  worktreePath: string;
  signal: AbortSignal;
  requestApproval: (req: ApprovalCallbackRequest) => Promise<boolean>;
  askColleague?: (targetRole: AgentRoleId, question: string) => Promise<string>;
}

export interface AgentRuntimePort {
  readonly kind: RuntimeKind;
  run(req: AgentRunRequest): AsyncIterable<AgentEvent>;
}
