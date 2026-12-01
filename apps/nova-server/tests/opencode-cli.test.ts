import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { configurationSchema, type RuntimeEvent } from "@nova/agent-ui-contracts";
import { z } from "zod";
import { OpenCodeRuntime } from "../src/modules/runs/opencode-runtime.js";
import { openCodeExecutable, verifyOpenCodeVersion } from "../src/modules/runs/opencode-local.js";
import { openCodeStateSchema } from "../src/modules/runs/opencode-projection.js";
import type { Checkpoint, RuntimeContext } from "../src/modules/runs/runtime-adapter.js";

const executable = process.env.NOVA_OPENCODE_TEST_PATH;
test(
  "OpenCode actual CLI: configured model, immutable Skill, permissions, two turns and usage",
  { skip: !executable, timeout: 120000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "nova-acp-cli-"));
    const environment = { ...process.env };
    const runnerId = randomUUID();
    const binding = { id: randomUUID(), revision: 1, runnerId, workspaceId: "ws", canonicalCwd: ".", instructions: {} };
    let seenSkill = false;
    let seenSecondTurn = false;
    let permissionCount = 0;
    let modelRequests = 0;
    const server = createServer(async (request, response) => {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const body = z
        .object({
          model: z.string(),
          messages: z.array(z.object({ role: z.string(), content: z.unknown() }).passthrough()),
        })
        .passthrough()
        .parse(JSON.parse(Buffer.concat(chunks).toString()));
      assert.equal(body.model, "probe");
      modelRequests++;
      seenSkill ||= JSON.stringify(body.messages).includes("IMMUTABLE_SKILL_PROOF");
      const userText = body.messages
        .filter((message) => message.role === "user")
        .map((message) => JSON.stringify(message.content))
        .join(" ");
      seenSecondTurn ||= userText.includes("First") && userText.includes("Second");
      const lastUser = body.messages.findLastIndex((message) => message.role === "user");
      const useTool = !body.messages.slice(lastUser + 1).some((message) => message.role === "tool");
      response.writeHead(200, { "content-type": "text/event-stream" });
      const base = { id: "chatcmpl-probe", object: "chat.completion.chunk", created: 1800000000, model: "probe" };
      const delta = useTool
        ? {
            tool_calls: [
              {
                index: 0,
                id: "call_probe_" + modelRequests,
                type: "function",
                function: { name: "read", arguments: JSON.stringify({ path: join(root, "proof.txt") }) },
              },
            ],
          }
        : { content: "Nova probe 😀" };
      response.write(
        "data: " + JSON.stringify({ ...base, choices: [{ index: 0, delta, finish_reason: null }] }) + "\n\n",
      );
      response.write(
        "data: " +
          JSON.stringify({
            ...base,
            choices: [{ index: 0, delta: {}, finish_reason: useTool ? "tool_calls" : "stop" }],
          }) +
          "\n\n",
      );
      response.end(
        "data: " +
          JSON.stringify({
            ...base,
            choices: [],
            usage: { prompt_tokens: 17, completion_tokens: 5, total_tokens: 22 },
          }) +
          "\n\ndata: [DONE]\n\n",
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    t.after(async () => {
      for (const key of Object.keys(process.env)) if (!(key in environment)) delete process.env[key];
      Object.assign(process.env, environment);
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    });
    for (const name of ["data", "config", "cache", "state"]) await mkdir(join(root, name));
    Object.assign(process.env, {
      NOVA_OPENCODE_WORKSPACES: JSON.stringify([{ runnerId, workspaceId: "ws", root }]),
      NOVA_PROBE_MODEL_KEY: "mock",
      OPENCODE_DISABLE_AUTOUPDATE: "true",
      XDG_DATA_HOME: join(root, "data"),
      XDG_CONFIG_HOME: join(root, "config"),
      XDG_CACHE_HOME: join(root, "cache"),
      XDG_STATE_HOME: join(root, "state"),
    });
    if (executable === "global") delete process.env.NOVA_OPENCODE_PATH;
    else process.env.NOVA_OPENCODE_PATH = executable;
    t.diagnostic(`OpenCode ${await verifyOpenCodeVersion(root)}: ${openCodeExecutable()}`);
    await writeFile(join(root, "proof.txt"), "proof");
    await writeFile(
      join(root, "opencode.json"),
      JSON.stringify({
        model: "nova-probe/probe",
        small_model: "nova-probe/probe",
        providers: {
          "nova-probe": {
            name: "Probe",
            env: ["NOVA_PROBE_MODEL_KEY"],
            package: "@opencode/ai/providers/openai-compatible",
            settings: { baseURL: `http://127.0.0.1:${address.port}/v1` },
            models: { probe: { name: "Probe", tool_call: true } },
          },
        },
        permissions: [{ action: "read", resource: "*", effect: "ask" }],
      }),
    );
    const configuration = configurationSchema.parse({ backendId: "opencode", modelId: "nova-probe/probe" });
    const claim = { id: "run-1", conversationId: "conversation", workerId: "worker", fence: 1 };
    let checkpoint: Checkpoint = {
      backendId: "opencode",
      epoch: 1,
      configuration,
      nativeState: { messages: [], runs: [] },
      executions: [],
      interactions: [],
      approvals: [],
      reservedInputs: [],
    };
    const events: RuntimeEvent[] = [];
    const context: RuntimeContext = {
      runId: claim.id,
      signal: AbortSignal.timeout(90000),
      get checkpoint() {
        return checkpoint;
      },
      commit: async (batch) => {
        checkpoint = structuredClone(batch.checkpoint ?? checkpoint);
        events.push(...structuredClone(batch.events ?? []));
      },
    };
    const dependencies: ConstructorParameters<typeof OpenCodeRuntime>[0] = {
      prepared: { binding, conversation: { ownerUserId: "owner" }, run: { deadlineAt: new Date(Date.now() + 90000) } },
      claim,
      runnerReader: { readWorkspace: async () => ({ workspaceId: "ws" }) },
      remotes: {
        execute: async () => { throw new Error("Unexpected SSH command"); },
        withCommand: async () => { throw new Error("Unexpected SSH command"); },
      },
      logger: { warn: () => undefined },
      repository: {
        load: async () => ({ checkpoint, revision: 1, projection: null }),
        interactionResponse: async () => {
          permissionCount++;
          return { kind: "approval", decision: "allow", scope: "once" };
        },
      },
    };
    const first = new OpenCodeRuntime(dependencies);
    checkpoint.execution = {
      skill: {
        id: "nova.test",
        version: "1.0.0",
        name: "test",
        description: "test",
        source: "builtin",
        content: "IMMUTABLE_SKILL_PROOF",
      },
    };
    try {
      assert.deepEqual(
        await first.execute(
          {
            kind: "start",
            messageId: randomUUID(),
            input: { mode: "next_run", blocks: [{ id: "text", type: "text", text: "First" }] },
          },
          context,
        ),
        { kind: "completed", state: "succeeded" },
      );
    } finally {
      await first.dispose();
    }
    const sessionId = openCodeStateSchema.parse(checkpoint.nativeState).sessionId;
    checkpoint = { ...checkpoint, execution: {}, interactions: [], reservedInputs: [] };
    delete checkpoint.outcome;
    delete checkpoint.submissionAttempted;
    context.runId = "run-2";
    claim.id = context.runId;
    const second = new OpenCodeRuntime(dependencies);
    try {
      assert.deepEqual(
        await second.execute(
          {
            kind: "start",
            messageId: randomUUID(),
            input: { mode: "next_run", blocks: [{ id: "text", type: "text", text: "Second" }] },
          },
          context,
        ),
        { kind: "completed", state: "succeeded" },
      );
    } finally {
      await second.dispose();
    }
    assert.equal(openCodeStateSchema.parse(checkpoint.nativeState).sessionId, sessionId);
    assert.ok(seenSkill);
    assert.ok(seenSecondTurn);
    assert.ok(permissionCount > 0);
    assert.ok(modelRequests >= 3);
    assert.ok(events.some((event) => event.type === "usage.changed" && event.payload.usage.inputTokens));
    const lostWorker = new AbortController();
    context.signal = lostWorker.signal;
    context.runId = "run-lost";
    claim.id = context.runId;
    delete checkpoint.outcome;
    delete checkpoint.submissionAttempted;
    dependencies.repository.interactionResponse = async () => {
      lostWorker.abort(new Error("Worker lost"));
      return undefined;
    };
    const interrupted = new OpenCodeRuntime(dependencies);
    try {
      await assert.rejects(() =>
        interrupted.execute(
          {
            kind: "start",
            messageId: randomUUID(),
            input: { mode: "next_run", blocks: [{ id: "text", type: "text", text: "Recovery" }] },
          },
          context,
        ),
      );
    } finally {
      await interrupted.dispose();
    }
    context.signal = AbortSignal.timeout(30000);
    const requestsBeforeRecovery = modelRequests;
    const recover = new OpenCodeRuntime(dependencies);
    try {
      assert.deepEqual(await recover.execute({ kind: "recover" }, context), {
        kind: "completed",
        state: "failed",
        reason: "OPENCODE_RUN_INTERRUPTED",
      });
    } finally {
      await recover.dispose();
    }
    assert.equal(modelRequests, requestsBeforeRecovery);
    assert.equal(openCodeStateSchema.parse(checkpoint.nativeState).turns.at(-1)?.consumed, true);
  },
);
