import assert from "node:assert/strict";
import test from "node:test";
import { configurationSchema } from "@nova/agent-ui-contracts";
import type { AgentMessage } from "@nnova/harness";
import { nativeSnapshot, type Checkpoint } from "../src/modules/runs/runtime-adapter.js";
import { repairNativeToolHistory } from "../src/modules/runs/session-checkpoint.js";

test("repairNativeToolHistory removes orphan results and closes interrupted calls", () => {
  const summaryMessage: AgentMessage = { role: "assistant", parts: [{ type: "text", text: "Summarized." }] };
  const messages: AgentMessage[] = [
    summaryMessage,
    {
      role: "tool",
      parts: [{ type: "tool-result", callId: "orphan", name: "read_file", status: "succeeded", value: "old" }],
    },
    { role: "assistant", parts: [{ type: "tool-call", callId: "interrupted", name: "write", input: {} }] },
    { role: "assistant", parts: [{ type: "tool-call", callId: "balanced", name: "read_file", input: {} }] },
    {
      role: "tool",
      parts: [{ type: "tool-result", callId: "balanced", name: "read_file", status: "succeeded", value: "ok" }],
    },
  ];
  const checkpoint: Checkpoint = {
    backendId: "nova",
    epoch: 1,
    configuration: configurationSchema.parse({}),
    nativeState: { messages, runs: [], summary: { text: "Earlier context.", throughMessage: 1 } },
    executions: [],
    interactions: [],
    approvals: [],
    reservedInputs: [],
  };

  const repaired = nativeSnapshot(repairNativeToolHistory(checkpoint), 0);
  const activeMessages = repaired.messages.slice(repaired.summary?.throughMessage ?? 0);
  const pending = new Set<string>();
  for (const message of activeMessages)
    for (const part of message.parts) {
      if (part.type === "tool-call") {
        assert.equal(pending.has(part.callId), false);
        pending.add(part.callId);
      } else if (part.type === "tool-result") {
        assert.equal(pending.delete(part.callId), true);
      }
    }

  assert.equal(pending.size, 0);
  assert.equal(repaired.summary?.throughMessage, 1);
  assert.deepEqual(repaired.messages[0], summaryMessage);
  assert.equal(
    activeMessages.some((message) =>
      message.parts.some((part) => part.type === "tool-result" && part.callId === "orphan"),
    ),
    false,
  );
  assert.equal(
    activeMessages.some((message) =>
      message.parts.some((part) => part.type === "tool-result" && part.callId === "interrupted" && part.status === "failed"),
    ),
    true,
  );
});
