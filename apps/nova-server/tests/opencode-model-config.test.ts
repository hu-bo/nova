import assert from "node:assert/strict";
import test from "node:test";
import {
  OPENCODE_CONFIG_PATH,
  buildOpenCodeModelConfig,
  openCodeModelRef,
} from "../src/modules/runs/opencode-model-config.js";
import type { CredentialCatalogEntry } from "../src/modules/model-config/index.js";

const entry = (overrides: {
  providerId: string;
  modelId: string;
  connectionType?: CredentialCatalogEntry["provider"]["connectionType"];
  name?: string;
  upstream?: string;
  images?: boolean;
  tools?: boolean;
}): CredentialCatalogEntry => ({
  modelId: overrides.modelId,
  upstreamName: overrides.upstream ?? "gpt-test",
  contextWindow: 200_000,
  maxOutput: 8_000,
  supportsTools: overrides.tools ?? true,
  supportsImages: overrides.images ?? false,
  provider: {
    id: overrides.providerId,
    name: overrides.name ?? "Acme",
    connectionType: overrides.connectionType ?? "openai-compatible",
    baseUrl: "https://llm.acme.example/v1",
    credential: "sk-test",
  },
});

test("OpenCode model config: reference format", () => {
  const item = entry({ providerId: "p-1", modelId: "m-1" });
  assert.equal(openCodeModelRef(item), "nova-p-1/m-1");
});

test("OpenCode model config: connection type maps to provider package", () => {
  const packages: Record<string, string> = {};
  for (const connectionType of [
    "openai-chat",
    "openai-compatible",
    "openai-responses",
    "anthropic",
    "gemini",
  ] as const) {
    const built = buildOpenCodeModelConfig([
      entry({ providerId: "p-" + connectionType, modelId: "m-1", connectionType }),
    ]);
    const config = JSON.parse(built.content) as {
      providers: Record<string, { package: string }>;
    };
    packages[connectionType] = config.providers["nova-p-" + connectionType]!.package;
  }
  assert.deepEqual(packages, {
    "openai-chat": "@opencode/ai/providers/openai-compatible",
    "openai-compatible": "@opencode/ai/providers/openai-compatible",
    "openai-responses": "@opencode/ai/providers/openai-compatible/responses",
    anthropic: "@opencode/ai/providers/anthropic-compatible",
    gemini: "@opencode/ai/providers/google",
  });
});

test("OpenCode model config: groups models per provider and defaults to the first entry", () => {
  const built = buildOpenCodeModelConfig([
    entry({ providerId: "p-1", modelId: "m-1", upstream: "model-a" }),
    entry({ providerId: "p-1", modelId: "m-2", upstream: "model-b", images: true, tools: false }),
    entry({ providerId: "p-2", modelId: "m-3", name: "Other", connectionType: "anthropic" }),
  ]);
  assert.equal(built.defaultRef, "nova-p-1/m-1");
  const config = JSON.parse(built.content) as Record<string, never>;
  const typed = config as unknown as {
    $schema: string;
    model: string;
    providers: Record<
      string,
      {
        name: string;
        package: string;
        settings: { baseURL: string; apiKey: string };
        models: Record<
          string,
          { modelID: string; name: string; capabilities: object; limit: { context: number; output: number } }
        >;
      }
    >;
  };
  assert.equal(typed.$schema, "https://opencode.ai/config.json");
  assert.deepEqual(Object.keys(typed.providers).sort(), ["nova-p-1", "nova-p-2"]);
  assert.equal(typed.providers["nova-p-1"]!.settings.apiKey, "sk-test");
  assert.equal(typed.providers["nova-p-1"]!.settings.baseURL, "https://llm.acme.example/v1");
  assert.deepEqual(Object.keys(typed.providers["nova-p-1"]!.models).sort(), ["m-1", "m-2"]);
  assert.equal(typed.providers["nova-p-1"]!.models["m-2"]!.modelID, "model-b");
  assert.deepEqual(typed.providers["nova-p-1"]!.models["m-2"]!.capabilities, {
    tools: false,
    input: ["text", "image"],
    output: ["text"],
  });
  assert.deepEqual(typed.providers["nova-p-1"]!.models["m-1"]!.limit, { context: 200_000, output: 8_000 });
});

test("OpenCode model config: default reference follows the selection and falls back when unknown", () => {
  const entries = [
    entry({ providerId: "p-1", modelId: "m-1" }),
    entry({ providerId: "p-1", modelId: "m-2" }),
  ];
  assert.equal(buildOpenCodeModelConfig(entries, "nova-p-1/m-2").defaultRef, "nova-p-1/m-2");
  assert.equal(buildOpenCodeModelConfig(entries, "stale/provider").defaultRef, "nova-p-1/m-1");
  assert.equal(buildOpenCodeModelConfig(entries, null).defaultRef, "nova-p-1/m-1");
});

test("OpenCode model config: empty catalog yields a config without providers or default model", () => {
  const built = buildOpenCodeModelConfig([]);
  assert.equal(built.defaultRef, null);
  assert.deepEqual(JSON.parse(built.content), { $schema: "https://opencode.ai/config.json" });
});

test("OpenCode model config: managed path is the OpenCode global config under the remote home", () => {
  assert.equal(OPENCODE_CONFIG_PATH, ".config/opencode/opencode.json");
});
