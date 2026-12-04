import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { Duplex } from "node:stream";
import type { ClientChannel } from "ssh2";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";
import {
  applyEvent,
  configurationSchema,
  productEventSchema,
  type InteractionResponse,
  type Snapshot,
} from "@nova/agent-ui-contracts";
import { OpenCodeAcp } from "../src/modules/runs/opencode-acp.js";
import { OpenCodeRuntime } from "../src/modules/runs/opencode-runtime.js";
import { openCodeLocalDirectory, openCodeVersionSchema } from "../src/modules/runs/opencode-local.js";
import { openCodeStateSchema } from "../src/modules/runs/opencode-projection.js";
import { validateAgentProfile } from "../src/modules/runs/agent-profile.js";
import type { Checkpoint, RuntimeContext } from "../src/modules/runs/runtime-adapter.js";

const fixture = fileURLToPath(new URL("./fixtures/opencode-acp.mjs", import.meta.url));
test("OpenCode ACP: prompt fencing, two turns, permissions, loss recovery, cancellation and isolation", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "nova-acp-test-"));
  const runnerId = randomUUID();
  const binding = {
    id: randomUUID(),
    revision: 1,
    runnerId,
    workspaceId: "workspace",
    canonicalCwd: ".",
    instructions: {},
  };
  const previousMapping = process.env.NOVA_OPENCODE_WORKSPACES;
  process.env.NOVA_OPENCODE_WORKSPACES = JSON.stringify([{ runnerId, workspaceId: "workspace", root }]);
  t.after(async () => {
    if (previousMapping === undefined) delete process.env.NOVA_OPENCODE_WORKSPACES;
    else process.env.NOVA_OPENCODE_WORKSPACES = previousMapping;
    await rm(root, { recursive: true, force: true });
  });
  const configuration = configurationSchema.parse({ backendId: "opencode", modelId: "mock/model" });
  let checkpoint: Checkpoint;
  let snapshot: Snapshot;
  let revision = 0;
  let consumed = 0;
  const controller = new AbortController();
  const claim = { id: "run-1", conversationId: "conversation", workerId: "worker", fence: 1 };
  const context: RuntimeContext = {
    runId: claim.id,
    signal: controller.signal,
    get checkpoint() {
      return checkpoint;
    },
    commit: async (batch) => {
      checkpoint = structuredClone(batch.checkpoint ?? checkpoint);
      for (const event of batch.events ?? []) {
        const next = structuredClone(event);
        if (next.type === "message.started" || next.type === "message.committed") {
          const prior = snapshot.messages.find((message) => message.id === next.payload.message.id);
          next.payload.message.sequence = prior?.sequence ?? String(snapshot.messages.length + 1);
        }
        snapshot = applyEvent(
          snapshot,
          productEventSchema.parse({ ...next, sequence: String(BigInt(snapshot.cursor) + 1n) }),
        );
      }
      consumed += batch.consumedInputIds?.length ?? 0;
      checkpoint.reservedInputs = checkpoint.reservedInputs.filter(
        (input) => !batch.consumedInputIds?.includes(input.id),
      );
      revision++;
    },
  };
  function start(runId: string, inherit = false) {
    const nativeState = inherit ? checkpoint.nativeState : { messages: [], runs: [] };
    claim.id = runId;
    context.runId = runId;
    checkpoint = {
      backendId: "opencode",
      epoch: 1,
      configuration,
      nativeState,
      executions: [],
      interactions: [],
      approvals: [],
      reservedInputs: [{ id: "input-" + runId, messageId: randomUUID() }],
    };
    snapshot = {
      conversation: {
        id: "conversation",
        mode: "project",
        projectId: randomUUID(),
        title: "test",
        epoch: 1,
        configuration,
      },
      cursor: "0",
      messages: [],
      beforeSequence: null,
      run: null,
      operations: [],
      interactions: [],
      pendingInputs: [],
      plan: [],
      goal: null,
      capabilities: {
        tools: true,
        approval: true,
        question: false,
        steering: false,
        resume: true,
        compact: false,
        images: false,
        files: false,
      },
    };
  }
  let decision: "allow" | "deny" | "wait" | "hold" = "allow";
  const dependencies: ConstructorParameters<typeof OpenCodeRuntime>[0] = {
    prepared: { binding, conversation: { ownerUserId: "owner" }, run: { deadlineAt: new Date(Date.now() + 60000) } },
    claim,
    logger: { warn: () => undefined },
    runnerReader: { readWorkspace: async () => ({ workspaceId: "workspace" }) },
    remotes: {
      execute: async () => { throw new Error("Unexpected SSH command"); },
      withCommand: async () => { throw new Error("Unexpected SSH command"); },
      writeManagedFile: async () => { throw new Error("Unexpected SSH write"); },
    },
    models: { listCredentialCatalog: async () => [] },
    repository: {
      load: async () => ({ checkpoint: structuredClone(checkpoint), revision, projection: snapshot }),
      interactionResponse: async (): Promise<InteractionResponse | undefined> => {
        if (decision === "hold") return undefined;
        if (decision === "wait") {
          controller.abort("cancel");
          return undefined;
        }
        return { kind: "approval", scope: "once", decision };
      },
    },
  };
  const runtime = (scenario = "normal") =>
    new OpenCodeRuntime(
      dependencies,
      (cwd, notify, request) => new OpenCodeAcp(cwd, notify, request, process.execPath, [fixture, scenario]),
    );
  function command(text: string) {
    return {
      kind: "start" as const,
      messageId: checkpoint.reservedInputs[0]!.messageId,
      input: { mode: "next_run" as const, blocks: [{ id: "text", type: "text" as const, text }] },
    };
  }
  await t.test("never writes a prompt when the durable submission marker fails", async () => {
    start("uncommitted");
    const adapter = runtime();
    const commit = context.commit;
    context.commit = async (batch) => {
      if (batch.checkpoint?.submissionAttempted) throw new Error("Persistence unavailable");
      await commit(batch);
    };
    try {
      assert.deepEqual(await adapter.execute(command("Must not submit"), context), {
        kind: "completed",
        state: "failed",
        reason: "PERSISTENCE_FAILED",
      });
      await assert.rejects(() => readFile(join(root, "submissions.jsonl")), { code: "ENOENT" });
    } finally {
      context.commit = commit;
      await adapter.dispose();
    }
  });
  await t.test("accepts once and uses the immutable skill body with assistant audience", async () => {
    start("run-1");
    checkpoint.execution = {
      skill: {
        id: "skill",
        version: "1.0.0",
        name: "skill",
        source: "platform",
        description: "test",
        content: "PINNED_BODY",
      },
    };
    const adapter = runtime();
    try {
      assert.equal((await adapter.execute(command("First"), context)).kind, "completed");
    } finally {
      await adapter.dispose();
    }
    assert.equal(consumed, 1);
    assert.equal(snapshot.messages[0]?.role, "user");
    assert.equal(snapshot.operations[0]?.state, "succeeded");
    assert.equal(snapshot.interactions[0]?.allowedScopes?.length, 1);
    assert.equal(await readFile(join(root, "effect.txt"), "utf8"), "once\n");
    const sent = JSON.parse((await readFile(join(root, "submissions.jsonl"), "utf8")).trim());
    assert.deepEqual(sent.prompt[1], { type: "text", text: "PINNED_BODY", annotations: { audience: ["assistant"] } });
    assert.equal(openCodeStateSchema.parse(checkpoint.nativeState).usage?.inputTokens, 11);
    assert.equal(snapshot.usage?.contextUsed, 15);
  });
  await t.test("loads the same session and denies without executing the tool", async () => {
    start("run-2", true);
    decision = "deny";
    const adapter = runtime();
    try {
      await adapter.execute(command("Second"), context);
    } finally {
      await adapter.dispose();
    }
    assert.equal(consumed, 2);
    assert.equal(openCodeStateSchema.parse(checkpoint.nativeState).sessionId, "session");
    assert.equal(await readFile(join(root, "effect.txt"), "utf8"), "once\n");
    assert.equal(snapshot.operations[0]?.state, "failed");
    assert.equal(snapshot.messages.filter((message) => message.role === "user").length, 1);
  });
  await t.test("does not resubmit an input after the prompt response is lost", async () => {
    start("run-3", true);
    const adapter = runtime("drop");
    try {
      await assert.rejects(() => adapter.execute(command("Lost"), context), { code: "OPENCODE_DISCONNECTED" });
    } finally {
      await adapter.dispose();
    }
    assert.equal(checkpoint.submissionAttempted, true);
    assert.equal(consumed, 2);
    const submissions = await readFile(join(root, "submissions.jsonl"), "utf8");
    const takeover = runtime();
    try {
      assert.deepEqual(await takeover.execute({ kind: "recover" }, context), {
        kind: "completed",
        state: "failed",
        reason: "OPENCODE_RUN_INTERRUPTED",
      });
    } finally {
      await takeover.dispose();
    }
    assert.equal(consumed, 3);
    assert.equal(await readFile(join(root, "submissions.jsonl"), "utf8"), submissions);
    const again = runtime();
    try {
      await again.execute({ kind: "recover" }, context);
    } finally {
      await again.dispose();
    }
    assert.equal(consumed, 3);
  });
  await t.test("checks process version, mode and workspace admission", async () => {
    start("bad-version");
    // V1 渠道（opencode-ai 1.x）、预发布和越界主版本拒绝；基线及以上的 2.x 稳定版放行。
    for (const output of ["1.19.6", "opencode v1.19.6", "2.4.0", "3.0.0", "2.4.1-beta", "2.4", ""])
      assert.equal(openCodeVersionSchema.safeParse(output).success, false, output);
    for (const output of ["2.4.1", "2.4.3", "opencode v2.4.4", "2.4.4\n", "2.9.0"])
      assert.equal(openCodeVersionSchema.safeParse(output).success, true, output);
    const adapter = runtime("wrong-version");
    try {
      await assert.rejects(() => adapter.execute(command("no"), context));
    } finally {
      await adapter.dispose();
    }
    for (const mode of ["plan", "auto"] as const)
      assert.throws(() => validateAgentProfile({ ...configuration, mode }, "project", false));
    assert.throws(() => validateAgentProfile(configuration, "chat", false));
    assert.throws(() => validateAgentProfile(configuration, "project", true));
    assert.doesNotThrow(() => validateAgentProfile({ ...configuration, remoteConnectionId: "remote" }, "project", false));
    await assert.rejects(() => openCodeLocalDirectory({ ...binding, canonicalCwd: ".." }));
    await assert.rejects(() => openCodeLocalDirectory({ ...binding, runnerId: randomUUID() }));
  });
  await t.test("reports a missing SSH installation before opening ACP or submitting input", async () => {
    start("ssh-missing");
    const adapter = new OpenCodeRuntime({
      ...dependencies,
      prepared: {
        ...dependencies.prepared,
        binding: {
          ...binding,
          runnerId: null,
          remoteConnectionId: "remote",
          workspaceId: "ssh:remote",
          canonicalCwd: "/project",
        },
      },
      runnerReader: {
        readWorkspace: async () => {
          throw new Error("SSH must not read a Runner");
        },
      },
      remotes: {
        execute: async (id, owner, cwd, executable, args) => {
          assert.deepEqual(
            [id, owner, cwd, executable, args],
            ["remote", "owner", "/project", "opencode", ["--version"]],
          );
          return { exitCode: 127, stdout: "", stderr: "opencode: not found", truncated: false };
        },
        withCommand: async () => {
          throw new Error("Missing OpenCode must not start ACP");
        },
        writeManagedFile: async () => {
          throw new Error("Missing OpenCode must not receive the model catalog");
        },
      },
    });
    try {
      await assert.rejects(() => adapter.execute(command("hello"), context), { code: "OPENCODE_NOT_INSTALLED" });
      assert.equal(checkpoint.submissionAttempted, undefined);
      assert.equal(checkpoint.reservedInputs.length, 1);
    } finally {
      await adapter.dispose();
    }
  });
  await t.test("rejects a remote V1 install before opening ACP or submitting input", async () => {
    start("ssh-v1");
    const adapter = new OpenCodeRuntime({
      ...dependencies,
      prepared: {
        ...dependencies.prepared,
        binding: {
          ...binding,
          runnerId: null,
          remoteConnectionId: "remote",
          workspaceId: "ssh:remote",
          canonicalCwd: "/project",
        },
      },
      runnerReader: {
        readWorkspace: async () => {
          throw new Error("SSH must not read a Runner");
        },
      },
      remotes: {
        // 远程装的是 V1 渠道（opencode-ai 1.19.6）：预检必须拒绝，且不进入 ACP。
        execute: async () => ({ exitCode: 0, stdout: "opencode v1.19.6\n", stderr: "", truncated: false }),
        withCommand: async () => {
          throw new Error("OpenCode V1 must not start ACP");
        },
        writeManagedFile: async () => {
          throw new Error("OpenCode V1 must not receive the model catalog");
        },
      },
    });
    try {
      await assert.rejects(() => adapter.execute(command("hello"), context), { code: "OPENCODE_VERSION_REQUIRED" });
      assert.equal(checkpoint.submissionAttempted, undefined);
      assert.equal(checkpoint.reservedInputs.length, 1);
    } finally {
      await adapter.dispose();
    }
  });
  await t.test("executes ACP through the bound SSH stream without a local workspace mapping", async () => {
    start("ssh-stream");
    const managedFiles: Array<{ id: string; owner: string; path: string; content: string }> = [];
    const adapter = new OpenCodeRuntime({
      ...dependencies,
      prepared: {
        ...dependencies.prepared,
        binding: {
          ...binding,
          runnerId: null,
          remoteConnectionId: "remote",
          workspaceId: "ssh:remote",
          canonicalCwd: "/project",
        },
      },
      runnerReader: {
        readWorkspace: async () => {
          throw new Error("SSH must not read a Runner");
        },
      },
      remotes: {
        execute: async () => ({ exitCode: 0, stdout: "opencode v2.4.4\n", stderr: "", truncated: false }),
        writeManagedFile: async (id, owner, path, content) => {
          managedFiles.push({ id, owner, path, content });
        },
        withCommand: async (id, owner, cwd, executable, args, operation) => {
          assert.deepEqual([id, owner, cwd, executable, args], ["remote", "owner", "/project", "opencode", ["acp"]]);
          const child = spawn(process.execPath, [fixture], { cwd: root, stdio: "pipe", windowsHide: true });
          const stream = Object.assign(Duplex.from({ readable: child.stdout, writable: child.stdin }), {
            stderr: child.stderr,
            close: () => {
              child.kill();
            },
          });
          try {
            // The fixture process supplies duplex stdio in place of ssh2's ClientChannel.
            return await operation(stream as ClientChannel, root);
          } finally {
            child.kill();
          }
        },
      },
    });
    try {
      assert.deepEqual(await adapter.execute(command("SSH hello"), context), { kind: "completed", state: "succeeded" });
      assert.ok(snapshot.messages.some((message) => message.role === "assistant"));
      assert.equal(checkpoint.submissionAttempted, true);
      assert.equal(checkpoint.reservedInputs.length, 0);
    } finally {
      await adapter.dispose();
    }
    // 空目录也要下发（清掉执行机残留），且旧会话的 free-form 模型引用原样透传给会话校验。
    assert.deepEqual(managedFiles.map((file) => [file.id, file.owner, file.path]), [
      ["remote", "owner", ".config/opencode/opencode.json"],
    ]);
    assert.equal(JSON.parse(managedFiles[0]!.content).model, undefined);
  });
  await t.test("distributes the Nova catalog and maps the model row id to the OpenCode reference", async () => {
    start("ssh-model-map", true);
    await rm(join(root, "config.json"), { force: true });
    const providerId = randomUUID();
    const modelId = randomUUID();
    const ref = `nova-${providerId}/${modelId}`;
    checkpoint.configuration = configurationSchema.parse({ backendId: "opencode", modelId });
    const adapter = new OpenCodeRuntime({
      ...dependencies,
      prepared: {
        ...dependencies.prepared,
        binding: {
          ...binding,
          runnerId: null,
          remoteConnectionId: "remote",
          workspaceId: "ssh:remote",
          canonicalCwd: "/project",
        },
      },
      runnerReader: {
        readWorkspace: async () => {
          throw new Error("SSH must not read a Runner");
        },
      },
      models: {
        listCredentialCatalog: async (owner) => {
          assert.equal(owner, "owner");
          return [
            {
              modelId,
              upstreamName: "qwen-coder",
              contextWindow: 131_072,
              maxOutput: 16_384,
              supportsTools: true,
              supportsImages: false,
              provider: {
                id: providerId,
                name: "Nova 网关",
                connectionType: "openai-compatible",
                baseUrl: "https://gateway.example/v1",
                credential: "sk-downloaded",
              },
            },
          ];
        },
      },
      remotes: {
        execute: async () => ({ exitCode: 0, stdout: "opencode v2.4.4\n", stderr: "", truncated: false }),
        writeManagedFile: async (_id, _owner, _path, content) => {
          const config = JSON.parse(content) as { model: string; providers: Record<string, never> };
          assert.equal(config.model, ref);
          assert.deepEqual(Object.keys(config.providers), ["nova-" + providerId]);
        },
        withCommand: async (_id, _owner, _cwd, _executable, _args, operation) => {
          const child = spawn(process.execPath, [fixture], {
            cwd: root,
            stdio: "pipe",
            windowsHide: true,
            env: { ...process.env, NOVA_TEST_ACP_MODEL: ref },
          });
          const stream = Object.assign(Duplex.from({ readable: child.stdout, writable: child.stdin }), {
            stderr: child.stderr,
            close: () => {
              child.kill();
            },
          });
          try {
            return await operation(stream as ClientChannel, root);
          } finally {
            child.kill();
          }
        },
      },
    });
    try {
      assert.deepEqual(await adapter.execute(command("Map model"), context), { kind: "completed", state: "succeeded" });
    } finally {
      await adapter.dispose();
    }
    // 会话按映射后的引用切换模型，而不是 Nova 行 ID。
    const sets = (await readFile(join(root, "config.json"), "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as { configId: string; value: string });
    assert.deepEqual(sets.find((item) => item.configId === "model"), {
      sessionId: "session",
      configId: "model",
      value: ref,
    });
  });
  await t.test("cancels while waiting for permission and requires confirmation", async () => {
    start("cancel", true);
    decision = "wait";
    const adapter = runtime();
    try {
      assert.deepEqual(await adapter.execute(command("Cancel"), context), { kind: "completed", state: "cancelled" });
    } finally {
      await adapter.dispose();
    }
    assert.equal(await adapter.cancel(claim.id, "cancel"), "cancel");
    assert.equal(snapshot.interactions[0]?.state, "cancelled");
  });
  await t.test("deadline cancellation settles as timed_out", async () => {
    start("timeout");
    context.signal = AbortSignal.timeout(200);
    decision = "hold";
    const adapter = runtime();
    try {
      assert.deepEqual(await adapter.execute(command("Timeout"), context), {
        kind: "completed",
        state: "timed_out",
        reason: "RUN_DEADLINE",
      });
    } finally {
      await adapter.dispose();
    }
    assert.equal(snapshot.interactions[0]?.state, "cancelled");
  });
  await t.test("concurrent conversations execute in their own bound directories", async () => {
    await Promise.all([mkdir(join(root, "a")), mkdir(join(root, "b"))]);
    await Promise.all(
      ["a", "b"].map(async (directory) => {
        let ownCheckpoint: Checkpoint = {
          backendId: "opencode",
          epoch: 1,
          configuration,
          nativeState: {},
          executions: [],
          interactions: [],
          approvals: [],
          reservedInputs: [],
        };
        const ownContext: RuntimeContext = {
          runId: directory,
          signal: AbortSignal.timeout(5000),
          get checkpoint() {
            return ownCheckpoint;
          },
          commit: async (batch) => {
            ownCheckpoint = structuredClone(batch.checkpoint ?? ownCheckpoint);
          },
        };
        const adapter = new OpenCodeRuntime(
          {
            ...dependencies,
            prepared: { ...dependencies.prepared, binding: { ...binding, canonicalCwd: directory } },
            repository: {
              load: async () => ({ checkpoint: ownCheckpoint, revision: 1, projection: null }),
              interactionResponse: async () => ({ kind: "approval", decision: "allow", scope: "once" }),
            },
          },
          (cwd, notify, request) => new OpenCodeAcp(cwd, notify, request, process.execPath, [fixture]),
        );
        try {
          assert.deepEqual(
            await adapter.execute(
              {
                kind: "start",
                messageId: randomUUID(),
                input: { mode: "next_run", blocks: [{ id: "text", type: "text", text: directory }] },
              },
              ownContext,
            ),
            { kind: "completed", state: "succeeded" },
          );
        } finally {
          await adapter.dispose();
        }
        assert.equal(await readFile(join(root, directory, "effect.txt"), "utf8"), "once\n");
        assert.equal(
          openCodeStateSchema.parse(ownCheckpoint.nativeState).cwd,
          await openCodeLocalDirectory({ ...binding, canonicalCwd: directory }),
        );
      }),
    );
  });
});
