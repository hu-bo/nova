import type { EventRetentionService } from "../events/index.js";
import { randomUUID } from "node:crypto";
import type { FastifyBaseLogger } from "fastify";
import type { Database } from "../../../database/index.js";
import type { JobRecord } from "../../jobs/postgres-job-store.js";
import type { UserModelProfilesService } from "../model-config/index.js";
import type { RemoteConnectionService } from "../remotes/index.js";
import type { RunnerConnections } from "../runners/index.js";
import type { RunnerLocalResources } from "../runners/index.js";
import type { UploadStorage } from "../attachments/index.js";
import type { ArtifactService } from "../artifacts/index.js";
import type { WebSearchConfig } from "@nova/tools/harness";
import { DomainError } from "../../shared/domain-error.js";
import type { RunClaim } from "./run.repository.js";
import { createRunService, type RunService } from "./run.service.js";
import "./nova-runtime.js";
import "./opencode-runtime.js";
import { runtimeAdapters } from "./runtime-adapter.js";
import type { InterruptionReason, RuntimeAdapter, RuntimeCommand } from "./runtime-adapter.js";
export class ConversationExecutor {
  private readonly repository: RunService;
  private readonly workerId = randomUUID();
  private readonly closing = new AbortController();
  private readonly active = new Set<Promise<void>>();
  constructor(
    private readonly deps: {
      db: Database;
      eventRetention: Pick<EventRetentionService, "retain">;
      models: UserModelProfilesService;
      remotes: RemoteConnectionService;
      runners: RunnerConnections;
      runnerReader: Pick<import("../runners/index.js").RunnerReader, "readWorkspace">;
      localResources: RunnerLocalResources;
      /** 产物服务（P1）：交付结算判定；未配置存储时不注入。 */
      artifacts?: ArtifactService | undefined;
      /** 联网搜索凭据：随 deps 透传给 NovaRuntime 安装 web_search（Tavily 调用封装在工具内）；未配置时不注入。 */
      webSearch?: WebSearchConfig | undefined;
      uploads: UploadStorage;
      logger: FastifyBaseLogger;
    },
  ) {
    this.repository = createRunService(deps.db);
  }
  /** 技能要求必须交付而本次 Run 没有 ready 产物时返回 true（§7 交付结算）。 */
  private async deliveryShortfall(claim: RunClaim): Promise<boolean> {
    if (!this.deps.artifacts) return false;
    const { checkpoint } = await this.repository.load(claim);
    if (!checkpoint.execution?.skill?.requirements?.requiresPublishing) return false;
    return !(await this.deps.artifacts.hasReadyArtifacts(claim.id));
  }
  async close() {
    this.closing.abort();
    await Promise.allSettled([...this.active]);
  }
  async recoverAndRetain() {
    await this.repository.recover();
    await this.deps.eventRetention.retain();
  }
  handle(job: JobRecord) {
    if (!job.aggregateId) throw new Error("Wake job is missing its conversation ID");
    const task = this.execute(job.aggregateId);
    this.active.add(task);
    void task.finally(() => this.active.delete(task)).catch(() => undefined);
    return task;
  }
  private async execute(conversationId: string) {
    if (this.closing.signal.aborted) return;
    const prepared = await this.repository.prepare(conversationId, this.workerId);
    if (!prepared) return;
    const claim: RunClaim = { id: prepared.run.id, conversationId, workerId: this.workerId, fence: prepared.run.fence };
    const logger = this.deps.logger.child({ conversationId, runId: claim.id, workerId: this.workerId });
    const controller = new AbortController();
    const deadline = prepared.run.deadlineAt?.getTime() ?? Date.now() + 30 * 60000;
    const signal = AbortSignal.any([
      controller.signal,
      this.closing.signal,
      AbortSignal.timeout(Math.max(1, deadline - Date.now())),
    ]);
    let monitoring = false;
    const timer = setInterval(() => {
      if (monitoring) return;
      monitoring = true;
      void (async () => {
        const run = await this.repository.watch(claim);
        if (!run) controller.abort(new Error("Run lease is no longer owned by this worker"));
        else if (run.state === "cancelling") controller.abort("cancel");
        else if (prepared.conversation.metadata.goal?.status === "active" && run.goalStatus === "paused")
          controller.abort("cancel");
        else if (!(await this.repository.heartbeat(claim))) controller.abort(new Error("Run lease heartbeat failed"));
      })()
        .catch((error: unknown) => controller.abort(error))
        .finally(() => {
          monitoring = false;
        });
    }, 1000);
    timer.unref();
    let adapter: RuntimeAdapter | undefined;
    try {
      if (prepared.run.state === "cancelling" && !(prepared.configuration.backendId === "opencode" && prepared.run.checkpoint?.submissionAttempted)) {
        await this.repository.finish(claim, "cancelled");
        return;
      }
      if (deadline <= Date.now()) {
        await this.repository.finish(claim, "timed_out", "RUN_DEADLINE");
        return;
      }
      if (prepared.command.kind === "recover" && prepared.run.checkpoint?.outcome) {
        const outcome = prepared.run.checkpoint.outcome;
        await this.repository.finish(claim, outcome.state, outcome.reason, outcome.detail);
        return;
      }
      const factory = runtimeAdapters.get(prepared.configuration.backendId)?.create;
      if (!factory) throw new Error("BACKEND_UNAVAILABLE");
      adapter = factory({ ...this.deps, logger, prepared, claim, repository: this.repository });
      let command: RuntimeCommand = prepared.command;
      const goal = prepared.conversation.metadata.goal;
      let iterations = goal?.iterations ?? 0;
      do {
        signal.throwIfAborted();
        if (goal?.status === "active" && command.kind === "start") {
          await this.repository.goalIteration(claim);
          iterations++;
        }
        const current = await this.repository.load(claim);
        const outcome = await adapter.execute(command, {
          runId: claim.id,
          signal,
          checkpoint: current.checkpoint,
          commit: async (batch) => {
            const state = await this.repository.load(claim);
            await this.repository.commit(
              claim,
              prepared.configuration.backendId === "opencode" ? null : state.revision,
              batch.checkpoint ?? state.checkpoint,
              batch.events,
              batch.consumedInputIds,
            );
          },
        });
        if (outcome.kind !== "completed") {
          await this.repository.suspend(claim, outcome.kind);
          return;
        }
        if (outcome.reason === "PERSISTENCE_FAILED") {
          await this.repository.releaseForRecovery(claim);
          return;
        }
        if (outcome.state !== "succeeded") {
          logger.warn({ state: outcome.state, reason: outcome.reason }, "Conversation run ended without success");
          await this.repository.finish(claim, outcome.state, outcome.reason, outcome.detail);
          return;
        }
        const checkpoint = await this.repository.load(claim);
        const goalStatus = checkpoint.projection?.goal;
        if (!goal || goalStatus?.status !== "active" || iterations >= goal.maxIterations) break;
        await adapter.dispose();
        adapter = factory({ ...this.deps, logger, prepared, claim, repository: this.repository });
        command = {
          kind: "start",
          messageId: randomUUID(),
          input: {
            blocks: [{ id: "text", type: "text", text: "继续推进当前目标，复核完成标准。满足后调用 finish_goal。" }],
            mode: "next_run",
          },
        };
      } while (!signal.aborted);
      const interruption = signal.aborted
        ? await adapter.cancel(claim.id, interruptionReason(signal, deadline))
        : undefined;
      // §7 窗口表末行：技能声明必须交付文件但 Run 结束前没有 ready 产物 → 宿主结算为交付失败，
      // 不能只根据模型「已生成」的文字判定成功。
      const delivery = await this.deliveryShortfall(claim);
      if (delivery && !signal.aborted) {
        logger.warn({ reason: "DELIVERY_UNFULFILLED" }, "Skill requires deliverables but no ready artifact exists");
        await this.repository.finish(claim, "failed", "DELIVERY_UNFULFILLED");
        return;
      }
      await this.repository.finish(claim, completionState(interruption));
    } catch (error) {
      const domainReason = error instanceof DomainError ? error.details?.reason : undefined;
      let reason = "EXECUTION_FAILED";
      if (typeof domainReason === "string") reason = domainReason;
      else if (error instanceof Error && "code" in error) reason = String(error.code);
      logger.error(
        { reason, errorName: error instanceof Error ? error.name : "UNKNOWN", aborted: signal.aborted },
        "Conversation execution failed",
      );
      let interruption: InterruptionReason | undefined;
      if (signal.aborted) {
        const reason = interruptionReason(signal, deadline);
        interruption = adapter ? await adapter.cancel(claim.id, reason) : reason;
      }
      await this.repository.finish(claim, failureState(interruption), reason);
    } finally {
      clearInterval(timer);
      await adapter?.dispose();
    }
  }
}
function interruptionReason(signal: AbortSignal, deadline: number): InterruptionReason {
  const reason: unknown = signal.reason;
  if (reason instanceof Error && reason.name === "TimeoutError") return "timeout";
  if (reason === "cancel") return "cancel";
  if (Date.now() >= deadline) return "timeout";
  return "error";
}
/** An interruption reason is the single source for terminal state precedence. */
function completionState(reason?: InterruptionReason) {
  if (reason === "cancel") return "cancelled";
  if (reason === "timeout") return "timed_out";
  if (reason === "error") return "failed";
  return "succeeded";
}
function failureState(reason?: InterruptionReason) {
  return completionState(reason === undefined ? "error" : reason);
}
