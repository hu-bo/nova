import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  jsonValueSchema,
  messageSchema,
  toolOperationSchema,
  type Block,
  type Content,
  type JsonValue,
  type Message,
  type RuntimeEvent,
} from "@nova/agent-ui-contracts";

export const acpUpdateSchema = z.object({
  sessionId: z.string(),
  update: z
    .object({
      sessionUpdate: z.string(),
      messageId: z.string().optional(),
      content: jsonValueSchema.optional(),
      toolCallId: z.string().optional(),
      title: z.string().optional(),
      kind: z.string().optional(),
      status: z.enum(["pending", "in_progress", "completed", "failed"]).optional(),
      rawInput: jsonValueSchema.optional(),
      rawOutput: jsonValueSchema.optional(),
      used: z.number().int().nonnegative().optional(),
      size: z.number().int().positive().optional(),
      cost: jsonValueSchema.optional(),
    })
    .passthrough(),
});
export type AcpUpdate = z.infer<typeof acpUpdateSchema>["update"];
export const openCodeStateSchema = z.object({
  version: z.literal(1),
  sessionId: z.string(),
  cwd: z.string(),
  bindingKey: z.string(),
  turns: z.array(
    z.object({
      runId: z.string(),
      messageId: z.string(),
      inputId: z.string().optional(),
      text: z.string(),
      createdAt: z.string(),
      upstreamMessageId: z.string().optional(),
      attempted: z.boolean(),
      consumed: z.boolean(),
    }),
  ),
  messages: z.record(z.string(), messageSchema),
  tools: z.record(
    z.string(),
    z.object({
      runId: z.string(),
      messageId: z.string(),
      resultId: z.string(),
      operation: toolOperationSchema,
      name: z.string(),
      args: jsonValueSchema,
      content: z.array(jsonValueSchema),
    }),
  ),
  usage: z
    .object({
      runId: z.string(),
      inputTokens: z.number().int().nonnegative(),
      outputTokens: z.number().int().nonnegative(),
    })
    .optional(),
  sessionCost: jsonValueSchema.optional(),
  contextUsage: z
    .object({ used: z.number().int().nonnegative().optional(), size: z.number().int().positive().optional() })
    .optional(),
  diagnostic: z.string().optional(),
});
export type OpenCodeState = z.infer<typeof openCodeStateSchema>;

const textContentSchema = z.object({ type: z.literal("text"), text: z.string() });
const toolContentSchema = z.array(
  z
    .object({
      type: z.string(),
      content: jsonValueSchema.optional(),
      path: z.string().optional(),
      oldText: z.string().nullable().optional(),
      newText: z.string().optional(),
    })
    .passthrough(),
);
export function acpCodeChanges(content: JsonValue | undefined) {
  if (content === undefined) return [];
  return toolContentSchema.parse(content).flatMap((item) => {
    if (item.type !== "diff" || !item.path || item.newText === undefined) return [];
    return [{ path: item.path, oldText: item.oldText ?? "", newText: item.newText }];
  });
}

