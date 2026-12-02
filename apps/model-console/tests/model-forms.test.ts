import { legacyModelConfiguration } from "@nova/agent-ui-contracts/provider-templates";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QueryClient } from "@tanstack/react-query";
import {
  listProviderConnections,
  type CreateProvider,
  type Model,
  type ProviderConnection,
} from "../src/api/client.js";
import { modelSchema, type ModelFormFields } from "../src/features/models/model-form.schema.js";
import { toModelInput } from "../src/features/models/model-input.js";
import { providerSchema } from "../src/features/providers/provider-form.schema.js";
import { providerConnectionQueryOptions } from "../src/features/providers/provider-queries.js";

vi.mock("../src/api/api-notify.js", () => ({ notifyApiFailure: vi.fn() }));

afterEach(() => vi.unstubAllGlobals());

const adapter: ProviderConnection = {
  id: "openai-compatible",
  label: "OpenAI Compatible Chat",
  defaultBaseURL: "https://api.openai.com/v1",
};
const parameters = { options: {}, body: {}, headers: {} };
const providerInput = {
  connectionType: "openai-compatible" as const,
  parameters: "{}",
  name: "Private gateway",
  baseUrl: "https://gateway.example/custom/v1",
  credential: "test-key",
  enabled: true,
  isPublic: false,
};
const modelInput: ModelFormFields = {
  publicName: "reasoning-model",
  providerId: "00000000-0000-4000-8000-000000000001",
  upstreamName: "qwen-model",
  contextWindow: 1_000_000,
  maxOutput: 8192,
  variants: [{ id: "xhigh", parameters: '{"body":{"enable_thinking":true,"reasoning_effort":"xhigh"}}' }],
  parameters: "{}",
  supportsTools: true,
  parallelToolCalls: true,
  inputModalities: ["text"],
  enabled: true,
  priceIn: "0.25",
  priceOut: "2",
  priceCacheRead: "0.025",
};

describe("provider and model form boundaries", () => {
  it("submits connection configuration independently of the selected template", () => {
    const parsed: CreateProvider = providerSchema.parse({
      ...providerInput,
      templateId: "qianwen",
      adapterId: "qianwen",
    });
    expect(parsed).toEqual({ ...providerInput, parameters });
    expect(parsed).not.toHaveProperty("templateId");
    expect(parsed).not.toHaveProperty("adapterId");
  });

  it("trims the custom endpoint without rewriting its path or query, and preserves an empty credential", () => {
    expect(
      providerSchema.parse({ ...providerInput, credential: "", baseUrl: "  https://gateway.example/v1?region=cn  " }),
    ).toMatchObject({ baseUrl: "https://gateway.example/v1?region=cn", credential: "" });
  });

  it.each([
    "http://gateway.example/v1",
    "https://username:password@gateway.example/v1",
    "https://username@gateway.example/v1",
    "invalid endpoint",
  ])("rejects an invalid or credential-bearing endpoint: %s", (baseUrl) => {
    const result = providerSchema.safeParse({ ...providerInput, baseUrl });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.path).toEqual(["baseUrl"]);
  });

  it("accepts model-specific capacity, prices, variant IDs and declarative parameters", () => {
    const parsed = modelSchema.parse({ ...modelInput, reasoningFormat: "none" });
    expect(parsed).toMatchObject({ contextWindow: 1_000_000, priceIn: "0.25", supportsTools: true, parameters });
    expect(parsed.variants).toEqual([
      { id: "xhigh", parameters: { ...parameters, body: { enable_thinking: true, reasoning_effort: "xhigh" } } },
    ]);
    expect(parsed).not.toHaveProperty("reasoningFormat");
    expect(modelSchema.parse({ ...modelInput, variants: [] }).variants).toEqual([]);
  });

  it("projects API state changes without losing variants, parameters or legacy metadata", () => {
    const model: Model = {
      ...modelSchema.parse(modelInput),
      thinkingLevels: ["xhigh"],
      id: "00000000-0000-4000-8000-000000000002",
      providerName: "Gateway",
      reasoningFormat: "openai",
      createdAt: "2026-11-12T00:00:00.000Z",
      updatedAt: "2026-11-12T00:00:00.000Z",
    };
    const input = toModelInput(model);
    expect(input.variants).toEqual(model.variants);
    expect(input.supportsTools).toBe(true);
    expect(input).not.toHaveProperty("reasoningFormat");
    expect(input).not.toHaveProperty("id");
    expect(input).not.toHaveProperty("providerName");
  });

  it.each([
    {
      variants: [
        { id: "xhigh", parameters: "{}" },
        { id: "xhigh", parameters: "{}" },
      ],
    },
    { variants: [{ id: "bad id", parameters: "{}" }] },
    { variants: [{ id: "high", parameters: "invalid json" }] },
    { parameters: '{"unrecognized":true}' },
    { maxOutput: 1_000_001 },
    { inputModalities: ["image"] },
  ])("rejects inconsistent model configuration: %j", (patch) => {
    expect(modelSchema.safeParse({ ...modelInput, ...patch }).success).toBe(false);
  });
});

describe("protocol connection catalog", () => {
  it("loads and caches the shared catalog through its admin endpoint", async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ code: 200, message: "ok", data: [adapter] })));
    vi.stubGlobal("fetch", fetcher);
    const client = new QueryClient();
    try {
      expect(await client.fetchQuery(providerConnectionQueryOptions())).toEqual([adapter]);
      expect(await client.fetchQuery(providerConnectionQueryOptions())).toEqual([adapter]);
      expect(fetcher).toHaveBeenCalledOnce();
      expect(fetcher).toHaveBeenCalledWith(
        "/admin/model-config/provider-connections",
        expect.objectContaining({ method: "GET" }),
      );
    } finally {
      client.clear();
    }
  });

  it.each([{}, { items: [] }, null])(
    "rejects a malformed catalog before it enters the query cache: %j",
    async (data) => {
      vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ code: 200, message: "ok", data })));
      await expect(listProviderConnections()).rejects.toMatchObject({ status: 502, code: "INVALID_RESPONSE" });
    },
  );
});

describe("frontend legacy configuration conversion", () => {
  it("preserves vendor parameters in the editor while keeping xhigh distinct from max", () => {
    expect(
      legacyModelConfiguration({
        adapterId: "qianwen",
        protocol: "openai",
        reasoningFormat: "qwen",
        thinkingLevels: ["off", "xhigh", "max"],
        maxOutput: 8192,
      }).variants,
    ).toEqual([
      { id: "off", parameters: { body: { enable_thinking: false } } },
      { id: "xhigh", parameters: { body: { enable_thinking: true, reasoning_effort: "xhigh" } } },
      { id: "max", parameters: { body: { enable_thinking: true, reasoning_effort: "max" } } },
    ]);
    const converted = legacyModelConfiguration({
      adapterId: "minimax",
      protocol: "openai",
      reasoningFormat: "minimax",
      thinkingLevels: ["off", "high"],
      maxOutput: 8192,
    });
    expect(converted.parameters).toEqual({ body: { reasoning_split: true } });
    expect(converted.variants.map((variant) => variant.id)).toEqual(["high"]);
  });
});
