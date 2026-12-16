import crypto from "node:crypto";
import type { AgentEvent } from "@agent-office/protocol";
import {
  PROVIDER_METADATA,
  validateRuntimeForProvider,
} from "../../../domain/providers.ts";
import type { AgentRunRequest, AgentRuntimePort } from "../../../ports/index.ts";
import type { AiSdkRuntimeAdapter } from "../ai-sdk/index.ts";
import type { JcodeRuntimeAdapter } from "../jcode/index.ts";
import { buildDefaultHarnessPromptPrefix } from "./role-playbooks.ts";

export class DefaultHarnessRuntimeAdapter implements AgentRuntimePort {
  readonly kind = "default-harness" as const;
  private readonly directAdapter: AiSdkRuntimeAdapter;
  private readonly jcodeAdapter: JcodeRuntimeAdapter;

  constructor(args: {
    directAdapter: AiSdkRuntimeAdapter;
    jcodeAdapter: JcodeRuntimeAdapter;
  }) {
    this.directAdapter = args.directAdapter;
    this.jcodeAdapter = args.jcodeAdapter;
  }

  async *run(req: AgentRunRequest): AsyncIterable<AgentEvent> {
    try {
      validateRuntimeForProvider(req.provider, this.kind);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      yield {
        id: crypto.randomUUID(),
        ts: Date.now(),
        t: "agent.status",
        agentId: req.role.id,
        runId: req.runId,
        ticketId: req.ticket.id,
        status: "error",
        detail: msg,
        targetZone: req.role.zone,
      };
      throw err;
    }

    const meta = PROVIDER_METADATA[req.provider];
    if (meta.authMode === "jcode-oauth") {
      const prefix = buildDefaultHarnessPromptPrefix(req.role);
      yield* this.jcodeAdapter.run({
        ...req,
        prompt: `${prefix}\n\n${req.prompt}`,
      });
      return;
    }

    yield* this.directAdapter.run(req);
  }
}
