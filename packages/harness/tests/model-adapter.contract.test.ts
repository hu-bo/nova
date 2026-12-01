import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { z } from "zod";
import {
  createAgentKernel,
  defineTool,
  Context,
  admission,
  modelRouter,
  type AgentMessage,
  type ModelChunk,
  type ModelStepRequest,
} from "../src/index.js";
import { ResourceAdmission } from "../src/kernel/admission.js";
import {
  aiSdkModelPlugin,
  normalizeModelMessage,
  providerCatalog,
  resolveProviderId,
  type AiSdkModelConfig,
  type AiSdkModelLogger,
  type AiSdkModelOptions,
  type ProviderId,
} from "../src/plugins/model-ai-sdk/index.js";
import { basicLoopPlugin } from "../src/plugins/basic-loop/index.js";
import { contextPlugin } from "../src/plugins/context/index.js";
import { memorySessionPlugin } from "../src/plugins/session-memory/index.js";
import { toolRuntimePlugin } from "../src/plugins/tools/index.js";

test("real AI SDK adapter consumes chat SSE once per step and pairs tool responses", async () => {
  const requests: unknown[] = [];
  let executions = 0;
  const fetch: typeof globalThis.fetch = async (_url, init) => {
    if (typeof init?.body !== "string") throw new Error("Expected a serialized request body.");
    const request: unknown = JSON.parse(init.body);
    requests.push(request);
    const first = requests.length === 1;
    const chunks = first
      ? [
          {
            choices: [
              {
                index: 0,
                delta: {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: "call-1",
                      type: "function",
                      function: { name: "quote", arguments: '{"quantity":3}' },
                    },
                  ],
                },
                finish_reason: null,
              },
            ],
          },
          {
            choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }],
            usage: {
              prompt_tokens: 10,
              completion_tokens: 5,
              total_tokens: 15,
            },
          },
        ]
      : [
          {
            choices: [
              {
                index: 0,
                delta: { role: "assistant", content: "Total 57." },
                finish_reason: null,
              },
            ],
          },
          {
            choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
            usage: {
              prompt_tokens: 20,
              completion_tokens: 5,
              total_tokens: 25,
            },
          },
        ];
    const body =
      chunks
        .map(
          (chunk) =>
            "data: " +
            JSON.stringify({
              id: "chat-1",
              object: "chat.completion.chunk",
              created: 1,
              model: "fixture",
              ...chunk,
            }) +
            "\n\n",
        )
        .join("") + "data: [DONE]\n\n";
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    });
  };
  const modelPlugin = aiSdkModelPlugin(
    {
      defaultModel: "fixture",
      models: [
        {
          id: "fixture",
          protocol: "openai-chat",
          apiKey: "test-only",
          baseURL: "https://model.invalid/v1",
          model: "fixture",
          contextWindow: 10000,
          maxOutputTokens: 1000,
        },
      ],
    },
    { fetch },
  );
  const kernel = await createAgentKernel({
    maxConcurrentRuns: 1,
    configure: async (ctx) => {
      await ctx.plugin(modelPlugin);
      await ctx.plugin(memorySessionPlugin());
      await ctx.plugin(contextPlugin());
      await ctx.plugin(toolRuntimePlugin());
      await ctx.plugin(basicLoopPlugin());
    },
  });
  try {
    const tool = defineTool({
      name: "quote",
      description: "quote",
      effects: "read",
      inputSchema: z.object({ quantity: z.number() }).strict(),
      outputSchema: z.object({ total: z.number() }),
      async execute(input) {
        executions++;
        return { total: input.quantity * 19 };
      },
    });
    const agent = await kernel.createAgent({
      sessionId: "adapter",
      systemPrompt: "Use quote.",
      tools: [tool],
      allowedTools: ["quote"],
    });
    const result = await agent.send({ text: "Quote three." });
    assert.equal(result.status, "succeeded", JSON.stringify(result.error));
    assert.equal(result.text, "Total 57.");
    assert.equal(executions, 1);
    assert.equal(requests.length, 2);
    assert.equal(result.usage.inputTokens, 30);
    const second = z
      .object({
        messages: z.array(z.object({ role: z.string(), tool_call_id: z.string().optional() })),
      })
      .parse(requests[1]);
    assert.ok(second.messages.some((message) => message.role === "tool" && message.tool_call_id === "call-1"));
    assert.ok(!JSON.stringify(kernel.inspectPlugins()).includes("test-only"));
  } finally {
    await kernel.dispose();
  }
});

