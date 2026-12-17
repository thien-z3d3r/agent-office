import type { AgentEvent, AgentRoleId } from "./schemas/index.ts";
import {
  ALL_ROLE_IDS,
  normalizeRoleModels,
  normalizeRoleRuntimes,
  type AgentLiveState,
  type OfficeStateSnapshot,
} from "./state.ts";

const SMART_ZONE_MAX_PCT = 40;

function canTaskRowBindAgent(
  state: OfficeStateSnapshot,
  prevAgent: AgentLiveState,
  ticketId: string
): boolean {
  if (
    prevAgent.currentTicketId === null ||
    prevAgent.currentTicketId === ticketId
  ) {
    return true;
  }
  const prevTicket = state.tickets[prevAgent.currentTicketId];
  const prevTicketActive = prevTicket
    ? prevTicket.stage !== "Done" && prevTicket.stage !== "Escalated"
    : prevAgent.status !== "idle" &&
      prevAgent.status !== "done" &&
      prevAgent.status !== "error";
  const rowTicket = state.tickets[ticketId];
  const rowTicketTerminal =
    rowTicket?.stage === "Done" || rowTicket?.stage === "Escalated";
  return !prevTicketActive && !rowTicketTerminal;
}

function releaseHandoffSenders(
  agents: Record<AgentRoleId, AgentLiveState>,
  predicate: (id: AgentRoleId, ag: AgentLiveState) => boolean
): Record<AgentRoleId, AgentLiveState> {
  let next: Record<AgentRoleId, AgentLiveState> | undefined;
  for (const id of ALL_ROLE_IDS) {
    const ag = agents[id];
    if (ag.status === "handoff" && predicate(id, ag)) {
      if (!next) {
        next = { ...agents };
      }
      next[id] = {
        ...ag,
        status: "done",
        targetZone: null,
      };
    }
  }
  return next ?? agents;
}

