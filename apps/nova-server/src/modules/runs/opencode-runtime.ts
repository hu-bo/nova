import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";
import { OPENCODE_CAPABILITIES, jsonValueSchema, type JsonValue, type RuntimeEvent } from "@nova/agent-ui-contracts";
import { skillView } from "../skills/index.js";
import { OpenCodeAcp, AcpError, type AcpRequestId } from "./opencode-acp.js";
import { openCodeLocalDirectory, openCodeVersionSchema } from "./opencode-local.js";
import { OPENCODE_CONFIG_PATH, buildOpenCodeModelConfig, openCodeModelRef } from "./opencode-model-config.js";
import {
  acpUpdateSchema,
  acpCodeChanges,
  openCodeStateSchema,
  OpenCodeProjection,
  type OpenCodeState,
} from "./opencode-projection.js";
import {
  runtimeAdapters,
  type RuntimeAdapter,
  type RuntimeCommand,
  type RuntimeContext,
  type RuntimeDependencies,
  type InterruptionReason,
  type RuntimeOutcome,
} from "./runtime-adapter.js";

const initializeSchema = z.object({
  protocolVersion: z.literal(1),
  agentInfo: z.object({ version: openCodeVersionSchema }),
  agentCapabilities: z.object({ loadSession: z.literal(true) }),
});
const configValueSchema = z.object({ value: z.string() });
const selectOptionsSchema = z
  .union([z.array(configValueSchema), z.array(z.object({ group: z.string(), options: z.array(configValueSchema) }))])
  .transform((options) => options.flatMap((option) => ("options" in option ? option.options : [option])));
const sessionSchema = z.object({
  sessionId: z.string().optional(),
  configOptions: z
    .array(
      z
        .object({
          id: z.string(),
          category: z.string().optional(),
          options: selectOptionsSchema.optional(),
        })
        .passthrough(),
    )
    .optional(),
  modes: z.object({ availableModes: z.array(z.object({ id: z.string() }).passthrough()) }).optional(),
  models: z.object({ availableModels: z.array(z.object({ modelId: z.string() }).passthrough()) }).optional(),
});
const permissionSchema = z.object({
  sessionId: z.string(),
  toolCall: z
    .object({
      toolCallId: z.string(),
      title: z.string().optional(),
      kind: z.string().optional(),
      rawInput: jsonValueSchema.optional(),
      content: jsonValueSchema.optional(),
    })
    .passthrough(),
  options: z.array(z.object({ optionId: z.string(), kind: z.string() })),
});
const promptResultSchema = z.object({
  stopReason: z.string(),
  usage: z
    .object({ inputTokens: z.number().int().nonnegative(), outputTokens: z.number().int().nonnegative() })
    .passthrough()
    .optional(),
});
type OpenCodeDependencies = {
  prepared: {
    binding: RuntimeDependencies["prepared"]["binding"];
    conversation: Pick<RuntimeDependencies["prepared"]["conversation"], "ownerUserId">;
    run: Pick<RuntimeDependencies["prepared"]["run"], "deadlineAt">;
  };
  claim: RuntimeDependencies["claim"];
  repository: Pick<RuntimeDependencies["repository"], "load" | "interactionResponse">;
  runnerReader: RuntimeDependencies["runnerReader"];
  models: Pick<RuntimeDependencies["models"], "listCredentialCatalog">;
  remotes: Pick<RuntimeDependencies["remotes"], "execute" | "withCommand" | "writeManagedFile">;
  logger: Pick<RuntimeDependencies["logger"], "warn">;
};

