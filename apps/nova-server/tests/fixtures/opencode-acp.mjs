import { createInterface } from "node:readline";
import { readFile, writeFile, appendFile } from "node:fs/promises";
const scenario = process.argv[2] ?? "normal";
// 模型选项可由测试注入，用于断言 Nova 模型行 ID 映射后的 OpenCode 引用。
const modelOption = process.env.NOVA_TEST_ACP_MODEL ?? "mock/model";
const send = (value) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...value }) + "\n");
const reply = (id, result) => send({ id, result });
const update = (update) => send({ method: "session/update", params: { sessionId: "session", update } });
const session = {
  sessionId: "session",
  configOptions: [
    { id: "model", category: "model", options: [{ group: "mock", options: [{ value: modelOption }] }] },
    { id: "mode", category: "mode", options: [{ value: "build" }] },
  ],
};
let transcript = [];
try {
  transcript = JSON.parse(await readFile("transcript.json", "utf8"));
} catch {}
let promptId;
let callId;
let denied = false;
function record(value) {
  transcript.push(value);
  update(value);
}
async function complete(stopReason = "end_turn") {
  record({
    sessionUpdate: "tool_call_update",
    toolCallId: callId,
    status: denied || stopReason === "cancelled" ? "failed" : "completed",
    rawOutput: denied ? "Permission denied" : "result",
  });
  record({
    sessionUpdate: "agent_message_chunk",
    messageId: `answer-${transcript.length}`,
    content: { type: "text", text: "Done 😀" },
  });
  await writeFile("transcript.json", JSON.stringify(transcript));
  update({ sessionUpdate: "usage_update", used: 15, size: 1000, cost: { amount: 0.01, currency: "USD" } });
  reply(promptId, { stopReason, usage: { inputTokens: 11, outputTokens: 4, totalTokens: 15 } });
}
createInterface({ input: process.stdin }).on("line", async (line) => {
  const frame = JSON.parse(line);
  if (frame.method === "initialize")
    return reply(frame.id, {
      protocolVersion: 1,
      agentInfo: { name: "OpenCode", version: scenario === "wrong-version" ? "1.19.6" : "2.4.4" },
      agentCapabilities: { loadSession: true },
    });
  if (frame.method === "session/new") return reply(frame.id, session);
  if (frame.method === "session/load") {
    for (const item of transcript) update(item);
    return reply(frame.id, session);
  }
  if (frame.method === "session/set_config_option") {
    await appendFile("config.json", JSON.stringify(frame.params) + "\n");
    return reply(frame.id, {});
  }
  if (frame.method === "session/prompt") {
    promptId = frame.id;
    await appendFile("submissions.jsonl", JSON.stringify(frame.params) + "\n");
    const text = frame.params.prompt
      .filter((block) => block.type === "text" && !block.annotations)
      .map((block) => block.text)
      .join("\n");
    record({
      sessionUpdate: "user_message_chunk",
      messageId: `user-${transcript.length}`,
      content: { type: "text", text },
    });
    record({
      sessionUpdate: "agent_thought_chunk",
      messageId: `thought-${transcript.length}`,
      content: { type: "text", text: "Thinking" },
    });
    callId = `call-${transcript.length}`;
    record({
      sessionUpdate: "tool_call",
      toolCallId: callId,
      title: "Write fixture",
      kind: "execute",
      status: "in_progress",
      rawInput: { command: "fixture" },
    });
    await writeFile("transcript.json", JSON.stringify(transcript));
    if (scenario === "drop") {
      process.stderr.write("fixture connection lost\n");
      return process.exit(0);
    }
    if (scenario === "cancel") return;
    send({
      id: "permission",
      method: "session/request_permission",
      params: {
        sessionId: "session",
        toolCall: { toolCallId: callId, title: "Write fixture", rawInput: { command: "fixture" } },
        options: [
          { optionId: "once", kind: "allow_once" },
          { optionId: "always", kind: "allow_always" },
          { optionId: "reject", kind: "reject_once" },
        ],
      },
    });
    return;
  }
  if (frame.method === "session/cancel") return complete("cancelled");
  if (frame.id === "permission") {
    if (frame.result?.outcome.outcome === "cancelled") return;
    denied = frame.result?.outcome.optionId !== "once";
    if (!denied) await appendFile("effect.txt", "once\n");
    return complete();
  }
});
process.stdin.on("end", () => process.exit(0));
