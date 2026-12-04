export { startConversationExecution } from "./execution-host.js";
import type { FastifyInstance } from "fastify";
import { registerRunRoutes } from "./run.routes.js";

// 实际路径 /api/runs/... 和 /api/decisions/...; 由 app.ts 在 /api 前缀下挂载.
export async function runsModule(app: FastifyInstance): Promise<void> {
  await app.register(registerRunRoutes, { prefix: "" });
}

// Conversation commands participate in the same aggregate transaction as runs.
export {
  runJournal,
  artifactSettlement,
  createArtifactSettlement,
  type ArtifactSettlement,
  type RunClaim,
  type RunJournal,
} from "./run.repository.js";
export {
  conversationView,
  effectiveCapabilities,
  emptyProjection,
  fingerprint,
  inputReceipt,
  messageDTO,
  publicInteraction,
  queuedInput,
} from "./run-dto.js";
export { runtimeAdapters } from "./runtime-adapter.js";
export { openCodeLocalDirectory, verifyOpenCodeVersion } from "./opencode-local.js";
export {
  OPENCODE_CONFIG_PATH,
  buildOpenCodeModelConfig,
  openCodeModelRef,
  type OpenCodeModelConfig,
} from "./opencode-model-config.js";
export { validateAgentProfile, acceptExecution, type AcceptedExecution, type PinnedExecution } from "./agent-profile.js";
export { runProjectionReader } from "./run-projection.repository.js";
export { readCheckpoint as readRunCheckpoint } from "./session-checkpoint.repository.js";
