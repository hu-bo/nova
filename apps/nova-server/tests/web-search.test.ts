import assert from "node:assert/strict";
import test from "node:test";
import { ToolFailureError, type JsonValue, type ToolContext } from "@nnova/harness";
import { createWebSearchTool } from "@nova/tools/harness";

const context = (): ToolContext => ({
  signal: new AbortController().signal,
  namespace: "nova",
  identity: {},
  sessionId: "session-1",
  runId: "run-1",
  executionId: "execution-1",
  callId: "call-1",
  idempotencyKey: "idempotency-1",
});

function response(status: number, payload: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof payload === "string" ? payload : JSON.stringify(payload)),
  } as unknown as Response;
}

type Captured = { url: string; init: RequestInit };

function stubFetch(result: Response, captured: Captured[]) {
  return (async (url, init) => {
    captured.push({ url: String(url), init: init as RequestInit });
    return result;
  }) as unknown as typeof globalThis.fetch;
}

const toolFor = (result: Response, captured: Captured[]) => {
  const [tool] = createWebSearchTool({ apiKey: "tvly-test", fetch: stubFetch(result, captured) });
  assert.ok(tool);
  return tool;
};

test("web_search is installed as a host-side external-job tool with bounded idempotent retry", () => {
  const [tool] = createWebSearchTool({ apiKey: "tvly-test", fetch: async () => response(200, { results: [] }) });
  assert.ok(tool);
  assert.equal(tool.name, "web_search");
  assert.equal(tool.effects, "external-job");
  assert.deepEqual(tool.retry, { maxAttempts: 2, idempotent: true });
  assert.equal(typeof tool.timeoutMs, "number");
});

test("Tavily request carries query and options, and the tool renders citable results", async () => {
  const captured: Captured[] = [];
  const tool = toolFor(
    response(200, {
      results: [
        { title: "Nova  发布", url: " https://example.com/a ", content: "正文摘要", published_date: "2026-12-01" },
        { title: "不安全链接", url: "javascript:alert(1)", content: "x" },
      ],
    }),
    captured,
  );
  const value = (await tool.execute({ query: "  nova 发布 ", maxResults: 3, depth: "advanced", recency: "week" }, context())) as JsonValue;

  const init = captured[0]!.init;
  assert.match(captured[0]!.url, /api\.tavily\.com\/search$/);
  assert.equal(init.method, "POST");
  assert.equal((init.headers as Record<string, string>).authorization, "Bearer tvly-test");
  const body = JSON.parse(String(init.body)) as Record<string, JsonValue>;
  assert.equal(body.query, "nova 发布");
  assert.equal(body.max_results, 3);
  assert.equal(body.search_depth, "advanced");
  assert.equal(body.time_range, "week");
  assert.equal(body.include_raw_content, false);

  const envelope = value as { status: string; content: string; details: { results: Array<{ url: string }> } };
  assert.equal(envelope.status, "ok");
  assert.match(envelope.content, /1\. Nova 发布 · 2026-12-01/);
  assert.match(envelope.content, /https:\/\/example\.com\/a/);
  assert.ok(!envelope.content.includes("javascript:"));
  assert.equal(envelope.details.results.length, 1);
});

test("empty and oversized results stay inside the content budget", async () => {
  const emptyTool = toolFor(response(200, { results: [] }), []);
  const empty = (await emptyTool.execute({ query: "nothing here" }, context())) as { content: string };
  assert.match(empty.content, /No results for query "nothing here"\./);

  const longCaptured: Captured[] = [];
  const longTool = toolFor(
    response(200, {
      results: Array.from({ length: 10 }, (_, index) => ({
        title: `Result ${index}`,
        url: `https://example.com/${index}`,
        content: "很长".repeat(3_000),
      })),
    }),
    longCaptured,
  );
  const long = (await longTool.execute({ query: "oversized", maxResults: 10 }, context())) as {
    content: string;
    details: { results: Array<{ snippet: string }> };
  };
  assert.ok(long.content.length <= 8_100, `content length ${long.content.length}`);
  assert.match(long.content, /more result\(s\) omitted|truncated/);
  for (const hit of long.details.results) assert.ok(hit.snippet.length <= 650);
});

