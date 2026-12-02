import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";
import type { Principal } from "../src/modules/identity/index.js";
import type {
  ModelConfigRepository,
  ModelRow,
  ProviderRow,
} from "../src/modules/model-config/model-config.repository.js";
import { ModelConfigService } from "../src/modules/model-config/model-config.service.js";
import { ModelCatalog } from "../src/modules/model-config/model-catalog.js";
import {
  createModelBodySchema,
  createProviderBodySchema,
  updateProviderBodySchema,
} from "../src/modules/model-config/model-config.schema.js";
import { createCredentialCipher } from "../src/shared/credential-cipher.js";
import {
  createUserModelProfileSchema,
  UserModelProfilesService,
} from "../src/modules/model-config/user-model-profiles.js";
import type { ServiceTransaction } from "../src/shared/scope.js";

const encryptionKey = "ab".repeat(32);
const principal: Principal = { identityId: "test-owner", localUserId: randomUUID(), roles: ["admin"] };
const customBaseURL = "https://gateway.example/tenant/models/v1";
const credential = "test-provider-secret";
const createdAt = new Date("2026-11-12T00:00:00Z");

function providerRow(overrides: Partial<ProviderRow> = {}): ProviderRow {
  return {
    id: randomUUID(),
    adapterId: "deepseek",
    protocol: "openai",
    connectionType: null,
    parameters: {},
    name: "Private gateway",
    baseUrl: customBaseURL,
    credentialCiphertext: null,
    credentialMasked: "masked",
    enabled: true,
    ownerId: principal.localUserId,
    deletedAt: null,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

function modelRow(providerId: string, overrides: Partial<ModelRow> = {}): ModelRow {
  return {
    id: randomUUID(),
    providerId,
    publicName: "existing-model",
    upstreamName: "upstream-model",
    contextWindow: 32000,
    maxOutput: 8192,
    thinkingLevels: ["low"],
    parameters: {},
    variants: null,
    supportsTools: true,
    version: 1,
    parallelToolCalls: true,
    reasoningFormat: "deepseek",
    supportsImages: false,
    enabled: true,
    priceIn: "0",
    priceOut: "0",
    priceCacheRead: "0",
    deletedAt: null,
    createdAt,
    updatedAt: createdAt,
    ...overrides,
  };
}

function fixture(
  initialProviders: ProviderRow[] = [],
  initialModels: ModelRow[] = [],
  upstreamFetch?: typeof globalThis.fetch,
) {
  const providers = new Map(initialProviders.map((provider) => [provider.id, structuredClone(provider)]));
  const models = new Map(initialModels.map((model) => [model.id, structuredClone(model)]));
  const writes = { providers: 0, models: 0 };
  const unexpected = (): never => {
    throw new Error("Unexpected repository operation in model-config test");
  };
  const findModel = (id: string) => {
    const model = models.get(id);
    const provider = model && providers.get(model.providerId);
    return model && provider ? { ...model, providerName: provider.name } : undefined;
  };
  const repository: ModelConfigRepository = {
    tx: () => repository,
    async listVisibleModels(owner) {
      return [...models.values()].flatMap((model) => {
        const provider = providers.get(model.providerId);
        if (!provider?.enabled || !model.enabled || (provider.ownerId !== null && provider.ownerId !== owner))
          return [];
        return [{ model, provider }];
      });
    },
    createPrivateProfile: unexpected,
    updatePrivateProfile: unexpected,
    deletePrivateProfile: unexpected,
    async listProviders() {
      return [...providers.values()];
    },
    async findProvider(id) {
      return providers.get(id);
    },
    async lockProvider(id) {
      return providers.get(id);
    },
    async hasProviderModels(id) {
      return [...models.values()].some((model) => model.providerId === id);
    },
    async createProvider(input) {
      const saved = providerRow({
        ...input,
        adapterId: input.adapterId ?? null,
        credentialCiphertext: input.credentialCiphertext ?? null,
        enabled: input.enabled ?? false,
        ownerId: input.ownerId ?? null,
      });
      writes.providers++;
      providers.set(saved.id, saved);
      return saved;
    },
    async updateProvider(id, patch) {
      const current = providers.get(id);
      if (!current) return undefined;
      const saved = providerRow({
        ...current,
        ...patch,
        adapterId: patch.adapterId === undefined ? current.adapterId : patch.adapterId,
        credentialCiphertext:
          patch.credentialCiphertext === undefined ? current.credentialCiphertext : patch.credentialCiphertext,
        enabled: patch.enabled ?? current.enabled,
        ownerId: patch.ownerId === undefined ? current.ownerId : patch.ownerId,
      });
      writes.providers++;
      providers.set(id, saved);
      return saved;
    },
    deleteProvider: unexpected,
    async listModels() {
      return [...models.keys()].flatMap((id) => {
        const model = findModel(id);
        return model ? [model] : [];
      });
    },
    async findModel(id) {
      return findModel(id);
    },
    async isModelNameTaken(name, exceptId) {
      return [...models.values()].some((model) => model.id !== exceptId && model.publicName === name);
    },
    async createModel(input) {
      const saved = modelRow(input.providerId, {
        ...input,
        thinkingLevels: input.thinkingLevels ?? [],
        parallelToolCalls: input.parallelToolCalls ?? true,
        reasoningFormat: input.reasoningFormat ?? "none",
        supportsImages: input.supportsImages ?? false,
        enabled: input.enabled ?? false,
        priceIn: input.priceIn ?? "0",
        priceOut: input.priceOut ?? "0",
        priceCacheRead: input.priceCacheRead ?? "0",
      });
      writes.models++;
      models.set(saved.id, saved);
      return saved;
    },
    async updateModel(id, patch) {
      const current = models.get(id);
      if (!current) return undefined;
      const saved = { ...current, ...patch };
      models.set(id, saved);
      writes.models++;
      return saved;
    },
    deleteModel: unexpected,
  };
  const transaction: ServiceTransaction<{ repository: ModelConfigRepository }> = async (operation) =>
    operation({ repository });
  return {
    service: new ModelConfigService(repository, encryptionKey, transaction, upstreamFetch),
    profiles: new UserModelProfilesService(repository, encryptionKey, transaction),
    providers,
    models,
    writes,
  };
}

function modelInput(providerId: string, extra: Record<string, unknown> = {}) {
  return createModelBodySchema.parse({
    publicName: "new-model",
    providerId,
    upstreamName: "configured-upstream",
    contextWindow: 32000,
    maxOutput: 8192,
    variants: [],
    ...extra,
  });
}


test("window sizes accept the interface bounds and reject values outside them", () => {
  const base = {
    publicName: "bounded",
    providerId: randomUUID(),
    upstreamName: "bounded-upstream",
    variants: [],
  };
  for (const window of [1, 10_000_000]) {
    assert.equal(
      createModelBodySchema.safeParse({ ...base, contextWindow: window, maxOutput: window }).success,
      true,
      `window ${window} is within the interface bound`,
    );
  }
  for (const window of [0, 10_000_001, 4096.5]) {
    assert.equal(
      createModelBodySchema.safeParse({ ...base, contextWindow: window, maxOutput: 1 }).success,
      false,
      `window ${window} is outside the integer bound`,
    );
  }
});

test("a provider can change its gateway or name without altering its registered models", async () => {
  const provider = providerRow();
  const model = modelRow(provider.id);
  const state = fixture([provider], [model]);
  const updated = await state.service.updateProvider(
    provider.id,
    updateProviderBodySchema.parse({
      name: "Renamed",
      baseUrl: "https://new-gateway.example/v1",
    }),
    principal,
  );
  assert.equal(updated.name, "Renamed");
  assert.equal(updated.baseUrl, "https://new-gateway.example/v1");
  assert.equal(updated.protocol, "openai");
  assert.deepEqual(state.models.get(model.id), model);
});

test("revealing a provider credential returns the decrypted secret for copying", async () => {
  const state = fixture();
  const input = createProviderBodySchema.parse({
    connectionType: "openai-chat",
    name: "Gateway",
    baseUrl: customBaseURL,
    credential,
  });
  const saved = await state.service.createProvider(input, principal);
  assert.deepEqual(await state.service.revealProviderCredential(saved.id), { credential });
});

test("revealing a credential rejects a credential-less or unknown provider", async () => {
  const tombstone = providerRow({ credentialCiphertext: null });
  const state = fixture([tombstone]);
  await assert.rejects(state.service.revealProviderCredential(tombstone.id), { code: "NOT_FOUND" });
  await assert.rejects(state.service.revealProviderCredential(randomUUID()), { code: "NOT_FOUND" });
});

test("the upstream model list follows the stored base url and credential", async () => {
  const cipher = createCredentialCipher(encryptionKey);
  const provider = providerRow({
    adapterId: "qianwen",
    protocol: "openai",
    baseUrl: "https://maas.qianwenaiapi.com/compatible-mode/v1/",
    credentialCiphertext: cipher.encrypt(credential),
  });
  const requests: { url: string; authorization: string | null }[] = [];
  const fetchUpstream = (async (input, init) => {
    requests.push({ url: String(input), authorization: new Headers(init?.headers).get("authorization") });
    return Response.json({ data: [{ id: "qwen3.8-max", owned_by: "qianwen" }, { id: "qwen-plus" }] });
  }) as unknown as typeof globalThis.fetch;
  const state = fixture([provider], [], fetchUpstream);
  assert.deepEqual(await state.service.listUpstreamModels(provider.id), [
    { name: "qwen3.8-max", ownedBy: "qianwen" },
    { name: "qwen-plus", ownedBy: null },
  ]);
  assert.deepEqual(requests, [
    { url: "https://maas.qianwenaiapi.com/compatible-mode/v1/models", authorization: `Bearer ${credential}` },
  ]);
});

test("model discovery uses the selected protocol and refuses missing credentials before sending", async () => {
  const cipher = createCredentialCipher(encryptionKey);
  const legacy = providerRow({ adapterId: null, credentialCiphertext: cipher.encrypt(credential) });
  const anthropic = providerRow({
    adapterId: null,
    connectionType: "anthropic",
    protocol: "anthropic",
    credentialCiphertext: cipher.encrypt(credential),
  });
  const gemini = providerRow({
    adapterId: null,
    connectionType: "gemini",
    protocol: "gemini",
    credentialCiphertext: cipher.encrypt(credential),
  });
  const credentialless = providerRow({ credentialCiphertext: null });
  const requests: Headers[] = [];
  const state = fixture([legacy, anthropic, gemini, credentialless], [], async (_url, init) => {
    const headers = new Headers(init?.headers);
    requests.push(headers);
    return headers.has("x-goog-api-key")
      ? Response.json({ models: [{ name: "models/gemini-3" }] })
      : Response.json({ data: [] });
  });
  assert.deepEqual(await state.service.listUpstreamModels(legacy.id), []);
  assert.deepEqual(await state.service.listUpstreamModels(anthropic.id), []);
  assert.deepEqual(await state.service.listUpstreamModels(gemini.id), [{ name: "gemini-3", ownedBy: null }]);
  await assert.rejects(state.service.listUpstreamModels(credentialless.id), { code: "VALIDATION_ERROR" });
  await assert.rejects(state.service.listUpstreamModels(randomUUID()), { code: "NOT_FOUND" });
  assert.equal(requests.length, 3);
  assert.equal(requests[0]?.get("authorization"), `Bearer ${credential}`);
  assert.equal(requests[1]?.get("x-api-key"), credential);
  assert.equal(requests[1]?.get("authorization"), null);
  assert.equal(requests[2]?.get("x-goog-api-key"), credential);
});

test("upstream model list failures surface as readable domain errors", async () => {
  const cipher = createCredentialCipher(encryptionKey);
  const provider = providerRow({ adapterId: "qianwen", credentialCiphertext: cipher.encrypt(credential) });
  const rejected = fixture([provider], [], async () => new Response("denied", { status: 401 }));
  await assert.rejects(rejected.service.listUpstreamModels(provider.id), { code: "UNAUTHORIZED" });
  const malformed = fixture([provider], [], async () => Response.json({ items: [{ id: "qwen-plus" }] }));
  await assert.rejects(malformed.service.listUpstreamModels(provider.id), { code: "SERVICE_UNAVAILABLE" });
  const unreachable = fixture([provider], [], async () => {
    throw new TypeError("fetch failed");
  });
  await assert.rejects(unreachable.service.listUpstreamModels(provider.id), { code: "SERVICE_UNAVAILABLE" });
});

test("explicit connections accept model-specific variants and allow changing the provider without replacing its models", async () => {
  const state = fixture();
  const provider = await state.service.createProvider(
    createProviderBodySchema.parse({
      connectionType: "openai-chat",
      name: "Qwen",
      baseUrl: customBaseURL,
      credential,
      enabled: true,
      parameters: { headers: { "X-Region": "cn" } },
    }),
    principal,
  );
  const saved = await state.service.createModel(
    modelInput(provider.id, {
      contextWindow: 1_000_000,
      priceIn: "0.25",
      priceOut: "2",
      supportsTools: false,
      enabled: true,
      variants: [
        { id: "xhigh", label: "深入推理", parameters: { body: { enable_thinking: true, reasoning_effort: "xhigh" } } },
      ],
    }),
  );
  const before = state.models.get(saved.id);
  assert.ok(before);
  await state.service.updateProvider(provider.id, { connectionType: "openai-compatible" }, principal);
  const stored = state.models.get(saved.id);
  assert.equal(stored?.id, saved.id);
  assert.equal(stored?.providerId, provider.id);
  assert.equal(stored?.contextWindow, 1_000_000);
  assert.equal(stored?.priceIn, "0.25");
  assert.deepEqual(stored?.variants, before.variants);
  assert.equal(state.providers.get(provider.id)?.adapterId, null);
  assert.equal(state.providers.get(provider.id)?.connectionType, "openai-compatible");
  await state.profiles.validateSelection(saved.id, principal.localUserId, "xhigh");
  await state.profiles.validateSelection(saved.id, principal.localUserId, null);
  await assert.rejects(state.profiles.validateSelection(saved.id, principal.localUserId, "max"), {
    code: "INFERENCE_STRENGTH_UNAVAILABLE",
  });
  assert.equal((await state.profiles.list(principal.localUserId))[0]?.capabilities.includes("tools"), false);
});

test("changing a connection validates every model before writing any provider or model", async () => {
  const provider = providerRow({ connectionType: "openai-compatible", adapterId: null });
  const first = modelRow(provider.id, { variants: [] });
  const second = modelRow(provider.id, {
    variants: [{ id: "high", parameters: { options: { reasoningEffort: "high" } } }],
  });
  const state = fixture([provider], [first, second]);
  await assert.rejects(state.service.updateProvider(provider.id, { connectionType: "anthropic" }, principal), {
    code: "VALIDATION_ERROR",
    details: { modelId: second.id },
  });
  assert.deepEqual(state.writes, { providers: 0, models: 0 });
  assert.deepEqual(state.models.get(first.id), first);
  assert.equal(state.providers.get(provider.id)?.connectionType, "openai-compatible");
});

test("reference metadata preserves per-model capacity and price units, caches concurrent reads and tolerates outages", async () => {
  let calls = 0;
  const catalog = new ModelCatalog(async () => {
    calls++;
    return Response.json({
      alibaba: {
        models: {
          "qwen-test": {
            name: "Qwen",
            limit: { context: 1_000_000, output: 32768 },
            cost: { input: 0.3, output: 1.2, cache_read: 0.03 },
            tool_call: true,
            modalities: { input: ["text", "image"] },
          },
        },
      },
    });
  });
  const [first, second] = await Promise.all([catalog.find("qwen-test"), catalog.find("qwen-test")]);
  assert.equal(calls, 1);
  assert.deepEqual(first, second);
  assert.equal(first[0]?.contextWindow, 1_000_000);
  assert.equal(first[0]?.priceIn, "0.3");
  assert.equal(first[0]?.currency, "USD");
  assert.equal(first[0]?.priceUnit, "per-million-tokens");
  assert.deepEqual(await catalog.find("unknown-model"), []);
  const unavailable = new ModelCatalog(async () => {
    throw new Error("unavailable");
  });
  assert.deepEqual(await unavailable.find("qwen-test"), []);
});

test("provider writes require a protocol connection and never interpret legacy vendor input", async () => {
 assert.equal(createProviderBodySchema.safeParse({adapterId:"qianwen",name:"Old",baseUrl:customBaseURL,credential}).success,false);
 const state=fixture();
 const saved=await state.service.createProvider(createProviderBodySchema.parse({connectionType:"openai-compatible",name:"Generic",baseUrl:customBaseURL,credential,enabled:true}),principal);
 assert.equal(saved.adapterId,null);
 assert.equal(saved.connectionType,"openai-compatible");
 assert.equal(saved.protocol,"openai");
});
test("unconverted legacy rows expose no selectable variants until the frontend submits concrete parameters", async () => {
 const provider=providerRow(); const model=modelRow(provider.id);
 const state=fixture([provider],[model]);
 await assert.rejects(state.profiles.validateSelection(model.id,principal.localUserId,"low"),{code:"INFERENCE_STRENGTH_UNAVAILABLE"});
 await state.service.updateModel(model.id,{variants:[{id:"xhigh",parameters:{body:{reasoning_effort:"xhigh"}}}]});
 await state.profiles.validateSelection(model.id,principal.localUserId,"xhigh");
 assert.equal(state.models.get(model.id)?.variants?.[0]?.parameters.body?.reasoning_effort,"xhigh");
});
