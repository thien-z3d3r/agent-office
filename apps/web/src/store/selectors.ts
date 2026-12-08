import type { PipelineRunState, Ticket } from "@agent-office/protocol";
import type { OfficeStoreState } from "./office-store.ts";

export function selectActivePipeline(
  state: Pick<OfficeStoreState, "snapshot" | "selectedTicketId">
): PipelineRunState | null {
  const pipelines = state.snapshot.pipelines;
  if (state.selectedTicketId && pipelines[state.selectedTicketId]) {
    return pipelines[state.selectedTicketId]!;
  }
  let latest: PipelineRunState | null = null;
  for (const id in pipelines) {
    const candidate = pipelines[id]!;
    if (!latest || candidate.updatedAt > latest.updatedAt) {
      latest = candidate;
    }
  }
  return latest;
}

export function selectLatestTicket(
  tickets: Record<string, Ticket>
): Ticket | null {
  let latest: Ticket | null = null;
  for (const id in tickets) {
    const candidate = tickets[id]!;
    if (!latest || candidate.updatedAt > latest.updatedAt) {
      latest = candidate;
    }
  }
  return latest;
}