test("whitespace-only queries fail as invalid input, not as a provider call", async () => {
  const captured: Captured[] = [];
  const tool = toolFor(response(200, { results: [] }), captured);
  await assert.rejects(
    tool.execute({ query: "   " }, context()),
    (error: unknown) => error instanceof ToolFailureError && error.code === "INVALID_QUERY" && !error.retryable,
  );
  assert.equal(captured.length, 0);
});

test("input schema rejects empty queries and out-of-bound result counts without coercion", () => {
  const [tool] = createWebSearchTool({ apiKey: "tvly-test", fetch: async () => response(200, { results: [] }) });
  assert.ok(tool);
  const invalidInput = (error: unknown) => (error as { code?: string }).code === "INVALID_TOOL_INPUT";
  assert.throws(() => tool.prepare({ query: "" }), invalidInput);
  assert.throws(() => tool.prepare({ query: "x", maxResults: 11 }), invalidInput);
  // 数值字符串不会被 coerce 成 number（deep-equal 检查）。
  assert.throws(() => tool.prepare({ query: "x", maxResults: "3" }), invalidInput);
});

test("Tavily auth and quota failures are known outcomes; rate limits and network errors are retryable", async () => {
  const unauthorized = toolFor(response(401, { detail: "Invalid API key" }), []);
  await assert.rejects(unauthorized.execute({ query: "x" }, context()), (error: unknown) => {
    assert.ok(error instanceof ToolFailureError);
    assert.equal(error.code, "WEB_SEARCH_UNAUTHORIZED");
    assert.equal(error.outcome, "known");
    assert.equal(error.retryable, false);
    assert.deepEqual(error.details, { status: 401, detail: "Invalid API key" });
    return true;
  });
  const quota = toolFor(response(432, {}), []);
  await assert.rejects(quota.execute({ query: "x" }, context()), (error: unknown) => {
    assert.ok(error instanceof ToolFailureError);
    assert.equal(error.code, "WEB_SEARCH_QUOTA_EXCEEDED");
    assert.equal(error.retryable, false);
    return true;
  });
  const rateLimited = toolFor(response(429, { detail: "Too many requests" }), []);
  await assert.rejects(rateLimited.execute({ query: "x" }, context()), (error: unknown) => {
    assert.ok(error instanceof ToolFailureError);
    assert.equal(error.code, "WEB_SEARCH_RATE_LIMITED");
    assert.equal(error.outcome, "unknown");
    assert.equal(error.retryable, true);
    return true;
  });
  const offline = createWebSearchTool({
    apiKey: "tvly-test",
    fetch: (async () => {
      throw new TypeError("fetch failed");
    }) as unknown as typeof globalThis.fetch,
  })[0];
  assert.ok(offline);
  await assert.rejects(offline.execute({ query: "x" }, context()), (error: unknown) => {
    assert.ok(error instanceof ToolFailureError);
    assert.equal(error.code, "WEB_SEARCH_NETWORK_ERROR");
    assert.equal(error.retryable, true);
    return true;
  });
});

test("malformed provider payloads fail closed without echoing the body", async () => {
  const tool = toolFor(response(200, "<html>not json</html>"), []);
  await assert.rejects(tool.execute({ query: "x" }, context()), (error: unknown) => {
    assert.ok(error instanceof ToolFailureError);
    assert.equal(error.code, "WEB_SEARCH_INVALID_RESPONSE");
    assert.equal(error.retryable, false);
    // 原始响应体不回显给模型。
    assert.ok(!String((error as Error).message).includes("<html>"));
    return true;
  });
});