export class OpenCodeRuntime implements RuntimeAdapter {
  private channel?: OpenCodeAcp;
  private state?: OpenCodeState;
  private context?: RuntimeContext;
  private queue: Promise<void> = Promise.resolve();
  private readonly closing = new AbortController();
  private confirmedCancellation = false;
  private promptActive = false;
  private submittedPrompt = false;
  constructor(
    private readonly deps: OpenCodeDependencies,
    private readonly connect: (...args: ConstructorParameters<typeof OpenCodeAcp>) => OpenCodeAcp = (...args) =>
      new OpenCodeAcp(...args),
  ) {}
  private serialize(action: () => Promise<void>) {
    const next = this.queue.then(action);
    this.queue = next;
    return next;
  }
  private async save(events: RuntimeEvent[] = [], consumedInputIds: string[] = []) {
    const context = this.context;
    if (!context || !this.state) throw new Error("ACP_NOT_READY");
    context.checkpoint.nativeState = jsonValueSchema.parse(this.state);
    try {
      await context.commit({ checkpoint: context.checkpoint, events, consumedInputIds });
    } catch {
      throw new AcpError("PERSISTENCE_FAILED");
    }
    context.checkpoint.reservedInputs = context.checkpoint.reservedInputs.filter(
      (input) => !consumedInputIds.includes(input.id),
    );
  }
  private async permission(id: AcpRequestId, method: string, params: JsonValue): Promise<JsonValue> {
    if (method !== "session/request_permission") throw new AcpError("ACP_UNSUPPORTED_CLIENT_REQUEST");
    const request = permissionSchema.parse(params);
    if (request.sessionId !== this.state?.sessionId || !this.promptActive) return { outcome: { outcome: "cancelled" } };
    const allow = request.options.find((option) => option.kind === "allow_once");
    const reject = request.options.find((option) => option.kind === "reject_once");
    if (!allow || !reject) throw new AcpError("ACP_PERMISSION_OPTIONS_UNSUPPORTED");
    const interactionId = randomUUID();
    await this.serialize(async () => {
      const context = this.context!;
      const interaction = {
        id: interactionId,
        kind: "approval" as const,
        state: "pending" as const,
        revision: 1,
        callId: request.toolCall.toolCallId,
        toolName: request.toolCall.title ?? request.toolCall.kind ?? "OpenCode tool",
        risk: request.toolCall.kind === "read" ? ("read" as const) : ("exec" as const),
        args: request.toolCall.rawInput ?? null,
        allowedScopes: ["once" as const],
        codeChanges: acpCodeChanges(request.toolCall.content),
        expiresAt: this.deps.prepared.run.deadlineAt?.toISOString(),
      };
      context.checkpoint.interactions.push({
        ...interaction,
        acpRequest: { id, allow: allow.optionId, reject: reject.optionId },
      });
      await this.save([{ runId: context.runId, type: "interaction.changed", payload: { interaction } }]);
    });
    const signal = AbortSignal.any([this.context!.signal, this.closing.signal]);
    while (!signal.aborted) {
      const response = await this.deps.repository.interactionResponse(this.deps.claim, interactionId);
      if (signal.aborted) return { outcome: { outcome: "cancelled" } };
      if (response?.kind === "approval")
        return {
          outcome: { outcome: "selected", optionId: response.decision === "allow" ? allow.optionId : reject.optionId },
        };
      await delay(250, undefined, { signal }).catch(() => undefined);
    }
    return { outcome: { outcome: "cancelled" } };
  }
  async execute(command: RuntimeCommand, context: RuntimeContext): Promise<RuntimeOutcome> {
    this.submittedPrompt = Boolean(context.checkpoint.submissionAttempted);
    const abortStartup = () => {
      if (!this.promptActive) void this.channel?.close();
    };
    context.signal.addEventListener("abort", abortStartup, { once: true });
    try {
      return await this.executeTurn(command, context);
    } catch (error) {
      if (error instanceof AcpError && error.code === "PERSISTENCE_FAILED") {
        await this.channel?.close();
        return { kind: "completed", state: "failed", reason: "PERSISTENCE_FAILED" };
      }
      throw error;
    } finally {
      context.signal.removeEventListener("abort", abortStartup);
    }
  }
  private async executeTurn(command: RuntimeCommand, context: RuntimeContext): Promise<RuntimeOutcome> {
    context.signal.throwIfAborted();
    this.context = context;
    const { prepared } = this.deps;
    const binding = prepared.binding;
    if (binding?.remoteConnectionId) {
      const owner = prepared.conversation.ownerUserId;
      const version = await this.deps.remotes.execute(
        binding.remoteConnectionId,
        owner,
        binding.canonicalCwd,
        "opencode",
        ["--version"],
        context.signal,
        10000,
      );
      if (version.exitCode === 127) throw new AcpError("OPENCODE_NOT_INSTALLED");
      if (version.exitCode !== 0 || !openCodeVersionSchema.safeParse(version.stdout).success)
        throw new AcpError("OPENCODE_VERSION_REQUIRED");
      // 下发 Nova 模型目录到执行机全局配置：OpenCode 会话的可选项与凭据以服务端目录为准（覆盖语义）。
      // Nova 后端模型行 ID 在这里映射为 OpenCode 引用；旧会话的 free-form 引用原样透传给会话校验。
      const catalog = await this.deps.models.listCredentialCatalog(owner);
      const configured = context.checkpoint.configuration.modelId;
      const selected = catalog.find((entry) => entry.modelId === configured);
      const modelRef = selected ? openCodeModelRef(selected) : configured;
      await this.deps.remotes.writeManagedFile(
        binding.remoteConnectionId,
        owner,
        OPENCODE_CONFIG_PATH,
        buildOpenCodeModelConfig(catalog, modelRef).content,
        context.signal,
      );
      return this.deps.remotes.withCommand(
        binding.remoteConnectionId,
        owner,
        binding.canonicalCwd,
        "opencode",
        ["acp"],
        (channel, cwd) => this.executeSession(command, context, cwd, channel, modelRef),
        this.closing.signal,
        Math.max(1, (prepared.run.deadlineAt?.getTime() ?? Date.now() + 30 * 60000) - Date.now()),
      );
    }
    const cwd = await openCodeLocalDirectory(binding);
    // The durable Runner registration supplies ownership even when API and Worker are separate processes.
    const runner = binding?.runnerId
      ? await this.deps.runnerReader.readWorkspace({
          id: binding.runnerId,
          ownerUserId: prepared.conversation.ownerUserId,
        })
      : undefined;
    if (!runner || runner.workspaceId !== binding?.workspaceId) throw new AcpError("OPENCODE_WORKSPACE_CHANGED");
    if (!binding) throw new AcpError("OPENCODE_LOCAL_WORKSPACE_REQUIRED");
    return this.executeSession(command, context, cwd);
  }
  private async executeSession(
    command: RuntimeCommand,
    context: RuntimeContext,
    cwd: string,
    channel?: import("ssh2").ClientChannel,
    modelRef?: string | null,
  ): Promise<RuntimeOutcome> {
    context.signal.throwIfAborted();
    const binding = this.deps.prepared.binding;
    if (!binding) throw new AcpError("OPENCODE_WORKSPACE_CHANGED");
    const bindingKey = `${binding.id}:${binding.revision}:${context.checkpoint.epoch}`;
    const existing = openCodeStateSchema.safeParse(context.checkpoint.nativeState);
    if (existing.success && (existing.data.cwd !== cwd || existing.data.bindingKey !== bindingKey))
      throw new AcpError("OPENCODE_CONTEXT_CHANGED");
    const replay: Parameters<OpenCodeProjection["update"]>[0][] = [];
    let projector: OpenCodeProjection | undefined;
    let loading = true;
    this.channel = this.connect(
      channel ?? cwd,
      async (method, params) => {
        if (method !== "session/update") return;
        const frame = acpUpdateSchema.parse(params);
        if (this.state && frame.sessionId !== this.state.sessionId) throw new AcpError("ACP_SESSION_MISMATCH");
        if (loading) {
          if (replay.length >= 100000) throw new AcpError("ACP_REPLAY_LIMIT");
          replay.push(frame.update);
          return;
        }
        await this.serialize(async () => {
          await this.save(projector!.update(frame.update));
        });
      },
      (id, method, params) => this.permission(id, method, params),
    );
    initializeSchema.parse(
      await this.channel.request("initialize", {
        protocolVersion: 1,
        clientCapabilities: {},
        clientInfo: { name: "nova", version: "0.1.0" },
      }),
    );
    let session: z.infer<typeof sessionSchema>;
    if (existing.success) {
      this.state = existing.data;
      session = sessionSchema.parse(
        await this.channel.request("session/load", { sessionId: this.state.sessionId, cwd, mcpServers: [] }, 60000),
      );
    } else {
      if (command.kind === "recover") throw new AcpError("ACP_RECOVERY_SESSION_MISSING");
      session = sessionSchema.parse(await this.channel.request("session/new", { cwd, mcpServers: [] }));
      if (!session.sessionId) throw new AcpError("ACP_SESSION_ID_REQUIRED");
      this.state = { version: 1, sessionId: session.sessionId, cwd, bindingKey, turns: [], messages: {}, tools: {} };
      await this.save();
    }
    if (command.kind === "recover") {
      const recovered = structuredClone(this.state);
      const projection = new OpenCodeProjection(recovered, context.runId, true);
      const events = replay.flatMap((update) => projection.update(update));
      const index = recovered.turns.findIndex((turn) => turn.runId === context.runId);
      const turn = recovered.turns[index];
      if (
        turn &&
        projection.users.length === recovered.turns.length &&
        projection.users[index] === turn.text &&
        (!turn.upstreamMessageId || turn.upstreamMessageId === projection.userIds[index])
      ) {
        this.state = recovered;
        const inputEvents = this.consumeInput();
        await this.save(
          [...inputEvents.events, ...events, ...projection.settlePendingTools(), ...projection.complete("failed")],
          inputEvents.ids,
        );
      } else {
        const saved = new OpenCodeProjection(this.state, context.runId, false);
        await this.save([...saved.settlePendingTools(), ...saved.complete("failed")]);
      }
      await this.expireInteractions();
      return { kind: "completed", state: "failed", reason: "OPENCODE_RUN_INTERRUPTED" };
    }
    const modelId = modelRef === undefined ? context.checkpoint.configuration.modelId : modelRef;
    if (modelId) {
      const modelOption = session.configOptions?.find((option) => option.category === "model" || option.id === "model");
      if (modelOption) {
        if (!modelOption.options?.some((option) => option.value === modelId))
          throw new AcpError("OPENCODE_MODEL_UNAVAILABLE");
        await this.channel.request("session/set_config_option", {
          sessionId: this.state.sessionId,
          configId: modelOption.id,
          value: modelId,
        });
      } else {
        if (!session.models?.availableModels.some((model) => model.modelId === modelId))
          throw new AcpError("OPENCODE_MODEL_UNAVAILABLE");
        await this.channel.request("session/set_model", { sessionId: this.state.sessionId, modelId });
      }
    }
    const modeOption = session.configOptions?.find((option) => option.category === "mode" || option.id === "mode");
    if (modeOption?.options?.some((option) => option.value === "build"))
      await this.channel.request("session/set_config_option", {
        sessionId: this.state.sessionId,
        configId: modeOption.id,
        value: "build",
      });
    else if (session.modes?.availableModes.some((mode) => mode.id === "build"))
      await this.channel.request("session/set_mode", { sessionId: this.state.sessionId, modeId: "build" });
    else throw new AcpError("OPENCODE_BUILD_MODE_UNAVAILABLE");
    if (command.input.blocks.some((block) => block.type !== "text")) throw new AcpError("OPENCODE_TEXT_REQUIRED");
    const text = command.input.blocks.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("\n");
    const reserved = context.checkpoint.reservedInputs.find((input) => input.messageId === command.messageId);
    const createdAt = new Date().toISOString();
    this.state.turns.push({
      runId: context.runId,
      messageId: command.messageId,
      ...(reserved ? { inputId: reserved.id } : {}),
      text,
      createdAt,
      attempted: true,
      consumed: false,
    });
    projector = new OpenCodeProjection(this.state, context.runId, false);
    loading = false;
    // This commit must succeed before any bytes of session/prompt can reach the child process.
    context.checkpoint.submissionAttempted = true;
    await this.save([
      {
        runId: context.runId,
        type: "message.started",
        payload: {
          message: {
            id: command.messageId,
            runId: context.runId,
            sequence: "0",
            role: "user",
            state: "streaming",
            blocks: command.input.blocks,
            createdAt,
          },
        },
      },
    ]);
    const prompt: JsonValue[] = [{ type: "text", text }];
    const skill = context.checkpoint.execution?.skill;
    if (skill) prompt.push({ type: "text", text: skill.content, annotations: { audience: ["assistant"] } });
    const abort = () => {
      if (context.signal.reason instanceof Error && context.signal.reason.name !== "TimeoutError") {
        void this.channel?.close();
        return;
      }
      try {
        this.channel?.notify("session/cancel", { sessionId: this.state!.sessionId });
      } catch {
        /* A closed channel is settled below. */
      }
    };
    this.promptActive = true;
    context.signal.addEventListener("abort", abort, { once: true });
    let cancelTimer: NodeJS.Timeout | undefined;
    const boundCancellation = () => {
      cancelTimer = setTimeout(() => {
        void this.channel?.close();
      }, 5000);
    };
    context.signal.addEventListener("abort", boundCancellation, { once: true });
    try {
      context.signal.throwIfAborted();
      this.submittedPrompt = true;
      const result = promptResultSchema.parse(
        await this.channel.request("session/prompt", { sessionId: this.state.sessionId, prompt }, 0),
      );
      await this.queue;
      this.confirmedCancellation = result.stopReason === "cancelled";
      if (result.usage)
        this.state.usage = {
          runId: context.runId,
          inputTokens: result.usage.inputTokens,
          outputTokens: result.usage.outputTokens,
        };
      const consumed = this.consumeInput();
      const unresolvedTools = Object.values(this.state.tools).some(
        (tool) => tool.runId === context.runId && ["queued", "running"].includes(tool.operation.state),
      );
      const events = [
        ...consumed.events,
        ...projector.settlePendingTools(),
        ...projector.complete(this.confirmedCancellation ? "cancelled" : "completed"),
      ];
      if (result.usage)
        events.push({
          runId: context.runId,
          type: "usage.changed",
          payload: {
            usage: {
              inputTokens: result.usage.inputTokens,
              outputTokens: result.usage.outputTokens,
              contextUsed: this.state.contextUsage?.used,
              contextLimit: this.state.contextUsage?.size,
            },
          },
        });
      let outcome: RuntimeOutcome = { kind: "completed", state: "succeeded" };
      if (context.signal.reason instanceof Error && context.signal.reason.name === "TimeoutError")
        outcome = { kind: "completed", state: "timed_out", reason: "RUN_DEADLINE" };
      else if (this.confirmedCancellation) outcome = { kind: "completed", state: "cancelled" };
      else if (context.signal.aborted)
        outcome = { kind: "completed", state: "failed", reason: "OPENCODE_CANCEL_UNCONFIRMED" };
      else if (result.stopReason !== "end_turn")
        outcome = { kind: "completed", state: "failed", reason: "OPENCODE_" + result.stopReason.toUpperCase() };
      else if (unresolvedTools)
        outcome = { kind: "completed", state: "failed", reason: "OPENCODE_TOOL_RESULT_UNKNOWN" };
      context.checkpoint.outcome = outcome;
      await this.save(events, consumed.ids);
      await this.expireInteractions();
      return outcome;
    } catch (error) {
      this.deps.logger.warn(
        {
          code: error instanceof AcpError ? error.code : "OPENCODE_EXECUTION_FAILED",
          stderrCaptured: Boolean(this.channel.diagnostic),
        },
        "OpenCode ACP interrupted",
      );
      await this.queue.catch(() => undefined);
      if (error instanceof AcpError && error.code === "PERSISTENCE_FAILED") throw error;
      this.state.diagnostic = this.channel.diagnostic;
      // Preserve acquired evidence, without claiming the input was consumed or the tools succeeded.
      await this.save([...projector.settlePendingTools(), ...projector.complete("failed")]);
      throw error;
    } finally {
      this.promptActive = false;
      clearTimeout(cancelTimer);
      context.signal.removeEventListener("abort", abort);
      context.signal.removeEventListener("abort", boundCancellation);
    }
  }
  private consumeInput(): { events: RuntimeEvent[]; ids: string[] } {
    const turn = this.state!.turns.find((turn) => turn.runId === this.context!.runId);
    if (!turn || turn.consumed) return { events: [], ids: [] };
    turn.consumed = true;
    const skill = this.context!.checkpoint.execution?.skill;
    return {
      events: [
        {
          runId: turn.runId,
          type: "message.committed",
          payload: {
            message: {
              id: turn.messageId,
              runId: turn.runId,
              sequence: "0",
              role: "user",
              state: "completed",
              blocks: [{ id: "text", type: "text", text: turn.text }],
              createdAt: turn.createdAt,
              ...(skill ? { skill: skillView(skill) } : {}),
            },
          },
        },
      ],
      ids: turn.inputId ? [turn.inputId] : [],
    };
  }
  private async expireInteractions() {
    const current = await this.deps.repository.load(this.deps.claim);
    this.context!.checkpoint.interactions = current.checkpoint.interactions.map((interaction) =>
      interaction.state === "pending"
        ? { ...interaction, state: "cancelled", revision: interaction.revision + 1 }
        : interaction,
    );
    await this.save(
      this.context!.checkpoint.interactions.filter((interaction) => interaction.state === "cancelled").map(
        ({ acpRequest: _request, response: _response, acceptedRevision: _revision, ...interaction }) => ({
          runId: this.context!.runId,
          type: "interaction.changed",
          payload: { interaction },
        }),
      ),
    );
  }
  async cancel(_runId: string, reason: InterruptionReason): Promise<InterruptionReason> {
    if (reason === "cancel" && this.submittedPrompt && !this.confirmedCancellation) return "error";
    return reason;
  }
  async dispose() {
    this.closing.abort();
    await this.channel?.close();
  }
}
runtimeAdapters.set("opencode", { create: (deps) => new OpenCodeRuntime(deps), capabilities: OPENCODE_CAPABILITIES });
