import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import {
  Context,
  admission,
  modelRouter,
  type Admission,
  type ModelChunk,
  type ModelStepRequest,
} from "@nnova/harness";
import {
  aiSdkModelPlugin,
  mergeModelParameters,
  modelParametersSchema,
  type AiSdkModelConfig,
  type ConnectionType,
} from "../src/index.js";
import { z } from "zod";
const frame = (value: unknown) => "data: " + JSON.stringify(value) + "\n\n";
const chat = () =>
  frame({
    choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  });
const responses = () =>
  [
    { type: "response.created", response: { id: "resp", created_at: 1, model: "fixture" } },
    { type: "response.output_item.added", output_index: 0, item: { type: "message", id: "msg" } },
    { type: "response.output_text.delta", item_id: "msg", delta: "ok" },
    { type: "response.completed", response: { usage: { input_tokens: 10, output_tokens: 5 } } },
  ]
    .map(frame)
    .join("");
const anthropic = () =>
  [
    {
      type: "message_start",
      message: {
        id: "msg",
        type: "message",
        role: "assistant",
        model: "fixture",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: "message_stop" },
  ]
    .map(frame)
    .join("");
async function adapter(
  t: TestContext,
  connectionType: ConnectionType,
  fetch: typeof globalThis.fetch,
  patch: Partial<AiSdkModelConfig["models"][number]> = {},
) {
  const context = new Context("kernel", { builtins: new Map([[admission.id, "kernel"]]) });
  const resources: Admission = {
    tryAcquire(claims) {
      return { claims, released: false, release() {} };
    },
    async acquire(claims) {
      return { claims, released: false, release() {} };
    },
    owns() {
      return true;
    },
    subscribe() {
      return () => {};
    },
    snapshot() {
      return {};
    },
  };
  context.provide(admission, resources);
  t.after(() => context.dispose());
  await context.plugin(
    aiSdkModelPlugin(
      {
        defaultModel: "fixture",
        models: [
          {
            id: "fixture",
            connectionType,
            apiKey: "secret",
            model: "fixture",
            contextWindow: 1_000_000,
            maxOutputTokens: 8192,
            ...patch,
          },
        ],
      },
      { fetch },
    ),
  );
  await context.ready();
  return context.resolve(modelRouter);
}
async function consume(model: Awaited<ReturnType<typeof adapter>>, request: Partial<ModelStepRequest> = {}) {
  const chunks: ModelChunk[] = [];
  for await (const chunk of model.stream({
    sessionId: "session",
    runId: "run",
    stepId: "step",
    signal: new AbortController().signal,
    messages: [
      { role: "system", parts: [{ type: "text", text: "Instructions" }] },
      { role: "user", parts: [{ type: "text", text: "Hello" }] },
    ],
    tools: [],
    ...request,
  }))
    chunks.push(chunk);
  return chunks;
}
test("all five protocol connections stream text and usage through the unchanged Harness contracts", async (t) => {
  const protocols: { id: ConnectionType; path: string; stream: string }[] = [
    { id: "openai-chat", path: "/chat/completions", stream: chat() },
    { id: "openai-compatible", path: "/chat/completions", stream: chat() },
    { id: "openai-responses", path: "/responses", stream: responses() },
    { id: "anthropic", path: "/messages", stream: anthropic() },
    {
      id: "gemini",
      path: ":streamGenerateContent",
      stream: frame({
        candidates: [{ content: { role: "model", parts: [{ text: "ok" }] }, finishReason: "STOP" }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
      }),
    },
  ];
  for (const protocol of protocols)
    await t.test(protocol.id, async (t) => {
      const model = await adapter(t, protocol.id, async (url, init) => {
        const endpoint = url instanceof Request ? url.url : url.toString();
        assert.ok(endpoint.includes(protocol.path));
        const headers = new Headers(init?.headers);
        if (protocol.id === "anthropic") assert.equal(headers.get("x-api-key"), "secret");
        if (protocol.id === "gemini") assert.equal(headers.get("x-goog-api-key"), "secret");
        return new Response(protocol.stream, { headers: { "content-type": "text/event-stream" } });
      });
      const chunks = await consume(model);
      assert.equal(
        chunks
          .filter((chunk) => chunk.type === "text.delta")
          .map((chunk) => chunk.text)
          .join(""),
        "ok",
      );
      assert.ok(chunks.some((chunk) => chunk.type === "usage"));
      assert.equal(chunks.at(-1)?.type, "finished");
    });
});
test("model variants are resolved before Harness execution and keep system roles and layered parameters", async (t) => {
  const bodies: Record<string, unknown>[] = [];
  const model = await adapter(
    t,
    "openai-compatible",
    async (_url, init) => {
      assert.equal(new Headers(init?.headers).get("x-region"), "variant");
      const body = z.record(z.string(), z.unknown()).parse(JSON.parse(String(init?.body)));
      bodies.push(body);
      return new Response(chat(), { headers: { "content-type": "text/event-stream" } });
    },
    {
      variantId: "xhigh",
      parameters: mergeModelParameters(
        { body: { feature: { region: "cn", tags: ["provider"] } }, headers: { "X-Region": "provider" } },
        { body: { feature: { tags: ["model"] } } },
      ),
      variants: [
        {
          id: "xhigh",
          parameters: {
            body: { reasoning_effort: "xhigh", feature: { tags: ["variant"] } },
            headers: { "x-region": "variant" },
          },
        },
      ],
    },
  );
  const chunks = await consume(model);
  assert.equal(chunks.at(-1)?.type, "finished");
  assert.equal(bodies[0]?.reasoning_effort, "xhigh");
  assert.deepEqual(bodies[0]?.feature, { region: "cn", tags: ["variant"] });
  assert.deepEqual(
    z
      .array(z.object({ role: z.string() }))
      .parse(bodies[0]?.messages)
      .map((message) => message.role),
    ["system", "user"],
  );
  assert.equal(model.snapshot?.().contextWindow, 1_000_000);
});
test("unavailable variants fail before fetch and explicit default parameters leave reasoning unset", async (t) => {
  let requests = 0;
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    requests++;
    const body = z.record(z.string(), z.unknown()).parse(JSON.parse(String(init?.body)));
    assert.equal(body.reasoning_effort, undefined);
    return new Response(chat(), { headers: { "content-type": "text/event-stream" } });
  };
  const unknown = await adapter(t, "openai-compatible", fetch, {
    variantId: "max",
    variants: [{ id: "xhigh", parameters: {} }],
  });
  await assert.rejects(consume(unknown), { code: "MODEL_CONFIG" });
  assert.equal(requests, 0);
  const defaults = await adapter(t, "openai-compatible", fetch, {
    tools: false,
    variants: [{ id: "xhigh", parameters: { body: { reasoning_effort: "xhigh" } } }],
  });
  await consume(defaults);
  assert.equal(requests, 1);
  assert.equal(defaults.snapshot?.().capabilities.tools, false);
});
test("protocol termination and runtime-owned fields are enforced", async (t) => {
  const truncated = await adapter(
    t,
    "openai-responses",
    async () =>
      new Response(responses().split('data: {"type":"response.completed"')[0], {
        headers: { "content-type": "text/event-stream" },
      }),
  );
  await assert.rejects(consume(truncated), { code: "MODEL_PROTOCOL" });
  for (const parameters of [
    { body: { messages: [] } },
    { body: { system: "replacement" } },
    { body: { max_output_tokens: 1 } },
    { headers: { Authorization: "replacement" } },
    { headers: { "X-Trace": "bad\r\nvalue" } },
  ])
    assert.equal(modelParametersSchema.safeParse(parameters).success, false);
});