const frame = (data: unknown) => "data: " + JSON.stringify(data) + "\n\n";
function requestBody(init?: RequestInit): unknown {
  assert.ok(typeof init?.body === "string");
  const body: unknown = JSON.parse(init.body);
  return body;
}
function chatStream(finish = "stop", reasoning = ""): string {
  return (
    frame({ choices: [{ index: 0, delta: { content: "ok", reasoning_content: reasoning }, finish_reason: null }] }) +
    frame({
      choices: [{ index: 0, delta: {}, finish_reason: finish }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    })
  );
}
function chatToolCall(name: string, args: string, finish = "tool_calls"): string {
  return (
    frame({
      choices: [
        {
          index: 0,
          delta: {
            role: "assistant",
            tool_calls: [{ index: 0, id: "call-1", type: "function", function: { name, arguments: args } }],
          },
          finish_reason: null,
        },
      ],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }) +
    frame({
      choices: [{ index: 0, delta: {}, finish_reason: finish }],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
    }) +
    "data: [DONE]\n\n"
  );
}
function quoteTool() {
  let executions = 0;
  const tool = defineTool({
    name: "quote",
    description: "quote",
    effects: "read",
    inputSchema: z.object({ quantity: z.number() }).strict(),
    outputSchema: z.object({ total: z.number() }),
    async execute(input) {
      executions++;
      return { total: input.quantity * 19 };
    },
  });
  return { tool, executions: () => executions };
}
/** 模型一轮不规范的工具调用：由工具层判定并回喂模型，整轮不失败。 */
async function agentForToolCalls(fetch: typeof globalThis.fetch, tool: ReturnType<typeof quoteTool>["tool"]) {
  const kernel = await createAgentKernel({
    maxConcurrentRuns: 1,
    configure: async (ctx) => {
      await ctx.plugin(
        aiSdkModelPlugin(
          {
            defaultModel: "fixture",
            models: [
              {
                id: "fixture",
                protocol: "openai-chat",
                apiKey: "test-only",
                baseURL: "https://model.invalid/v1",
                model: "fixture",
                contextWindow: 10000,
                maxOutputTokens: 1000,
              },
            ],
          },
          { fetch },
        ),
      );
      await ctx.plugin(memorySessionPlugin());
      await ctx.plugin(contextPlugin());
      await ctx.plugin(toolRuntimePlugin());
      await ctx.plugin(basicLoopPlugin());
    },
  });
  const agent = await kernel.createAgent({
    sessionId: "tool-failure",
    systemPrompt: "Use quote.",
    tools: [tool],
    allowedTools: ["quote"],
  });
  return { kernel, agent };
}
function collectingLogger(
  entries: Record<string, unknown>[],
  bindings: Record<string, unknown> = {},
): AiSdkModelLogger {
  const record =
    (level: "info" | "warn" | "error") =>
    (fields: Record<string, unknown>, message: string): void => {
      entries.push({ level, msg: message, ...bindings, ...fields });
    };
  return {
    child: (next) => collectingLogger(entries, { ...bindings, ...next }),
    info: record("info"),
    warn: record("warn"),
    error: record("error"),
  };
}

function anthropicStream(
  tool = false,
  thinking: readonly string[] = ["consider"],
  text: readonly string[] = ["ok"],
): string {
  const events: unknown[] = [
    {
      type: "message_start",
      message: {
        id: "message",
        type: "message",
        role: "assistant",
        model: "fixture",
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 0 },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "thinking", thinking: "" } },
    ...thinking.map((thinking) => ({
      type: "content_block_delta",
      index: 0,
      delta: { type: "thinking_delta", thinking },
    })),
    { type: "content_block_delta", index: 0, delta: { type: "signature_delta", signature: "signed-thinking" } },
    { type: "content_block_stop", index: 0 },
    { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
    ...text.map((text) => ({ type: "content_block_delta", index: 1, delta: { type: "text_delta", text } })),
    { type: "content_block_stop", index: 1 },
  ];
  if (tool)
    events.push(
      {
        type: "content_block_start",
        index: 2,
        content_block: { type: "tool_use", id: "call-1", name: "quote", input: {} },
      },
      { type: "content_block_delta", index: 2, delta: { type: "input_json_delta", partial_json: '{"quantity":3}' } },
      { type: "content_block_stop", index: 2 },
    );
  events.push(
    {
      type: "message_delta",
      delta: { stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 5 },
    },
    { type: "message_stop" },
  );
  return events.map(frame).join("");
}

async function adapter(
  t: TestContext,
  provider: ProviderId,
  options: AiSdkModelOptions,
  route: Partial<AiSdkModelConfig["models"][number]> = {},
) {
  const context = new Context("kernel", { builtins: new Map([[admission.id, "kernel"]]) });
  context.provide(admission, new ResourceAdmission());
  t.after(() => context.dispose());
  await context.plugin(
    aiSdkModelPlugin(
      {
        defaultModel: "fixture",
        models: [
          {
            id: "fixture",
            provider,
            apiKey: "secret",
            model: "fixture",
            contextWindow: 20_000,
            maxOutputTokens: 8192,
            ...route,
          },
        ],
      },
      options,
    ),
  );
  await context.ready();
  return context.resolve(modelRouter);
}

async function consume(
  model: Awaited<ReturnType<typeof adapter>>,
  request: Partial<ModelStepRequest> = {},
): Promise<ModelChunk[]> {
  const chunks: ModelChunk[] = [];
  for await (const chunk of model.stream({
    sessionId: "session",
    runId: "run",
    stepId: "step",
    messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
    tools: [],
    signal: new AbortController().signal,
    ...request,
  }))
    chunks.push(chunk);
  return chunks;
}

test("a tool call the model got wrong is answered by the tool layer and the run continues", async () => {
  // 回喂模型自行纠正的一批；以及参数被输出上限截断的一批：那是长度问题，不是协议问题。
  const scenarios: (
    | { kind: "recovered"; name: string; tool: string; args: string; code: string; reason: string }
    | { kind: "truncated"; name: string; tool: string; args: string; failure: string }
  )[] = [
    {
      kind: "recovered",
      name: "wrong argument type",
      tool: "quote",
      args: '{"quantity":"3"}',
      code: "INVALID_TOOL_INPUT",
      reason: "quantity: expected number, received string",
    },
    {
      kind: "recovered",
      name: "extra field outside the schema",
      tool: "quote",
      args: '{"quantity":3,"note":"x"}',
      code: "INVALID_TOOL_INPUT",
      reason: 'Unrecognized key: "note"',
    },
    {
      kind: "recovered",
      name: "unavailable tool",
      tool: "calculator",
      args: "{}",
      code: "UNKNOWN_TOOL",
      reason: "Tool is not registered.",
    },
    {
      kind: "recovered",
      name: "truncated argument JSON",
      tool: "quote",
      args: '{"quantity": 1',
      code: "INVALID_TOOL_INPUT",
      reason: "$: expected object, received string",
    },
    {
      kind: "truncated",
      name: "arguments cut off by the output limit",
      tool: "quote",
      args: '{"quantity": 1',
      failure: "MODEL_LENGTH",
    },
  ];
  for (const scenario of scenarios) {
    const requests: unknown[] = [];
    const quote = quoteTool();
    const finish = scenario.kind === "truncated" ? "length" : "tool_calls";
    const fetch: typeof globalThis.fetch = async (_url, init) => {
      assert.ok(typeof init?.body === "string");
      requests.push(JSON.parse(init.body));
      const body = requests.length === 1 ? chatToolCall(scenario.tool, scenario.args, finish) : chatStream();
      return new Response(body, { headers: { "content-type": "text/event-stream" } });
    };
    const { kernel, agent } = await agentForToolCalls(fetch, quote.tool);
    try {
      const result = await agent.send({ text: "Quote three." });
      assert.equal(quote.executions(), 0, scenario.name);
      if (scenario.kind === "truncated") {
        assert.equal(result.status, "failed", scenario.name);
        assert.equal(result.error?.code, scenario.failure, scenario.name);
        await agent.dispose();
        continue;
      }
      assert.equal(result.status, "succeeded", scenario.name + ": " + JSON.stringify(result.error));
      assert.equal(requests.length, 2, scenario.name);
      // 工具层把不合格的原因回喂模型，模型再作答；参数原文不进日志，只有结构与位置。
      const messages = z.object({ messages: z.array(z.object({ role: z.string(), content: z.unknown().optional() })) });
      const toolMessage = messages.parse(requests[1]).messages.find((message) => message.role === "tool");
      const feedback = z
        .object({ error: z.object({ code: z.string(), message: z.string() }) })
        .parse(JSON.parse(String(toolMessage?.content)));
      assert.equal(feedback.error.code, scenario.code, scenario.name);
      assert.ok(feedback.error.message.includes(scenario.reason), scenario.name + ": " + feedback.error.message);
      await agent.dispose();
    } finally {
      await kernel.dispose();
    }
  }
});

test("the unusable tool call is logged as shape and size, never as argument text", async (t) => {
  const entries: Record<string, unknown>[] = [];
  const secret = "DO-NOT-LOG-ARGUMENTS";
  const model = await adapter(t, "openai-compatible", {
    fetch: async () =>
      new Response(chatToolCall("quote", secret), { headers: { "content-type": "text/event-stream" } }),
    logger: collectingLogger(entries),
  });
  const chunks = await consume(model, {
    tools: [
      {
        name: "quote",
        description: "quote",
        inputSchema: { type: "object", properties: { quantity: { type: "number" } }, required: ["quantity"] },
      },
    ],
  });
  const call = chunks.find((chunk) => chunk.type === "tool.call");
  assert.ok(call?.type === "tool.call");
  assert.equal(call.input, secret);
  assert.equal(chunks.at(-1)?.type, "finished");
  const warning = entries.find((entry) => entry.level === "warn");
  assert.ok(warning, JSON.stringify(entries));
  assert.equal(warning.msg, "Model tool call deferred to tool validation.");
  assert.equal(warning.toolName, "quote");
  assert.equal(warning.toolCallId, "call-1");
  assert.equal(warning.toolInputBytes, secret.length);
  assert.equal(warning.unavailableTool, false);
  assert.ok(!JSON.stringify(entries).includes(secret));
});

test("registered providers map standard reasoning settings and support custom endpoints", async (t) => {
  const scenarios: { provider: ProviderId; effort: "medium" | "max" | "off"; expected: Record<string, unknown> }[] = [
    { provider: "openai", effort: "max", expected: { reasoning_effort: "max", max_completion_tokens: 8192 } },
    { provider: "openai-compatible", effort: "medium", expected: { reasoning_effort: "medium" } },
    { provider: "openai-compatible", effort: "off", expected: { reasoning_effort: "none" } },
    { provider: "anthropic", effort: "medium", expected: { thinking: { type: "enabled", budget_tokens: 4096 } } },
    { provider: "anthropic", effort: "off", expected: { thinking: { type: "disabled" } } },
    { provider: "deepseek", effort: "medium", expected: { thinking: { type: "enabled" }, reasoning_effort: "high" } },
    { provider: "deepseek", effort: "off", expected: { thinking: { type: "disabled" } } },
    { provider: "minimax", effort: "max", expected: { reasoning_effort: "max", reasoning_split: true } },
    { provider: "minimax-anthropic", effort: "medium", expected: { output_config: { effort: "medium" } } },
    { provider: "qianwen", effort: "medium", expected: { enable_thinking: true, reasoning_effort: "medium" } },
    { provider: "qianwen", effort: "off", expected: { enable_thinking: false } },
    { provider: "qianwen-anthropic", effort: "max", expected: { thinking: { type: "enabled", budget_tokens: 8191 } } },
    { provider: "qianwen-anthropic", effort: "off", expected: { thinking: { type: "disabled" } } },
  ];
  for (const scenario of scenarios)
    await t.test(scenario.provider + " " + scenario.effort, async (t) => {
      const definition = providerCatalog.find((entry) => entry.id === scenario.provider)!;
      let observed: Record<string, unknown> | undefined;
      let endpoint = "";
      const model = await adapter(
        t,
        scenario.provider,
        {
          fetch: async (url, init) => {
            endpoint = url instanceof Request ? url.url : url.toString();
            observed = z.record(z.string(), z.unknown()).parse(requestBody(init));
            assert.equal(init?.redirect, "error");
            return new Response(definition.protocol === "anthropic" ? anthropicStream() : chatStream(), {
              headers: { "content-type": "text/event-stream" },
            });
          },
        },
        { baseURL: "https://custom.invalid/proxy/v1", parallelToolCalls: false },
      );
      const result = await consume(model, { reasoningEffort: scenario.effort });
      assert.ok(endpoint.startsWith("https://custom.invalid/proxy/v1/"));
      for (const [key, value] of Object.entries(scenario.expected)) assert.deepEqual(observed?.[key], value);
      assert.equal(result.at(-1)?.type, "finished");
      if (scenario.provider === "openai") assert.equal(observed?.max_tokens, undefined);
    });
});

test("Anthropic think tags are removed from deltas and completed parts without removing their contents", async (t) => {
  const scenarios = [
    { name: "whole tags", deltas: ["before<think>思考\n</think>after"], expected: "before思考\nafter" },
    { name: "one character per delta", deltas: Array.from("<think>思考</think>answer"), expected: "思考answer" },
    { name: "empty thinking", deltas: ["<think>", "</think>"], expected: "" },
    { name: "empty and repeated tags", deltas: ["<think></think><think>a</think><think>b</think>"], expected: "ab" },
    { name: "unclosed thinking", deltas: ["<think>unfinished"], expected: "unfinished" },
    { name: "closing tag only", deltas: ["answer</thi", "nk>"], expected: "answer" },
    {
      name: "ordinary angle brackets",
      deltas: ["1 < 2 <thinking>literal</thinking>"],
      expected: "1 < 2 <thinking>literal</thinking>",
    },
    { name: "unfinished ordinary prefix", deltas: ["answer<", "thi"], expected: "answer<thi" },
    { name: "plain text", deltas: ["  unchanged\n"], expected: "  unchanged\n" },
  ];
  for (const scenario of scenarios) {
    await t.test(scenario.name, async (t) => {
      const model = await adapter(t, "anthropic", {
        fetch: async () =>
          new Response(anthropicStream(false, scenario.deltas, scenario.deltas), {
            headers: { "content-type": "text/event-stream" },
          }),
      });
      const chunks = await consume(model);
      const deltas = chunks.filter((chunk) => chunk.type === "thinking.delta" || chunk.type === "text.delta");
      for (const type of ["thinking.delta", "text.delta"] as const) {
        assert.equal(
          deltas
            .filter((chunk) => chunk.type === type)
            .map((chunk) => chunk.text)
            .join(""),
          scenario.expected,
        );
      }
      const completed = chunks.find((chunk) => chunk.type === "message.completed");
      assert.ok(completed?.type === "message.completed");
      assert.deepEqual(
        completed.message.parts.map((part) => ("text" in part ? part.text : undefined)),
        [scenario.expected, scenario.expected],
      );
      assert.ok(!JSON.stringify(chunks).includes("<think>"));
      assert.ok(!JSON.stringify(chunks).includes("</think>"));
    });
  }
});

test("all Anthropic protocol providers remove split tags and keep buffers local to each content block", async (t) => {
  for (const provider of ["anthropic", "minimax-anthropic", "qianwen-anthropic"] as const) {
    await t.test(provider, async (t) => {
      let calls = 0;
      const model = await adapter(t, provider, {
        fetch: async () => {
          const body =
            calls++ === 0
              ? anthropicStream(false, ["<thi", "nk>reason</th", "ink>"], ["<", "think>answer</", "think>"])
              : anthropicStream(false, ["first<thi"], ["nk>second"]);
          return new Response(body, { headers: { "content-type": "text/event-stream" } });
        },
      });
      for (const expected of [
        ["reason", "answer"],
        ["first<thi", "nk>second"],
      ]) {
        const chunks = await consume(model);
        const completed = chunks.find((chunk) => chunk.type === "message.completed");
        assert.ok(completed?.type === "message.completed");
        assert.deepEqual(
          completed.message.parts.map((part) => ("text" in part ? part.text : undefined)),
          expected,
        );
        assert.equal(
          chunks
            .filter((chunk) => chunk.type === "thinking.delta")
            .map((chunk) => chunk.text)
            .join(""),
          expected[0],
        );
        assert.equal(
          chunks
            .filter((chunk) => chunk.type === "text.delta")
            .map((chunk) => chunk.text)
            .join(""),
          expected[1],
        );
      }
    });
  }
});

test("non-Anthropic providers preserve literal think tags", async (t) => {
  const text = "<think>literal</think>";
  const model = await adapter(t, "openai-compatible", {
    fetch: async () => new Response(chatStream("stop", text), { headers: { "content-type": "text/event-stream" } }),
  });
  const chunks = await consume(model);
  assert.equal(
    chunks
      .filter((chunk) => chunk.type === "thinking.delta")
      .map((chunk) => chunk.text)
      .join(""),
    text,
  );
  const completed = chunks.find((chunk) => chunk.type === "message.completed");
  assert.ok(completed?.type === "message.completed");
  assert.ok(completed.message.parts.some((part) => part.type === "thinking" && part.text === text));
});

test("compatible providers omit reasoning effort for models configured without levels", async (t) => {
  let body: unknown;
  const model = await adapter(
    t,
    "openai-compatible",
    {
      fetch: async (_url, init) => {
        body = requestBody(init);
        return new Response(chatStream(), { headers: { "content-type": "text/event-stream" } });
      },
    },
    { reasoningFormat: "none" },
  );
  await consume(model, { reasoningEffort: "medium" });
  assert.equal(z.record(z.string(), z.unknown()).parse(body).reasoning_effort, undefined);
});

test("Anthropic thinking signatures survive tag filtering and replay with tool results", async (t) => {
  const bodies: unknown[] = [];
  const model = await adapter(t, "anthropic", {
    fetch: async (_url, init) => {
      bodies.push(requestBody(init));
      return new Response(anthropicStream(true, ["<th", "ink>consider</th", "ink>"], ["<think>ok</think>"]), {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  const tools = [
    {
      name: "quote",
      description: "quote",
      inputSchema: { type: "object", properties: { quantity: { type: "number" } }, required: ["quantity"] },
    },
  ] satisfies ModelStepRequest["tools"];
  const first = await consume(model, { tools, reasoningEffort: "medium" });
  const completed = first.find((chunk) => chunk.type === "message.completed");
  assert.equal(completed?.type, "message.completed");
  if (completed?.type !== "message.completed") return;
  const reasoning = completed.message.parts.find((part) => part.type === "thinking");
  assert.equal(reasoning?.text, "consider");
  assert.ok(completed.message.parts.some((part) => part.type === "text" && part.text === "ok"));
  assert.ok(!JSON.stringify(first).includes("<think>"));
  assert.ok(!JSON.stringify(first).includes("</think>"));
  assert.equal(
    reasoning?.metadata?.anthropic &&
      typeof reasoning.metadata.anthropic === "object" &&
      !Array.isArray(reasoning.metadata.anthropic)
      ? reasoning.metadata.anthropic.signature
      : undefined,
    "signed-thinking",
  );
  await consume(model, {
    tools,
    reasoningEffort: "medium",
    messages: [
      { role: "user", parts: [{ type: "text", text: "hello" }] },
      completed.message,
      {
        role: "tool",
        parts: [{ type: "tool-result", callId: "call-1", name: "quote", status: "succeeded", value: { total: 57 } }],
      },
    ],
  });
  assert.ok(!JSON.stringify(bodies[1]).includes("<think>"));
  assert.ok(!JSON.stringify(bodies[1]).includes("</think>"));
  const body = z
    .object({ messages: z.array(z.object({ role: z.string(), content: z.array(z.record(z.string(), z.unknown())) })) })
    .parse(bodies[1]);
  assert.ok(
    body.messages.some(
      (message) =>
        message.role === "assistant" &&
        message.content.some((block) => block.type === "thinking" && block.signature === "signed-thinking"),
    ),
  );
  assert.ok(
    body.messages.some(
      (message) =>
        message.role === "user" &&
        message.content.some((block) => block.type === "tool_result" && block.tool_use_id === "call-1"),
    ),
  );
});

test("compatible reasoning is replayed and text with object images is resolved at the host boundary", async (t) => {
  const bodies: unknown[] = [];
  const resolved: string[] = [];
  const model = await adapter(
    t,
    "minimax",
    {
      resolveImageUrl: async (uri) => {
        resolved.push(uri);
        return "https://images.invalid/signed";
      },
      fetch: async (_url, init) => {
        bodies.push(requestBody(init));
        return new Response(chatStream("stop", "consider"), { headers: { "content-type": "text/event-stream" } });
      },
    },
    { images: true },
  );
  const input: AgentMessage = {
    role: "user",
    parts: [
      { type: "text", text: "What is shown in this picture?" },
      { type: "image", reference: { id: "image", uri: "nova-object:private", mediaType: "image/png", sizeBytes: 10 } },
    ],
  };
  const first = await consume(model, { messages: [input] });
  const completed = first.find((chunk) => chunk.type === "message.completed");
  assert.ok(completed?.type === "message.completed");
  assert.deepEqual(
    completed.message.parts.map((part) => ({ type: part.type, text: "text" in part ? part.text : undefined })),
    [
      { type: "thinking", text: "consider" },
      { type: "text", text: "ok" },
    ],
  );
  await consume(model, { messages: [input, completed.message] });
  assert.deepEqual(resolved, ["nova-object:private", "nova-object:private"]);
  for (const body of bodies) assert.equal(z.record(z.string(), z.unknown()).parse(body).reasoning_split, true);
  assert.ok(JSON.stringify(bodies[0]).includes("What is shown in this picture?"));
  assert.ok(JSON.stringify(bodies[0]).includes("https://images.invalid/signed"));
  assert.ok(JSON.stringify(bodies[1]).includes('"reasoning_content":"consider"'));
});

test("legacy history normalizes to standard parts without duplicating existing reasoning", () => {
  const message: AgentMessage = {
    role: "assistant",
    parts: [{ type: "text", text: "answer" }],
    metadata: {
      anthropicContent: [
        { type: "thinking", thinking: "one", signature: "sig-1" },
        { type: "thinking", thinking: "two", signature: "sig-2" },
        { type: "text", text: "answer" },
      ],
    },
  };
  const normalized = normalizeModelMessage(message);
  assert.deepEqual(
    normalized.parts.map((part) => part.type),
    ["thinking", "thinking", "text"],
  );
  assert.equal(new Set(normalized.parts.map((part) => part.id)).size, 3);
  assert.equal(normalizeModelMessage(normalized), normalized);
  assert.deepEqual(
    normalizeModelMessage({ role: "assistant", parts: [], metadata: { reasoningContent: "old" } }).parts,
    [{ id: "thinking", type: "thinking", text: "old" }],
  );
  assert.equal(resolveProviderId({ protocol: "anthropic", reasoningFormat: "minimax" }), "minimax-anthropic");
  assert.equal(resolveProviderId({ reasoningFormat: "qwen" }), "qianwen");
});

test("shared stream accepts terminal finish without DONE and rejects truncation, invalid frames and unsafe errors", async (t) => {
  for (const scenario of [
    { name: "missing DONE", body: chatStream() },
    {
      name: "missing finish",
      body: frame({ choices: [{ index: 0, delta: { content: "partial" }, finish_reason: null }] }),
      code: "MODEL_PROTOCOL",
    },
    { name: "malformed JSON", body: "data: {bad\n\n", code: "MODEL_PROTOCOL" },
    { name: "HTTP rate limit", body: "provider-secret", status: 429, code: "MODEL_RATE_LIMITED", detail: true },
    { name: "HTTP authentication", body: "provider-secret", status: 401, code: "MODEL_AUTH_FAILED", detail: true },
    {
      name: "upstream error frame",
      body: frame({ error: { message: "provider-secret", type: "provider" } }),
      code: "MODEL_REQUEST_FAILED",
      detail: true,
    },
    {
      name: "invalid tool arguments defer to the tool layer",
      body: frame({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                { index: 0, id: "call-1", type: "function", function: { name: "quote", arguments: "provider-secret" } },
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      }),
    },
    { name: "transport", body: "", throws: true, code: "MODEL_TRANSPORT" },
  ])
    await t.test(scenario.name, async (t) => {
      const model = await adapter(t, "openai-compatible", {
        fetch: async () => {
          if (scenario.throws) throw new Error("provider-secret");
          return new Response(scenario.body, {
            status: scenario.status ?? 200,
            headers: { "content-type": "text/event-stream" },
          });
        },
      });
      if (scenario.code)
        await assert.rejects(consume(model), (error: unknown) => {
          assert.ok(error instanceof Error && "code" in error);
          assert.equal(error.code, scenario.code);
          // Stable wording stays in message; provider text is only carried in detail.
          assert.ok(!error.message.includes("provider-secret"));
          const detail = "detail" in error && typeof error.detail === "string" ? error.detail : "";
          if ("detail" in scenario && scenario.detail) assert.ok(detail.includes("provider-secret"));
          else assert.ok(!detail.includes("provider-secret"));
          return true;
        });
      else assert.equal((await consume(model)).at(-1)?.type, "finished");
    });
});

test("HTTP error detail preserves structured provider messages from JSON and SSE bodies", async (t) => {
  const message = "Invalid parameter: max_completion_tokens.";
  for (const scenario of [
    {
      name: "OpenAI JSON error envelope",
      provider: "openai",
      body: JSON.stringify({ error: { message, type: "invalid_request_error" } }),
    },
    {
      name: "Qianwen JSON top-level message",
      provider: "qianwen",
      body: JSON.stringify({ code: "InvalidParameter", message }),
    },
    {
      name: "OpenAI SSE error envelope",
      provider: "openai",
      body: frame({ error: { message, type: "invalid_request_error" } }),
    },
    {
      name: "Qianwen SSE top-level message with CRLF and event name",
      provider: "qianwen",
      body: `: heartbeat\r\n\r\nevent: error\r\ndata: ${JSON.stringify({ code: "InvalidParameter", message })}\r\n\r\ndata: [DONE]\r\n\r\n`,
    },
    {
      name: "Anthropic SSE error envelope",
      provider: "anthropic",
      body: frame({ type: "error", error: { type: "invalid_request_error", message } }),
    },
    {
      name: "compatible SSE multiline data",
      provider: "openai-compatible",
      body: `data: {"error":\ndata: ${JSON.stringify({ message })}}\n\n`,
    },
    { name: "unstructured body", provider: "openai", body: "unstructured provider response", expected: "Bad Request" },
    { name: "empty body", provider: "openai", body: "", expected: "Bad Request" },
    {
      name: "message normalization and display limit",
      provider: "openai",
      body: frame({ error: { message: `  ${message}\n${"x".repeat(2000)}  ` } }),
      expected: `${message} ${"x".repeat(2000)}`.slice(0, 2000) + "…",
    },
  ] as const)
    await t.test(scenario.name, async (t) => {
      const entries: Record<string, unknown>[] = [];
      const model = await adapter(t, scenario.provider, {
        fetch: async () =>
          new Response(scenario.body, {
            status: 400,
            statusText: "Bad Request",
            headers: { "content-type": "text/event-stream;charset=utf-8" },
          }),
        logger: collectingLogger(entries),
      });
      await assert.rejects(consume(model), {
        code: "MODEL_REQUEST_FAILED",
        message: "Model request failed.",
        detail: "expected" in scenario ? scenario.expected : message,
      });
      assert.ok(!JSON.stringify(entries).includes(message));
    });
});

test("a transport failure before the response logs the connection reason, never the error text", async (t) => {
  const entries: Record<string, unknown>[] = [];
  const model = await adapter(
    t,
    "openai-compatible",
    {
      fetch: async () => {
        throw new TypeError("fetch failed", {
          cause: Object.assign(
            new Error("Connect Timeout Error (attempted address: maas.test:443, timeout: 10000ms)"),
            {
              name: "ConnectTimeoutError",
              code: "UND_ERR_CONNECT_TIMEOUT",
            },
          ),
        });
      },
      logger: collectingLogger(entries),
    },
    { baseURL: "https://maas.test/compatible-mode/v1" },
  );
  await assert.rejects(consume(model), { code: "MODEL_TRANSPORT" });
  const failure = entries.find((entry) => entry.msg === "Model request failed before response");
  assert.ok(failure, JSON.stringify(entries));
  // 错误名与连接错误码足够区分 DNS、拒连、TLS 与重置；错误文案可能带注入 fetch 拼进去的 URL，不入日志。
  assert.equal(failure.transportError, "ConnectTimeoutError (UND_ERR_CONNECT_TIMEOUT)");
  assert.equal(failure.providerOrigin, "https://maas.test");
  assert.equal(failure.providerPath, "/compatible-mode/v1/chat/completions");
  const logged = JSON.stringify(entries);
  assert.ok(!logged.includes("attempted address"));
  assert.ok(!logged.includes("secret"));
});

test("provider capability checks reject unsupported effort and undersized thinking budgets", async (t) => {
  for (const requestTimeoutMs of [-1, 0, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 32])
    assert.throws(
      () =>
        aiSdkModelPlugin(
          {
            defaultModel: "fixture",
            models: [
              {
                id: "fixture",
                provider: "openai",
                apiKey: "key",
                model: "fixture",
                contextWindow: 10000,
                maxOutputTokens: 1000,
              },
            ],
          },
          { requestTimeoutMs },
        ),
      { code: "INVALID_CONFIG" },
    );
  let requests = 0;
  const fetch: typeof globalThis.fetch = async () => {
    requests++;
    return new Response(chatStream());
  };
  const minimax = await adapter(t, "minimax", { fetch });
  await assert.rejects(consume(minimax, { reasoningEffort: "off" }), { code: "MODEL_CONFIG" });
  const anthropic = await adapter(t, "anthropic", { fetch }, { maxOutputTokens: 1024 });
  await assert.rejects(consume(anthropic, { reasoningEffort: "low" }), { code: "MODEL_CONFIG" });
  assert.equal(requests, 0);
});

test("stream cancellation reaches transport and iterator disposal releases its request", async (t) => {
  const controller = new AbortController();
  let started!: () => void;
  const fetching = new Promise<void>((resolve) => {
    started = resolve;
  });
  const model = await adapter(t, "openai-compatible", {
    fetch: async (_url, init) => {
      started();
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("private abort reason")), { once: true });
      });
    },
  });
  const consuming = consume(model, { signal: controller.signal });
  await fetching;
  controller.abort();
  await assert.rejects(consuming, { code: "CANCELLED" });

  let signal: AbortSignal | null | undefined;
  const finite = await adapter(t, "openai-compatible", {
    fetch: async (_url, init) => {
      signal = init?.signal;
      return new Response(chatStream(), { headers: { "content-type": "text/event-stream" } });
    },
  });
  const output = finite.stream({
    sessionId: "session",
    runId: "run",
    stepId: "step",
    messages: [{ role: "user", parts: [{ type: "text", text: "hello" }] }],
    tools: [],
    signal: new AbortController().signal,
  });
  const stream = output[Symbol.asyncIterator]();
  assert.equal((await stream.next()).done, false);
  await stream.return?.();
  assert.equal(signal?.aborted, true);
});

test("shared transport bounds output before the SDK parses an oversized frame", async (t) => {
  const model = await adapter(t, "openai-compatible", {
    fetch: async () =>
      new Response("data: " + "x".repeat(8 * 1024 * 1024), { headers: { "content-type": "text/event-stream" } }),
  });
  await assert.rejects(consume(model), { code: "MODEL_OUTPUT_LIMIT" });
});
