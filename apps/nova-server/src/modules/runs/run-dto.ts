import { createHash } from "node:crypto";
import {
  configurationSchema,
  type Block,
  type Capabilities,
  type InputReceipt,
  type Interaction,
  type Message,
  type Snapshot,
} from "@nova/agent-ui-contracts";
import { projectToolContent } from "./tool-blocks.js";
import { runtimeAdapters, type Checkpoint } from "./runtime-adapter.js";
// 值以类型形式导入: 行类型由 $inferSelect 派生, 持久化访问仍归 repository 文件.
import type { conversations, messages, pendingInputs } from "../../../database/index.js";

export type ConversationRow = typeof conversations.$inferSelect;
export type MessageRow = typeof messages.$inferSelect;
export type PendingInputRow = typeof pendingInputs.$inferSelect;

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return "[" + value.map(canonicalJson).join(",") + "]";
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => a.localeCompare(b));
    return "{" + entries.map(([key, item]) => JSON.stringify(key) + ":" + canonicalJson(item)).join(",") + "}";
  }
  return JSON.stringify(value) ?? "null";
}

/** Store a fixed-size idempotency fingerprint independent of object key order. */
export function fingerprint(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("base64url");
}

export const conversationView = (conversation: ConversationRow) => ({
  id: conversation.id,
  title: conversation.title,
  mode: conversation.mode,
  projectId: conversation.projectId,
  ...(conversation.metadata.specId ? { specId: conversation.metadata.specId } : {}),
  epoch: conversation.contextEpoch,
  configuration: configurationSchema.parse(conversation.metadata.configuration ?? {}),
});

export const inputReceipt = (input: PendingInputRow): InputReceipt => ({
  id: input.id,
  state: input.status,
  ...(input.runId ? { runId: input.runId } : {}),
  ...(input.messageId ? { messageId: input.messageId } : {}),
});

export const queuedInput = (input: PendingInputRow) => ({
  ...inputReceipt(input),
  input: {
    blocks: input.payload.blocks,
    mode: input.mode,
    ...(input.payload.configuration ? { configuration: input.payload.configuration } : {}),
    ...(input.payload.skill ? { skill: input.payload.skill } : {}),
  },
});

export const messageDTO = (row: MessageRow): Message => ({
  id: row.id,
  runId: row.runId,
  sequence: row.sequence.toString(),
  role: row.role,
  state: row.state,
  blocks: row.blocks,
  createdAt: row.createdAt.toISOString(),
  ...(row.source ? { source: row.source } : {}),
  ...(row.skill ? { skill: row.skill } : {}),
});

export function effectiveCapabilities(conversation: ConversationRow, enabled = true): Capabilities {
  const environment = Boolean(conversation.metadata.binding || conversation.metadata.configuration?.remoteConnectionId);
  const backendId = conversation.metadata.configuration?.backendId ?? "nova";
  const backend = runtimeAdapters.get(backendId)?.capabilities;
  if (conversation.metadata.configuration?.agentProfile) return {
    tools: false, approval: false, question: false, steering: false,
    resume: enabled && Boolean(backend?.resume), compact: false, images: false, files: false,
  };
  return {
    tools: enabled && Boolean(backend?.tools),
    approval:
      enabled && Boolean(backend?.approval) &&
      (backendId === "nova" || (environment && conversation.metadata.configuration?.mode !== "plan")),
    question: enabled && Boolean(backend?.question),
    steering: enabled && Boolean(backend?.steering),
    resume: enabled && Boolean(backend?.resume),
    compact: enabled && Boolean(backend?.compact),
    images: enabled && Boolean(backend?.images),
    files: enabled && environment && Boolean(backend?.files),
  };
}

export const emptyProjection = (conversation: ConversationRow): Snapshot => ({
  conversation: conversationView(conversation),
  cursor: conversation.lastEventSequence.toString(),
  messages: [],
  beforeSequence: null,
  run: null,
  operations: [],
  interactions: [],
  pendingInputs: [],
  plan: conversation.metadata.plan ?? [],
  goal: conversation.metadata.goal ?? null,
  capabilities: effectiveCapabilities(conversation),
});

export function publicInteraction(interaction: Checkpoint["interactions"][number]): Interaction {
  const { response: _response, acceptedRevision: _revision, acpRequest: _request, ...view } = interaction;
  return view;
}

/** 权限拒绝和取消优先于底层成功/失败状态；残余未知结果按失败呈现。 */
export function publicOutcome(
  result: import("@nnova/harness").ExecutionRecord["result"],
): "failed" | "denied" | "cancelled" | null {
  if (result?.outcome === "unknown") return "failed";
  if (result?.error?.code === "TOOL_DENIED") return "denied";
  if (result?.error?.code === "CANCELLED") return "cancelled";
  return null;
}

/** Native parts keep stable identity; text block ids stay compatible with streaming offsets. */
export function nativeBlocks(
  parts: readonly import("@nnova/harness").MessagePart[],
  executions: readonly import("@nnova/harness").ExecutionRecord[],
  messageId: string,
): Block[] {
  let textIndex = 0;
  const fallbackBlockId = (part: (typeof parts)[number], index: number): string => {
    if (part.type === "text") {
      const ordinal = textIndex++;
      return ordinal === 0 ? "text" : "text:" + (ordinal + 1);
    }
    if (part.type === "tool-call") return "call:" + part.callId;
    if (part.type === "tool-result") return "result:" + part.callId;
    return "part:" + index;
  };
  return parts.map((part, index) => {
    const blockId = part.id ?? fallbackBlockId(part, index);
    if (part.type === "text") return { id: blockId, type: "text", text: part.text };
    if (part.type === "thinking") return { id: blockId, type: "thinking", text: part.text };
    if (part.type === "tool-call")
      return {
        id: blockId,
        type: "tool_call",
        callId: part.callId,
        name: part.name,
        args: part.name === "spec_update" ? {} : part.input,
      };
    if (part.type === "tool-result") {
      const execution =
        executions.find((entry) => entry.callId === part.callId && entry.executionId === messageId) ??
        executions.find((entry) => entry.callId === part.callId);
      return {
        id: blockId,
        type: "tool_result",
        callId: part.callId,
        operationId: execution?.executionId ?? messageId,
        outcome: publicOutcome(execution?.result) ?? part.status,
        content: projectToolContent(part.name, part.value),
      };
    }
    const { metadata: _metadata, ...publicPart } = part;
    return {
      id: blockId,
      type: "custom",
      name: part.type,
      data: JSON.parse(JSON.stringify(publicPart)),
      fallback: part.type === "source" ? (part.title ?? part.uri) : "Attachment",
    };
  });
}
