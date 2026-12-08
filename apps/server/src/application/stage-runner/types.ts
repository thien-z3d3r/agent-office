import type {
  AgentEvent,
  AgentRoleId,
  OfficeConfig,
  OfficeStateSnapshot,
  RoleConfig,
  RuntimeKind,
  TaskTableRow,
} from "@agent-office/protocol";
import type { WorkflowLimits } from "../../domain/ticket-machine.ts";
import type {
  AgentRuntimePort,
  ApprovalCallbackRequest,
  EventStorePort,
  ObsidianPipelinePort,
  WorkspacePort,
} from "../../ports/index.ts";

export interface StageRunnerContext {
  config: OfficeConfig;
  store: EventStorePort;
  workspace: WorkspacePort;
  runtimes: Map<RuntimeKind, AgentRuntimePort>;
  obsidian?: ObsidianPipelinePort;
  getSnapshot(): OfficeStateSnapshot;
  emit(event: AgentEvent): void;
  getRole(roleId: AgentRoleId): RoleConfig;
  getWorkflowLimits(): WorkflowLimits;
  updateTaskRow(
    ticketId: string,
    role: AgentRoleId,
    status: TaskTableRow["status"],
    outputPreview?: string
  ): void;
  requestApproval(
    agentId: AgentRoleId,
    runId: string,
    ticketId: string,
    req: ApprovalCallbackRequest
  ): Promise<boolean>;
}
