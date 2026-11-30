import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { Pool } from "pg";
import { configurationSchema } from "@nova/agent-ui-contracts";
import { createDatabase, projects } from "../database/index.js";
import { createConversationRepository } from "../src/modules/conversations/conversation.repository.js";
import { createRunService } from "../src/modules/runs/run.service.js";
import type { Checkpoint } from "../src/modules/runs/runtime-adapter.js";
import { createScope } from "../src/shared/scope.js";
import "../src/modules/runs/opencode-runtime.js";

const url = process.env.TEST_DATABASE_URL;
test("ACP database transactions fence submission, replies, consumption and recovery", { skip: !url }, async (t) => {
  const admin = new Pool({ connectionString: url });
  const schemaName = "nova_acp_test_" + randomUUID().replaceAll("-", "");
  await admin.query(`CREATE SCHEMA "${schemaName}"`);
  const scopedUrl = new URL(url!);
  scopedUrl.searchParams.set("options", `-c search_path=${schemaName}`);
  const pool = new Pool({ connectionString: scopedUrl.toString() });
  t.after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA "${schemaName}" CASCADE`);
    await admin.end();
  });
  const directory = new URL("../database/migrations/", import.meta.url);
  for (const file of (await readdir(directory)).filter((file) => file.endsWith(".sql")).sort())
    await pool.query((await readFile(new URL(file, directory), "utf8")).replaceAll('"public".', ""));
  const db = createDatabase(pool);
  const [project] = await db.insert(projects).values({ ownerUserId: "1", name: "ACP" }).returning();
  assert.ok(project);
  const conversations = createConversationRepository(db);
  const transaction = createScope(db).serviceTransaction({ conversations });
  const configuration = configurationSchema.parse({ backendId: "opencode", modelId: "mock/model" });
  const conversation = await transaction(({ conversations }) =>
    conversations.create({
      ownerUserId: "1",
      mode: "project",
      title: "ACP",
      projectId: project.id,
      metadata: {
        configuration,
        binding: {
          id: randomUUID(),
          revision: 1,
          runnerId: randomUUID(),
          workspaceId: "ws",
          canonicalCwd: ".",
          instructions: {},
        },
      },
      initialInput: { blocks: [{ id: "text", type: "text", text: "hello" }] },
    }),
  );
  const worker = createRunService(db);
  // A separate scope represents the API process: no in-memory promise or Worker adapter is shared.
  const api = createRunService(db);
  const prepared = await worker.prepare(conversation.id, "worker-1");
  assert.ok(prepared);
  const claim = {
    id: prepared.run.id,
    conversationId: conversation.id,
    workerId: "worker-1",
    fence: prepared.run.fence,
  };
  let current = await worker.load(claim);
  const approval = {
    id: randomUUID(),
    revision: 1,
    state: "pending" as const,
    kind: "approval" as const,
    callId: "call",
    toolName: "write",
    args: null,
    risk: "write" as const,
    allowedScopes: ["once" as const],
  };
  const checkpoint: Checkpoint = {
    ...current.checkpoint,
    submissionAttempted: true,
    interactions: [{ ...approval, acpRequest: { id: "rpc-1", allow: "once", reject: "reject" } }],
  };
  await worker.commit(claim, current.revision, checkpoint, [
    { runId: claim.id, type: "interaction.changed", payload: { interaction: approval } },
  ]);
  assert.equal(await worker.heartbeat(claim), true);
  assert.equal(await api.prepare(conversation.id, "competitor"), null);
  const allow = { kind: "approval" as const, decision: "allow" as const, scope: "once" as const };
  await assert.rejects(() => api.respond(claim.id, approval.id, "2", 1, allow));
  await assert.rejects(() => api.respond(claim.id, approval.id, "1", 2, allow));
  await assert.rejects(() => api.respond(claim.id, approval.id, "1", 1, { ...allow, scope: "session" }));
  const response = await promisify(execFile)(
    process.execPath,
    [
      "--import",
      "tsx",
      fileURLToPath(new URL("./fixtures/opencode-respond.mjs", import.meta.url)),
      claim.id,
      approval.id,
    ],
    { env: { ...process.env, TEST_DATABASE_URL: scopedUrl.toString() }, windowsHide: true },
  );
  const resolved = JSON.parse(response.stdout);
  assert.deepEqual(await api.respond(claim.id, approval.id, "1", 1, allow), resolved);
  await assert.rejects(() => api.respond(claim.id, approval.id, "1", 1, { ...allow, decision: "deny" }));
  await worker.commit(claim, null, checkpoint);
  assert.deepEqual(await worker.interactionResponse(claim, approval.id), allow);
  assert.equal("acpRequest" in resolved, false);
  await worker.releaseForRecovery(claim);
  const takeover = await worker.prepare(conversation.id, "worker-2");
  assert.equal(takeover?.command.kind, "recover");
  assert.ok(takeover);
  const nextClaim = { ...claim, workerId: "worker-2", fence: takeover.run.fence };
  await assert.rejects(() => worker.interactionResponse(claim, approval.id));
  current = await worker.load(nextClaim);
  const reserved = current.checkpoint.reservedInputs[0]!;
  await worker.commit(
    nextClaim,
    current.revision,
    current.checkpoint,
    [
      {
        runId: nextClaim.id,
        type: "message.committed",
        payload: {
          message: {
            id: reserved.messageId,
            runId: nextClaim.id,
            sequence: "0",
            role: "user",
            state: "completed",
            blocks: [{ id: "text", type: "text", text: "hello" }],
            createdAt: new Date().toISOString(),
          },
        },
      },
    ],
    [reserved.id],
  );
  await worker.finish(nextClaim, "failed", "OPENCODE_RUN_INTERRUPTED");
  const view = await transaction(({ conversations }) => conversations.snapshot(conversation.id, "1"), {
    isolationLevel: "repeatable read",
    accessMode: "read only",
  });
  assert.equal(view.run?.state, "failed");
  assert.equal(view.messages.filter((message) => message.role === "user").length, 1);
  assert.equal(view.pendingInputs.length, 0);
});
