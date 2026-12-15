import type { AgentEvent, AgentRoleId, Ticket } from "@agent-office/protocol";

export interface InterruptedStageRun {
  runId: string;
  ticketId: string;
  roleId: string;
  stage: string;
}

export interface EventStorePort {
  append(event: AgentEvent): void;
  appendBatch?(events: readonly AgentEvent[]): void;
  listAll(limit?: number): AgentEvent[];
  saveTicket(ticket: Ticket): void;
  getTicket(id: string): Ticket | null;
  listTickets(): Ticket[];
  saveStageRun(run: {
    runId: string;
    ticketId: string;
    roleId: AgentRoleId;
    stage: string;
    status: "running" | "completed" | "failed" | "interrupted";
    startedAt: number;
    endedAt?: number;
  }): void;
  markInterruptedRunsOnStartup(): number;
  listInterruptedRuns?(): InterruptedStageRun[];
}

export interface SecretStorePort {
  setSecret(keyName: string, plaintext: string): void;
  getSecret(keyName: string): string | null;
  listConfiguredKeys(): Record<string, boolean>;
}