/** Rebuild chunk order on each load. Stable upstream IDs take precedence; old agents fall back to transcript order. */
export class OpenCodeProjection {
  private turn: number;
  private ordinal = 0;
  private lastKind = "";
  private lastUserId: string | undefined;
  private readonly replayText = new Map<string, string>();
  readonly users: string[] = [];
  readonly userIds: (string | undefined)[] = [];
  constructor(
    readonly state: OpenCodeState,
    readonly runId: string,
    readonly replay: boolean,
  ) {
    this.turn = replay ? -1 : state.turns.length - 1;
  }
  private event(type: "message.started" | "message.committed", message: Message): RuntimeEvent {
    return { runId: this.runId, type, payload: { message: structuredClone(message) } };
  }
  private message(role: Message["role"], blocks: Block[], id: string = randomUUID()): Message {
    return {
      id,
      runId: this.runId,
      sequence: "0",
      role,
      state: "streaming",
      blocks,
      createdAt: new Date().toISOString(),
    };
  }
  update(update: AcpUpdate): RuntimeEvent[] {
    const kind = update.sessionUpdate;
    if (kind === "user_message_chunk") {
      const content = textContentSchema.safeParse(update.content);
      if (!content.success) return [];
      if (this.lastKind !== "user" || (update.messageId && update.messageId !== this.lastUserId)) {
        if (this.replay) this.turn++;
        this.ordinal = 0;
        this.lastUserId = update.messageId;
        this.users[this.turn] = "";
        this.userIds[this.turn] = update.messageId;
      }
      const turn = this.state.turns[this.turn];
      if (!this.replay && turn && update.messageId) turn.upstreamMessageId = update.messageId;
      this.users[this.turn] = (this.users[this.turn] ?? "") + content.data.text;
      this.lastKind = "user";
      return [];
    }
    if (kind === "usage_update") {
      if (this.replay) return [];
      if (update.cost !== undefined) this.state.sessionCost = update.cost;
      this.state.contextUsage = { used: update.used, size: update.size };
      return [
        {
          runId: this.runId,
          type: "usage.changed",
          payload: { usage: { contextUsed: update.used, contextLimit: update.size } },
        },
      ];
    }
    const turn = this.state.turns[this.turn];
    // Historical turns are already durable. Never import another client's transcript into this Run.
    if (!turn || turn.runId !== this.runId) return [];
    if (kind === "agent_message_chunk" || kind === "agent_thought_chunk") {
      const parsed = textContentSchema.safeParse(update.content);
      if (!parsed.success) return [];
      const type = kind === "agent_thought_chunk" ? "thinking" : "text";
      if (this.lastKind !== type) this.ordinal++;
      const key = `${this.turn}:${update.messageId ?? "ordered"}:${this.ordinal}:${type}`;
      this.lastKind = type;
      const previous = this.state.messages[key];
      if (previous && previous.state !== "streaming") return [];
      const message = previous ?? this.message("assistant", [{ id: "text", type, text: "" }]);
      const block = message.blocks[0];
      if (!block || (block.type !== "text" && block.type !== "thinking"))
        throw new Error("ACP_INVALID_MESSAGE_MAPPING");
      const events: RuntimeEvent[] = [];
      if (!previous) {
        events.push(this.event("message.started", { ...message, blocks: [] }));
        events.push({
          runId: this.runId,
          type: "block.upsert",
          payload: { messageId: message.id, index: 0, block: structuredClone(block) },
        });
      }
      const text = parsed.data.text;
      if (this.replay) {
        const next = (this.replayText.get(key) ?? "") + text;
        this.replayText.set(key, next);
        if (block.text !== next)
          events.push({
            runId: this.runId,
            type: "text.reset",
            payload: { messageId: message.id, blockId: block.id, text: next },
          });
        message.blocks = [{ ...block, text: next }];
      } else {
        events.push({
          runId: this.runId,
          type: "text.delta",
          payload: { messageId: message.id, blockId: block.id, offset: block.text.length, text },
        });
        message.blocks = [{ ...block, text: block.text + text }];
      }
      this.state.messages[key] = message;
      if (events.length) message.state = "streaming";
      return events;
    }
    if (kind !== "tool_call" && kind !== "tool_call_update") return [];
    this.lastKind = "tool";
    const callId = update.toolCallId;
    if (!callId) throw new Error("ACP_TOOL_ID_REQUIRED");
    let tool = this.state.tools[callId];
    const events: RuntimeEvent[] = [];
    if (!tool) {
      const message = this.message("assistant", [
        {
          id: "call",
          type: "tool_call",
          callId,
          name: update.title ?? update.kind ?? "tool",
          args: update.rawInput ?? null,
        },
      ]);
      tool = {
        runId: this.runId,
        messageId: message.id,
        resultId: randomUUID(),
        operation: { id: randomUUID(), callId, state: "queued" },
        name: update.title ?? update.kind ?? "tool",
        args: update.rawInput ?? null,
        content: [],
      };
      this.state.tools[callId] = tool;
      this.state.messages["call:" + callId] = message;
      events.push(this.event("message.started", message));
    }
    if (tool.runId !== this.runId) return [];
    if (this.state.messages["result:" + callId]) return [];
    const callMessage = this.state.messages["call:" + callId];
    if (!callMessage) throw new Error("ACP_INVALID_TOOL_MAPPING");
    tool.name = update.title ?? tool.name;
    tool.args = update.rawInput ?? tool.args;
    const call: Block = { id: "call", type: "tool_call", callId, name: tool.name, args: tool.args };
    if (callMessage.state === "streaming" && JSON.stringify(callMessage.blocks[0]) !== JSON.stringify(call)) {
      callMessage.blocks = [call];
      callMessage.state = "streaming";
      events.push({
        runId: this.runId,
        type: "block.upsert",
        payload: { messageId: callMessage.id, index: 0, block: call },
      });
    }
    const states = { pending: "queued", in_progress: "running", completed: "succeeded", failed: "failed" } as const;
    const state = update.status ? states[update.status] : tool.operation.state;
    if (state !== tool.operation.state || !this.state.messages["result:" + callId]) {
      tool.operation = { ...tool.operation, state };
      events.push({ runId: this.runId, type: "tool.changed", payload: { operation: tool.operation } });
    }
    if (update.content !== undefined) tool.content = z.array(jsonValueSchema).parse(update.content);
    if (state === "succeeded" || state === "failed" || state === "denied" || state === "cancelled") {
      const content = toolContentSchema.parse(tool.content).flatMap<Content>((item, index) => {
        const text = textContentSchema.safeParse(item.content);
        if (item.type === "content" && text.success)
          return [{ id: "output:" + index, type: "text" as const, text: text.data.text }];
        return [];
      });
      for (const [index, change] of acpCodeChanges(tool.content).entries()) {
        const before = change.oldText ? change.oldText.split("\n") : [];
        const after = change.newText ? change.newText.split("\n") : [];
        const diff = [
          `--- ${change.path}`,
          `+++ ${change.path}`,
          `@@ -1,${before.length} +1,${after.length} @@`,
          ...before.map((line) => "-" + line),
          ...after.map((line) => "+" + line),
        ].join("\n");
        content.push({ id: "diff:" + index, type: "diff", path: change.path, diff });
      }
      if (update.rawOutput !== undefined && !content.length)
        content.push({
          id: "output",
          type: "text",
          text: typeof update.rawOutput === "string" ? update.rawOutput : JSON.stringify(update.rawOutput),
        });
      const prior = this.state.messages["result:" + callId];
      const result = this.message(
        "tool",
        [{ id: "result", type: "tool_result", callId, operationId: tool.operation.id, outcome: state, content }],
        tool.resultId,
      );
      result.state = "completed";
      result.createdAt = prior?.createdAt ?? result.createdAt;
      this.state.messages["result:" + callId] = result;
      if (!prior) events.push(this.event("message.committed", result));
    }
    return events;
  }
  complete(state: Message["state"] = "completed"): RuntimeEvent[] {
    return Object.values(this.state.messages)
      .filter((message) => message.runId === this.runId && message.state === "streaming")
      .map((message) => {
        message.state = state;
        return this.event("message.committed", message);
      });
  }
  settlePendingTools(): RuntimeEvent[] {
    return Object.entries(this.state.tools).flatMap(([callId, tool]) => {
      if (tool.runId !== this.runId || !["queued", "running"].includes(tool.operation.state)) return [];
      return this.update({
        sessionUpdate: "tool_call_update",
        toolCallId: callId,
        status: "failed",
        rawOutput: "OpenCode disconnected before confirming the tool result; its effects may be unknown.",
      });
    });
  }
}