export function officeReducer(
  state: OfficeStateSnapshot,
  event: AgentEvent
): OfficeStateSnapshot {
  const eventCount = state.eventCount + 1;

  switch (event.t) {
    case "agent.status": {
      const prev = state.agents[event.agentId];
      const terminalStatus =
        event.status === "idle" ||
        event.status === "done" ||
        event.status === "error";
      const nextZone =
        event.targetZone !== undefined
          ? event.targetZone
          : event.status === "idle"
            ? null
            : prev.targetZone;
      const nextTicketId = event.ticketId ?? prev.currentTicketId;
      let nextAgents: Record<AgentRoleId, AgentLiveState> = {
        ...state.agents,
        [event.agentId]: {
          ...prev,
          status: event.status,
          detail: event.detail ?? prev.detail,
          currentTicketId: nextTicketId,
          targetZone: nextZone,
          activeTool: terminalStatus ? null : prev.activeTool,
          streamBuffer: event.status === "thinking" ? "" : prev.streamBuffer,
        },
      };
      if (event.status === "done" || event.status === "error") {
        nextAgents = releaseHandoffSenders(
          nextAgents,
          (id, ag) =>
            id !== event.agentId &&
            ag.targetZone === `role_${event.agentId}` &&
            ag.currentTicketId === nextTicketId
        );
      }
      return {
        ...state,
        agents: nextAgents,
        eventCount,
      };
    }
    case "agent.text": {
      const prev = state.agents[event.agentId];
      const appended = (prev.streamBuffer + event.delta).slice(-1200);
      return {
        ...state,
        agents: {
          ...state.agents,
          [event.agentId]: {
            ...prev,
            streamBuffer: appended,
          },
        },
        eventCount,
      };
    }
    case "tool.start": {
      const prev = state.agents[event.agentId];
      return {
        ...state,
        agents: {
          ...state.agents,
          [event.agentId]: {
            ...prev,
            activeTool: {
              callId: event.callId,
              tool: event.tool,
              summary: event.summary,
            },
            detail: `${event.tool}: ${event.summary}`,
          },
        },
        eventCount,
      };
    }
    case "tool.end": {
      const prev = state.agents[event.agentId];
      const nextActiveTool =
        prev.activeTool?.callId === event.callId ? null : prev.activeTool;
      return {
        ...state,
        agents: {
          ...state.agents,
          [event.agentId]: {
            ...prev,
            activeTool: nextActiveTool,
            detail: event.preview
              ? `${event.ok ? "[OK]" : "[ERR]"} ${event.preview.slice(0, 120)}`
              : prev.detail,
          },
        },
        eventCount,
      };
    }
    case "approval.req": {
      const prev = state.agents[event.agentId];
      const updatedAgents: Record<AgentRoleId, AgentLiveState> = {
        ...state.agents,
        [event.agentId]: {
          ...prev,
          status: "waiting_approval",
          detail: `Waiting Director approval: ${event.action}`,
          targetZone: "director_desk",
        },
      };
      return {
        ...state,
        approvals: {
          ...state.approvals,
          [event.reqId]: {
            reqId: event.reqId,
            agentId: event.agentId,
            runId: event.runId,
            ticketId: event.ticketId,
            kind: event.kind,
            action: event.action,
            risk: event.risk,
            reason: event.reason,
            ts: event.ts,
          },
        },
        agents: releaseHandoffSenders(
          updatedAgents,
          (id, ag) =>
            id !== event.agentId &&
            ag.targetZone === `role_${event.agentId}` &&
            ag.currentTicketId === event.ticketId
        ),
        eventCount,
      };
    }
    case "approval.res": {
      const req = state.approvals[event.reqId];
      if (!req) {
        return { ...state, eventCount };
      }
      const nextApprovals = { ...state.approvals };
      delete nextApprovals[event.reqId];
      const prev = state.agents[req.agentId];
      const updatedAgents: Record<AgentRoleId, AgentLiveState> = {
        ...state.agents,
        [req.agentId]: {
          ...prev,
          status: event.approved ? "thinking" : "error",
          detail: event.approved
            ? `Director approved: ${req.action}`
            : `Director denied: ${req.action}`,
          targetZone: null,
        },
      };
      return {
        ...state,
        approvals: nextApprovals,
        agents: releaseHandoffSenders(
          updatedAgents,
          (id, ag) =>
            id !== req.agentId &&
            ag.targetZone === `role_${req.agentId}` &&
            ag.currentTicketId === req.ticketId
        ),
        eventCount,
      };
    }
    case "handoff": {
      const fromAgent = state.agents[event.from];
      const toAgent = state.agents[event.to];
      const updatedAgents: Record<AgentRoleId, AgentLiveState> = {
        ...state.agents,
        [event.from]: {
          ...fromAgent,
          status: "handoff",
          currentTicketId: event.ticketId,
          detail: `Handoff ${event.ticketId} -> ${event.to.toUpperCase()}: ${event.note}`,
          targetZone: `role_${event.to}`,
        },
        [event.to]: {
          ...toAgent,
          currentTicketId: event.ticketId,
          detail: `Received ${event.ticketId} from ${event.from.toUpperCase()}`,
        },
      };
      return {
        ...state,
        agents: releaseHandoffSenders(
          updatedAgents,
          (id, ag) => id !== event.from && ag.currentTicketId === event.ticketId
        ),
        eventCount,
      };
    }
    case "ticket.upsert": {
      const prevTicket = state.tickets[event.ticket.id];
      const mergedTicket =
        prevTicket && prevTicket.spentUsd > event.ticket.spentUsd
          ? { ...event.ticket, spentUsd: prevTicket.spentUsd }
          : event.ticket;
      const nextTickets = {
        ...state.tickets,
        [mergedTicket.id]: mergedTicket,
      };
      let nextAgents: Record<AgentRoleId, AgentLiveState> | undefined;
      let nextApprovals: typeof state.approvals | undefined;
      if (mergedTicket.stage === "Done" || mergedTicket.stage === "Escalated") {
        const isDone = mergedTicket.stage === "Done";
        for (const id of ALL_ROLE_IDS) {
          const ag = state.agents[id];
          if (
            ag.currentTicketId === mergedTicket.id &&
            (ag.status === "handoff" || ag.status === "waiting_approval")
          ) {
            if (!nextAgents) {
              nextAgents = { ...state.agents };
            }
            nextAgents[id] = {
              ...ag,
              status: isDone ? "done" : "error",
              activeTool: null,
              targetZone: null,
              detail: isDone
                ? `Completed ${mergedTicket.id} task row`
                : `Escalated ${mergedTicket.id}`,
            };
          }
        }
        for (const [reqId, req] of Object.entries(state.approvals)) {
          if (req.ticketId === mergedTicket.id) {
            if (!nextApprovals) {
              nextApprovals = { ...state.approvals };
            }
            delete nextApprovals[reqId];
          }
        }
      }
      return {
        ...state,
        tickets: nextTickets,
        agents: nextAgents ?? state.agents,
        approvals: nextApprovals ?? state.approvals,
        eventCount,
      };
    }
    case "standup.summary": {
      const nextAgents = { ...state.agents };
      for (const id of ALL_ROLE_IDS) {
        nextAgents[id] = {
          ...nextAgents[id],
          status: "standup",
          targetZone: "meeting_room",
          detail: "In daily standup",
        };
      }
      return {
        ...state,
        lastStandup: {
          summary: event.summary,
          ts: event.ts,
          activeTickets: event.activeTickets,
        },
        agents: nextAgents,
        eventCount,
      };
    }
    case "usage": {
      const prev = state.agents[event.agentId];
      const ticket = event.ticketId ? state.tickets[event.ticketId] : undefined;
      const nextTickets =
        ticket && event.costUsd > 0
          ? {
              ...state.tickets,
              [ticket.id]: {
                ...ticket,
                spentUsd: Number((ticket.spentUsd + event.costUsd).toFixed(6)),
                updatedAt: event.ts,
              },
            }
          : state.tickets;

      const existingPipeline = event.ticketId
        ? state.pipelines[event.ticketId]
        : undefined;
      let nextPipelines = state.pipelines;
      if (existingPipeline) {
        const nextIn = existingPipeline.tokensInput + event.inTok;
        const nextOut = existingPipeline.tokensOutput + event.outTok;
        const nextCached = existingPipeline.tokensCached + (event.cachedTok ?? 0);
        const totalTok = nextIn + nextOut;
        const contextCap =
          existingPipeline.profile === "local-model-lean" ? 32_000 : 128_000;
        const contextUsagePct = Math.min(
          100,
          Math.max(
            existingPipeline.contextUsagePct,
            Math.round((totalTok / contextCap) * 100)
          )
        );
        const cacheHitPct =
          nextIn > 0
            ? Math.min(100, Math.round((nextCached / nextIn) * 1000) / 10)
            : existingPipeline.cacheHitPct;
        const prevSpent = Math.max(
          existingPipeline.spentUsd ?? 0,
          ticket?.spentUsd ?? 0
        );
        const nextSpent = Number((prevSpent + event.costUsd).toFixed(6));
        const budgetCap = existingPipeline.ticketBudgetUsd ?? 2.0;
        const budgetBurnPct = Math.min(
          100,
          Math.round((nextSpent / budgetCap) * 100)
        );
        nextPipelines = {
          ...state.pipelines,
          [existingPipeline.ticketId]: {
            ...existingPipeline,
            tokensInput: nextIn,
            tokensCached: nextCached,
            tokensOutput: nextOut,
            spentUsd: nextSpent,
            contextUsagePct,
            smartZoneOk: contextUsagePct <= SMART_ZONE_MAX_PCT,
            cacheHitPct,
            budgetBurnPct,
            circuitBreakerTripped:
              existingPipeline.circuitBreakerTripped || budgetBurnPct >= 80,
            updatedAt: event.ts,
          },
        };
      }
      return {
        ...state,
        tickets: nextTickets,
        agents: {
          ...state.agents,
          [event.agentId]: {
            ...prev,
            inTok: prev.inTok + event.inTok,
            outTok: prev.outTok + event.outTok,
            costUsd: Number((prev.costUsd + event.costUsd).toFixed(6)),
          },
        },
        pipelines: nextPipelines,
        totalCostUsd: Number((state.totalCostUsd + event.costUsd).toFixed(6)),
        eventCount,
      };
    }
    case "provider.changed": {
      const providerChanged = event.provider !== state.activeProvider;
      const nextRoleModels =
        event.roleModels !== undefined
          ? normalizeRoleModels(event.roleModels)
          : providerChanged
            ? {}
            : state.roleModels;
      const nextRoleRuntimes =
        event.roleRuntimes !== undefined
          ? normalizeRoleRuntimes(event.roleRuntimes)
          : providerChanged
            ? {}
            : state.roleRuntimes;
      return {
        ...state,
        activeProvider: event.provider,
        activeRuntime: event.runtime,
        activeModel: event.model ?? null,
        roleModels: nextRoleModels,
        roleRuntimes: nextRoleRuntimes,
        eventCount,
      };
    }
    case "task.table.set": {
      if (event.rows.length === 0) {
        return { ...state, eventCount };
      }
      const nextTaskTable = { ...state.taskTable };
      let nextAgents: Record<AgentRoleId, AgentLiveState> | undefined;
      for (const row of event.rows) {
        nextTaskTable[row.id] = row;
        const prevAgent = (nextAgents ?? state.agents)[row.role];
        if (!canTaskRowBindAgent(state, prevAgent, row.ticketId)) {
          continue;
        }
        if (!nextAgents) {
          nextAgents = { ...state.agents };
        }
        nextAgents[row.role] = {
          ...prevAgent,
          subAgentId: row.subAgentId,
          model: row.model ?? prevAgent.model ?? null,
          currentTicketId: row.ticketId,
          status:
            row.status === "done" && prevAgent.status === "handoff"
              ? "done"
              : prevAgent.status,
          targetZone: row.status === "done" ? null : prevAgent.targetZone,
        };
      }
      return {
        ...state,
        taskTable: nextTaskTable,
        agents: nextAgents ?? state.agents,
        eventCount,
      };
    }
    case "task.row.updated": {
      const prevAgent = state.agents[event.row.role];
      const shouldBindAgent = canTaskRowBindAgent(
        state,
        prevAgent,
        event.row.ticketId
      );
      return {
        ...state,
        taskTable: {
          ...state.taskTable,
          [event.row.id]: event.row,
        },
        agents: shouldBindAgent
          ? {
              ...state.agents,
              [event.row.role]: {
                ...prevAgent,
                subAgentId: event.row.subAgentId,
                model: event.row.model ?? prevAgent.model ?? null,
                currentTicketId: event.row.ticketId,
                status:
                  event.row.status === "done" && prevAgent.status === "handoff"
                    ? "done"
                    : prevAgent.status,
                targetZone:
                  event.row.status === "done" ? null : prevAgent.targetZone,
              },
            }
          : state.agents,
        eventCount,
      };
    }
    case "pipeline.upsert": {
      return {
        ...state,
        pipelines: {
          ...state.pipelines,
          [event.pipeline.ticketId]: event.pipeline,
        },
        eventCount,
      };
    }
    case "pipeline.stage": {
      const existing = state.pipelines[event.ticketId];
      if (!existing) {
        return { ...state, eventCount };
      }
      const prevStage = existing.stages[event.stageId];
      if (!prevStage) {
        return { ...state, eventCount };
      }
      const nextStage = {
        ...prevStage,
        status: event.status,
        summary: event.summary ?? prevStage.summary,
        artifact: event.artifact ?? prevStage.artifact,
        startedAt:
          event.status === "active"
            ? prevStage.startedAt ?? event.ts
            : prevStage.startedAt,
        endedAt:
          event.status === "passed" ||
          event.status === "failed" ||
          event.status === "skipped" ||
          event.status === "warn"
            ? event.ts
            : prevStage.endedAt,
      };
      const nextContextPct = event.contextUsagePct ?? existing.contextUsagePct;
      return {
        ...state,
        pipelines: {
          ...state.pipelines,
          [event.ticketId]: {
            ...existing,
            currentStage:
              event.status === "active" ||
              event.status === "passed" ||
              event.status === "failed"
                ? event.stageId
                : existing.currentStage,
            contextUsagePct: nextContextPct,
            smartZoneOk:
              event.smartZoneOk ??
              (event.contextUsagePct !== undefined
                ? nextContextPct <= SMART_ZONE_MAX_PCT
                : existing.smartZoneOk),
            cacheHitPct: event.cacheHitPct ?? existing.cacheHitPct,
            budgetBurnPct: event.budgetBurnPct ?? existing.budgetBurnPct,
            circuitBreakerTripped:
              event.circuitBreakerTripped ?? existing.circuitBreakerTripped,
            qaVerdict: event.qaVerdict ?? existing.qaVerdict,
            lethalTrifectaClear:
              event.lethalTrifectaClear ?? existing.lethalTrifectaClear,
            lethalTrifectaNotes:
              event.lethalTrifectaNotes ?? existing.lethalTrifectaNotes,
            stages: {
              ...existing.stages,
              [event.stageId]: nextStage,
            },
            updatedAt: event.ts,
          },
        },
        eventCount,
      };
    }
    case "pipeline.lesson": {
      const normalizedLesson = event.lesson.trim().toLowerCase();
      const normalizedCategory = event.category.trim().toLowerCase();
      const deduped = state.compoundLessons.filter(
        (existing) =>
          !(
            existing.lesson.trim().toLowerCase() === normalizedLesson &&
            existing.category.trim().toLowerCase() === normalizedCategory &&
            (existing.ticketId ?? "") === (event.ticketId ?? "")
          )
      );
      const nextLessons = [
        {
          id: event.id,
          ticketId: event.ticketId,
          runId: event.runId,
          category: event.category,
          lesson: event.lesson,
          ts: event.ts,
        },
        ...deduped,
      ].slice(0, 40);
      const existingPipeline = event.ticketId
        ? state.pipelines[event.ticketId]
        : undefined;
      return {
        ...state,
        compoundLessons: nextLessons,
        pipelines: existingPipeline
          ? {
              ...state.pipelines,
              [existingPipeline.ticketId]: {
                ...existingPipeline,
                compoundLesson: event.lesson,
                updatedAt: event.ts,
              },
            }
          : state.pipelines,
        eventCount,
      };
    }
  }
}
