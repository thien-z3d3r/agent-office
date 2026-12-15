import crypto from "node:crypto";
import type {
  AgentEvent,
  ModelCatalogEntry,
  ProviderConfig,
  ProviderId,
} from "@agent-office/protocol";
import { resolveJcodeBinary } from "../../../config/load-config.ts";
import {
  PROVIDER_METADATA,
  validateRuntimeForProvider,
} from "../../../domain/providers.ts";
import { getJcodeToolsFlagForRole } from "../../../domain/roles.ts";
import type {
  AgentRunRequest,
  AgentRuntimePort,
  SecretStorePort,
} from "../../../ports/index.ts";
import {
  buildScrubbedJcodeEnv,
  clearJcodeAuthStatusCache,
  probeJcodeAuthStatus,
  type JcodeAuthEntry,
} from "./auth-probe.ts";
import { createJcodeAuthWatcher } from "./auth-watcher.ts";
import { parseJcodeNdjsonLineToEvents } from "./ndjson-parser.ts";
import {
  defaultLineStreamFactory,
  type JcodeLineStreamFactory,
} from "./stream.ts";
import { ensureSlimWorkerJcodeHome } from "./worker-home.ts";

export {
  buildScrubbedJcodeEnv,
  clearJcodeAuthStatusCache,
  createJcodeAuthWatcher,
  defaultLineStreamFactory,
  ensureSlimWorkerJcodeHome,
  parseJcodeNdjsonLineToEvents,
  probeJcodeAuthStatus,
  type JcodeAuthEntry,
  type JcodeLineStreamFactory,
};

export class JcodeRuntimeAdapter implements AgentRuntimePort {
  readonly kind = "jcode" as const;
  private readonly defaultBinary: string;
  private readonly secrets: SecretStorePort;
  private readonly streamFactory: JcodeLineStreamFactory;
  private readonly providerConfigs?: Partial<Record<ProviderId, ProviderConfig>>;
  private readonly options?: {
    onModelError?: (provider: ProviderId, model: string) => void;
    resolveModelEntry?: (
      provider: ProviderId,
      modelSpec: string
    ) => ModelCatalogEntry | undefined;
  };

  constructor(
    secrets: SecretStorePort,
    binary: string = resolveJcodeBinary(),
    streamFactory: JcodeLineStreamFactory = defaultLineStreamFactory,
    providerConfigs?: Partial<Record<ProviderId, ProviderConfig>>,
    options?: {
      onModelError?: (provider: ProviderId, model: string) => void;
      resolveModelEntry?: (
        provider: ProviderId,
        modelSpec: string
      ) => ModelCatalogEntry | undefined;
    }
  ) {
    this.secrets = secrets;
    this.defaultBinary = resolveJcodeBinary(binary);
    this.streamFactory = streamFactory;
    this.providerConfigs = providerConfigs;
    this.options = options;
  }

  async *run(req: AgentRunRequest): AsyncIterable<AgentEvent> {
    const uid = () => crypto.randomUUID();
    const provider = req.provider;
    try {
      validateRuntimeForProvider(provider, this.kind);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      yield {
        id: uid(),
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

    const providerMeta = PROVIDER_METADATA[provider];
    const providerCfg = this.providerConfigs?.[provider];
    const jcodeProvider = providerCfg?.jcodeProvider ?? providerMeta.jcodeProvider;
    const binary = providerCfg?.binary
      ? resolveJcodeBinary(providerCfg.binary)
      : this.defaultBinary;
    const toolsFlag = getJcodeToolsFlagForRole(req.role.id, req.role);
    const cliArgs = [
      "run",
      "--ndjson",
      "--quiet",
      "--no-update",
      "--no-selfdev",
      "--mcp-tools",
      "deferred",
      "-p",
      jcodeProvider,
      "-C",
      req.worktreePath,
      ...(toolsFlag ? ["--tools", toolsFlag] : []),
    ];
    const rawModel = req.model?.trim();
    const resolvedEntry =
      rawModel && this.options?.resolveModelEntry
        ? this.options.resolveModelEntry(provider, rawModel)
        : undefined;
    const model = resolvedEntry?.id ?? rawModel;
    if (model) {
      cliArgs.push("-m", model);
    }
    cliArgs.push(req.prompt);

    const env = buildScrubbedJcodeEnv(process.env);
    if (providerMeta.authMode === "api-key") {
      const secret = this.secrets.getSecret(providerMeta.envKey);
      if (secret && secret.trim()) {
        env[providerMeta.envKey] = secret;
      }
    }
    env["JCODE_NO_TELEMETRY"] = "1";
    env["DO_NOT_TRACK"] = "1";
    if (process.env["OFFICE_DISABLE_SLIM_JCODE_HOME"] === "1") {
      delete env["JCODE_HOME"];
    } else {
      const workerHome = ensureSlimWorkerJcodeHome();
      if (workerHome) {
        env["JCODE_HOME"] = workerHome;
      }
    }

    yield {
      id: uid(),
      ts: Date.now(),
      t: "agent.status",
      agentId: req.role.id,
      runId: req.runId,
      ticketId: req.ticket.id,
      status: "thinking",
      detail: `Running jcode (-p ${jcodeProvider}${toolsFlag ? ` --tools ${toolsFlag}` : ""})`,
      targetZone: req.role.zone,
    };

    let emittedStreamError = false;
    try {
      const streamState = { streamedText: false };
      let streamErrorDetail: string | null = null;
      for await (const line of this.streamFactory({
        binary,
        cliArgs,
        cwd: req.worktreePath,
        env,
        signal: req.signal,
      })) {
        const mapped = parseJcodeNdjsonLineToEvents(
          line,
          {
            agentId: req.role.id,
            runId: req.runId,
            ticketId: req.ticket.id,
            provider,
            zone: req.role.zone,
          },
          streamState
        );
        for (const ev of mapped) {
          if (ev.t === "agent.status" && ev.status === "error") {
            streamErrorDetail = ev.detail ?? "jcode stream error";
            emittedStreamError = true;
          }
          yield ev;
        }
      }

      if (streamErrorDetail) {
        throw new Error(streamErrorDetail);
      }

      yield {
        id: uid(),
        ts: Date.now(),
        t: "agent.status",
        agentId: req.role.id,
        runId: req.runId,
        ticketId: req.ticket.id,
        status: "done",
        detail: `jcode (${jcodeProvider}) completed stage ${req.ticket.stage}`,
        targetZone: req.role.zone,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (
        model &&
        /model.*not found|unknown model|invalid model/i.test(msg)
      ) {
        this.options?.onModelError?.(provider, model);
      }
      if (!emittedStreamError) {
        yield {
          id: uid(),
          ts: Date.now(),
          t: "agent.status",
          agentId: req.role.id,
          runId: req.runId,
          ticketId: req.ticket.id,
          status: "error",
          detail: `jcode (${jcodeProvider}) error: ${msg}`,
          targetZone: req.role.zone,
        };
      }
      throw err;
    }
  }
}
