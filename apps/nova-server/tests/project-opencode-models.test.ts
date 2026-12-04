import assert from "node:assert/strict";
import test from "node:test";
import { ProjectOpenCodeModelsService } from "../src/modules/projects/project-opencode-models.service.js";
import type { CredentialCatalogEntry } from "../src/modules/model-config/index.js";

const entry: CredentialCatalogEntry = {
  modelId: "model-1",
  upstreamName: "qwen-coder",
  contextWindow: 131_072,
  maxOutput: 16_384,
  supportsTools: true,
  supportsImages: false,
  provider: {
    id: "provider-1",
    name: "Acme",
    connectionType: "openai-compatible",
    baseUrl: "https://llm.acme.example/v1",
    credential: "sk-test",
  },
};

function service(options: {
  binding?: { remoteConnectionId: string | null } | null;
  catalog?: CredentialCatalogEntry[];
  writes?: Array<{ id: string; owner: string; path: string; content: string }>;
}) {
  const bindings = { get: async () => (options.binding === undefined ? null : options.binding) };
  const models = { listCredentialCatalog: async () => options.catalog ?? [entry] };
  const writes = options.writes ?? [];
  const remotes = {
    writeManagedFile: async (id: string, owner: string, path: string, content: string) => {
      writes.push({ id, owner, path, content });
    },
  };
  return { service: new ProjectOpenCodeModelsService(bindings as never, models as never, remotes as never), writes };
}

test("OpenCode model sync requires an SSH-bound project", async () => {
  const { service: s } = service({ binding: { remoteConnectionId: null } });
  await assert.rejects(() => s.syncModel("project-1", "owner", "model-1"), {
    details: { reason: "OPENCODE_LOCAL_WORKSPACE_REQUIRED" },
  });
  const missing = service({ binding: null });
  await assert.rejects(() => missing.service.syncModel("project-1", "owner", null), { code: "CONFLICT" });
});

test("OpenCode model sync writes the selected model as the remote default", async () => {
  const writes: Array<{ id: string; owner: string; path: string; content: string }> = [];
  const { service: s } = service({ binding: { remoteConnectionId: "remote-1" }, writes });
  const result = await s.syncModel("project-1", "owner", "model-1");
  assert.deepEqual(result, { modelId: "model-1" });
  assert.equal(writes.length, 1);
  assert.deepEqual([writes[0]!.id, writes[0]!.owner, writes[0]!.path], [
    "remote-1",
    "owner",
    ".config/opencode/opencode.json",
  ]);
  const config = JSON.parse(writes[0]!.content) as { model: string; providers: Record<string, never> };
  assert.equal(config.model, "nova-provider-1/model-1");
  assert.deepEqual(Object.keys(config.providers), ["nova-provider-1"]);
});

test("OpenCode model sync rejects a model outside the owner catalog", async () => {
  const { service: s, writes } = service({ binding: { remoteConnectionId: "remote-1" } });
  await assert.rejects(() => s.syncModel("project-1", "owner", "other-user-model"), {
    details: { reason: "MODEL_UNAVAILABLE" },
  });
  assert.equal(writes.length, 0);
});

test("OpenCode model sync with null selects the catalog default", async () => {
  const writes: Array<{ content: string }> = [];
  const { service: s } = service({ binding: { remoteConnectionId: "remote-1" }, writes: writes as never });
  const result = await s.syncModel("project-1", "owner", null);
  assert.deepEqual(result, { modelId: "model-1" });
  assert.equal((JSON.parse(writes[0]!.content) as { model: string }).model, "nova-provider-1/model-1");
});
