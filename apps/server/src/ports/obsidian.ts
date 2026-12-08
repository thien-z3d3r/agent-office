import type {
  AutonomyLevel,
  ObsidianCanvasEdge,
  ObsidianCanvasGraph,
  ObsidianCanvasNode,
  ObsidianCompoundLesson,
  ObsidianRunSummary,
  ObsidianVaultKpis,
  ObsidianVaultStatus,
  PipelineProfile,
  QaVerdict,
  RiskTier,
} from "@agent-office/protocol";

export type {
  ObsidianCanvasEdge,
  ObsidianCanvasGraph,
  ObsidianCanvasNode,
  ObsidianCompoundLesson,
  ObsidianRunSummary,
  ObsidianVaultKpis,
  ObsidianVaultStatus,
};

export interface CreateObsidianRunInput {
  title: string;
  ticketId: string;
  profile: PipelineProfile;
  goal: string;
  riskTier: RiskTier;
  autonomyLevel: AutonomyLevel;
  modelPrimary: string;
  budgetCapUsd: number;
  gitCheckpoint?: string;
}

export interface UpdateObsidianRunInput {
  status?: string;
  tokensInput?: number;
  tokensCached?: number;
  tokensOutput?: number;
  cacheHitPct?: number;
  costUsd?: number;
  durationMin?: number;
  retries?: number;
  qaVerdict?: QaVerdict;
  smartZoneOk?: boolean;
}

export interface ObsidianPipelinePort {
  getVaultStatus(): Promise<ObsidianVaultStatus>;
  getPipelineCanvas(
    profile?: "cloud" | "local"
  ): Promise<ObsidianCanvasGraph | null>;
  createRunNote(
    input: CreateObsidianRunInput
  ): Promise<{ runId: string; filePath: string } | null>;
  updateRunNote(
    runId: string,
    updates: UpdateObsidianRunInput,
    appendMarkdown?: string
  ): Promise<boolean>;
  appendCompoundLesson(input: {
    lesson: string;
    category: string;
    runId?: string;
  }): Promise<boolean>;
}
