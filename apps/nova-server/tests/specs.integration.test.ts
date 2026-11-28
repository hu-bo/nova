import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { newProductId } from "../database/schema/product-id.js";
import { readFile, readdir } from "node:fs/promises";
import { Pool } from "pg";
import { eq } from "drizzle-orm";
import { parseAcceptanceCriteria } from "@nova/agent-ui-contracts/spec";
import test from "node:test";
import { createDatabase, conversations, pendingInputs, projects, runs, specTaskAttempts } from "../database/index.js";
import { SpecService } from "../src/modules/specs/spec.service.js";
import { createRunService } from "../src/modules/runs/run.service.js";
import { buildSystemInstructions } from "../src/modules/runs/nova-runtime.js";
import { specSkill } from "@nova/tools/harness";
import { DomainError } from "../src/shared/domain-error.js";
import { passingEvidenceForCheck, validateDesign, validateTaskPlan } from "../src/modules/specs/spec.validation.js";
import type { SpecEvidence } from "../database/schema/spec-revision.table.js";

const url = process.env.TEST_DATABASE_URL;
const requirements = (value: string) => `# 会话导出\n\n${value}\n`;
const design = (criteria: string) => `# 会话导出设计\n\n## 目标\n\n保留完整会话。\n\n## 功能\n\n下载 Markdown。\n\n## 实现方案\n\n沿游标读取历史消息。\n\n## 验收标准\n\n${criteria}\n`;
const exportCriterion = "### AC-01 完整导出\n\n导出的 Markdown 包含所有历史消息，且保持原顺序。";
const taskPlan = [
  { key: "T-01", title: "准备内容", objective: "准备可导出的内容。", designRef: "设计 §1 总体结构", dependsOn: [], checks: [{ key: "C-01", criterionIds: ["AC-01"], label: "内容可读", method: { kind: "command" as const, command: "printf", args: ["ok"] } }] },
  { key: "T-02", title: "验证导出", objective: "确认导出结果。", designRef: "设计 §2 导出流程", dependsOn: ["T-01"], checks: [{ key: "C-01", criterionIds: ["AC-01"], label: "文件可下载", method: { kind: "manual" as const } }] },
];

test("task plans require a design reference before the plan can be confirmed", () => {
  const { designRef: _omitted, ...withoutRef } = taskPlan[0]!;
  assert.throws(
    () => validateTaskPlan([withoutRef] as never, ["AC-01"]),
    (error) => error instanceof DomainError && error.details?.reason === "SPEC_DESIGN_REF_MISSING" && error.details.taskKey === "T-01",
  );
  assert.throws(
    () => validateTaskPlan([{ ...taskPlan[0]!, designRef: "  " }] as never, ["AC-01"]),
    (error) => error instanceof DomainError && error.details?.reason === "SPEC_DESIGN_REF_MISSING",
  );
  assert.doesNotThrow(() => validateTaskPlan(taskPlan as never, ["AC-01"]));
});

test("requirements generation can ask for missing information before submitting a draft", () => {
  const instructions = buildSystemInstructions({
    mode: "plan", runnerInstructions: undefined, projectInstructions: "", goal: null,
    hasWorkspace: false, workspace: ".",
    specExecution: { kind: "generation", specId: "spec", revision: 1, stage: "requirements" },
  });
  assert.match(instructions, /ask the user focused questions/);
  assert.match(instructions, /instead of submitting a candidate/);
  assert.match(instructions, /Acceptance criteria are optional in requirements/);
  assert.match(specSkill.content, /After clarifying requirements, submit the draft without requiring the user to ask again/);
  assert.match(specSkill.content, /Continue drafting when the behavior and scope are clear, even without acceptance criteria/);
});

test("design validation requires populated sections and well-formed unique criteria", () => {
  const markdown = design(exportCriterion + "\n\n~~~md\n### AC-02 示例\n~~~\n\n# 其他\n### AC-03 不属于验收标准")
    .replace("## 验收标准", "## 验收标准 ##");
  assert.deepEqual(parseAcceptanceCriteria(markdown).map(({ id }) => id), ["AC-01"]);
  assert.doesNotThrow(() => validateDesign(markdown));
  assert.throws(() => validateDesign("### AC-01 导出"), (error) => error instanceof DomainError && error.details?.reason === "SPEC_DESIGN_SECTIONS_MISSING");
  assert.throws(() => validateDesign(design(exportCriterion).replace("下载 Markdown。", "")), (error) =>
    error instanceof DomainError && error.details?.reason === "SPEC_DESIGN_SECTIONS_MISSING" &&
    Array.isArray(error.details.missingSections) && error.details.missingSections.includes("功能"));
  assert.throws(() => validateDesign(design("~~~md\n### AC-01 示例\n~~~")), (error) => error instanceof DomainError && error.details?.reason === "SPEC_CRITERIA_MISSING");
  assert.throws(() => validateDesign(design(exportCriterion + "\n### AC-1 格式错误")), (error) => error instanceof DomainError && error.details?.reason === "SPEC_CRITERION_FORMAT");
  assert.throws(() => validateDesign(design("### AC-01")), (error) => error instanceof DomainError && error.details?.reason === "SPEC_CRITERION_FORMAT");
  assert.throws(() => validateDesign(design(exportCriterion + "\n### AC-01 重复")), (error) => error instanceof DomainError && error.details?.reason === "SPEC_CRITERION_DUPLICATE" && error.details.criterionId === "AC-01");
});

test("task evidence follows the current attempt and never crosses task/check boundaries", () => {
  const evidence: SpecEvidence[] = [
    { id: "carried", taskKey: "T-01", checkKey: "C-01", passed: true, source: "carried", createdBy: "owner", createdAt: "2026-11-12T00:00:00Z" },
    { id: "old-attempt", taskKey: "T-01", checkKey: "C-01", passed: true, source: "manual", attemptId: "old", createdBy: "owner", createdAt: "2026-11-12T00:00:00Z" },
    { id: "failed-check", taskKey: "T-01", checkKey: "C-02", passed: false, source: "automatic", attemptId: "current", createdBy: "owner", createdAt: "2026-11-12T00:00:00Z" },
    { id: "current-check", taskKey: "T-01", checkKey: "C-01", passed: true, source: "automatic", attemptId: "current", createdBy: "owner", createdAt: "2026-11-12T00:00:00Z" },
    { id: "other-task", taskKey: "T-02", checkKey: "C-01", passed: true, source: "manual", attemptId: "current", createdBy: "owner", createdAt: "2026-11-12T00:00:00Z" },
  ];
  assert.equal(passingEvidenceForCheck(evidence, "T-01", "C-01", undefined)?.id, "carried");
  assert.equal(passingEvidenceForCheck(evidence, "T-01", "C-01", "current")?.id, "current-check");
  assert.equal(passingEvidenceForCheck(evidence, "T-01", "C-01", "retry"), undefined);
  assert.equal(passingEvidenceForCheck(evidence, "T-01", "C-02", "current"), undefined);
  assert.equal(passingEvidenceForCheck(evidence, "T-03", "C-01", "current"), undefined);
  assert.equal(passingEvidenceForCheck(evidence, "T-02", "C-01", undefined), undefined);
});

test("spec workflow is revision-safe, idempotent, permission-scoped, and evidence-bound", { skip: !url }, async (t) => {
  const admin = new Pool({ connectionString: url });
  const schemaName = "nova_sdd_test_" + randomUUID().replaceAll("-", "");
  await admin.query(`CREATE SCHEMA "${schemaName}"`);
  const scopedUrl = new URL(url!);
  scopedUrl.searchParams.set("options", `-c search_path=${schemaName}`);
  const pool = new Pool({ connectionString: scopedUrl.toString() });
  const db = createDatabase(pool);
  t.after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA "${schemaName}" CASCADE`);
    await admin.end();
  });

  const directory = new URL("../database/migrations/", import.meta.url);
  const migrations = (await readdir(directory)).filter((file) => file.endsWith(".sql")).sort();
  for (const file of migrations)
    await pool.query((await readFile(new URL(file, directory), "utf8")).replaceAll('"public".', ""));

  const ownerId = "1";
  const projectId = randomUUID();
  await db.insert(projects).values({ id: projectId, ownerUserId: ownerId, name: "SDD integration" });
  const service = new SpecService(db);
  const firstQuery = "请为项目增加会话导出功能";
  const startInput = { title: firstQuery, brief: firstQuery, startGeneration: true };
  const [started, replayed] = await Promise.all([
    service.create(projectId, ownerId, startInput, "first-query"),
    service.create(projectId, ownerId, startInput, "first-query"),
  ]);
  assert.equal(started.id, replayed.id);
  const initialQueue = await db.select().from(pendingInputs).where(eq(pendingInputs.conversationId, started.conversationId));
  assert.equal(initialQueue.length, 1, "Spec creation and first generation must enqueue atomically and idempotently");
  assert.equal(initialQueue[0]?.payload.blocks[0]?.type, "text");
  assert.deepEqual(initialQueue[0]?.payload.blocks, [{ id: "text", type: "text", text: firstQuery }]);
  assert.equal(initialQueue[0]?.payload.configuration?.mode, "plan");
  assert.equal(initialQueue[0]?.mode, "next_run");
  assert.ok(initialQueue[0] && !("mode" in initialQueue[0].payload));
  const initialConversation = (await db.select().from(conversations).where(eq(conversations.id, started.conversationId)))[0]!;
  assert.equal(initialConversation.metadata.specId, started.id);
  const created = await service.create(projectId, ownerId, { title: "导出", brief: "导出规格内容" }, "create-once");
  assert.deepEqual(await service.create(projectId, ownerId, { title: "导出", brief: "导出规格内容" }, "create-once"), created);
  await assert.rejects(service.get(randomUUID(), created.id, ownerId), (error) => error instanceof DomainError && error.code === "NOT_FOUND");
  await assert.rejects(service.get(projectId, created.id, "2"), (error) => error instanceof DomainError && error.code === "NOT_FOUND");

  const generation = await service.generate(projectId, created.id, ownerId, 1, "requirements", undefined, undefined, "late-generation");
  const savedInitial = await service.save(projectId, created.id, ownerId, 1, "requirements", requirements("手动保存的当前内容。"));
  const duplicateGeneration = await service.generate(projectId, created.id, ownerId, 1, "requirements", undefined, undefined, "late-generation");
  assert.equal(duplicateGeneration.pendingInputId, generation.pendingInputId);

  const conversation = (await db.select().from(conversations).where(eq(conversations.id, created.conversationId)))[0]!;
  const runId = newProductId("run");
  const workerId = "sdd-test-worker";
  const runService = createRunService(db);
  const firstGeneration = await runService.prepare(started.conversationId, workerId);
  assert.ok(firstGeneration?.run.projection);
  await db.update(runs).set({ projection: {
    ...firstGeneration.run.projection,
    messages: [{
      id: randomUUID(), runId: firstGeneration.run.id, sequence: "1", role: "assistant", state: "completed",
      blocks: [{ id: "text", type: "text", text: "导出时需要包含附件吗？" }], createdAt: new Date().toISOString(),
    }],
  } }).where(eq(runs.id, firstGeneration.run.id));
  await runService.finish({ id: firstGeneration.run.id, conversationId: started.conversationId, workerId, fence: firstGeneration.run.fence }, "succeeded");
  assert.equal((await service.get(projectId, started.id, ownerId)).revision, 1, "a clarification must not replace the requirements draft");

  const lateText = requirements("不应覆盖手动保存版本的迟到生成内容。");
  const projection = {
    conversation: { id: conversation.id, title: conversation.title, mode: conversation.mode, projectId, epoch: conversation.contextEpoch, configuration: { backendId: "nova", modelId: null, mode: "plan" } },
    cursor: conversation.lastEventSequence.toString(),
    messages: [{ id: randomUUID(), runId, sequence: "1", role: "assistant", state: "completed", blocks: [{ id: randomUUID(), type: "text", text: lateText }], createdAt: new Date().toISOString() }],
    beforeSequence: null, run: null, operations: [], interactions: [], pendingInputs: [], capabilities: { tools: false, approval: false, question: false, steering: false, resume: false, compact: false, images: false, files: false },
  };
  const checkpoint = {
    backendId: "nova", epoch: conversation.contextEpoch, configuration: { backendId: "nova", modelId: null, mode: "plan" }, nativeState: { messages: [], runs: [] },
    executions: [], interactions: [], approvals: [], reservedInputs: [],
    specExecution: { kind: "generation", specId: created.id, revision: 1, stage: "requirements" },
  };
  const lateOperationId = randomUUID();
  const lateCallId = randomUUID();
  const lateDraftCheckpoint = { ...checkpoint, executions: [{
    executionId: lateOperationId, callId: lateCallId, runId, stepId: randomUUID(), idempotencyKey: randomUUID(),
    name: "spec_update", effects: "read", dispatch: "dispatched",
    input: { expectedRevision: 1, stage: "requirements", content: lateText },
    result: { name: "spec_update", callId: lateCallId, executionId: lateOperationId, status: "succeeded", outcome: "known", value: { baseRevision: 1, stage: "requirements", content: lateText } },
  }] };
  await db.insert(runs).values({ id: runId, conversationId: conversation.id, state: "running", workerId, fence: 1, leaseUntil: new Date(Date.now() + 60_000), checkpoint: lateDraftCheckpoint as never, checkpointRevision: 1, revision: 1, projection: projection as never });
  await db.update(pendingInputs).set({ status: "consumed", runId }).where(eq(pendingInputs.id, generation.pendingInputId));
  await db.update(conversations).set({ activeRunId: runId }).where(eq(conversations.id, conversation.id));
  await runService.finish({ id: runId, conversationId: conversation.id, workerId, fence: 1 }, "succeeded");
  const afterLateGeneration = await service.get(projectId, created.id, ownerId);
  assert.equal(afterLateGeneration.currentRevision, savedInitial.revision);
  assert.equal(afterLateGeneration.requirementsMd, requirements("手动保存的当前内容。"));
  const [activeConversation] = await db.select().from(conversations).where(eq(conversations.id, conversation.id));
  assert.equal(activeConversation?.activeRunId, null, "the old generation run must have released the conversation");

  const revision = afterLateGeneration.revision;
  const concurrent = await Promise.allSettled([
    service.save(projectId, created.id, ownerId, revision, "requirements", requirements("并发保存 A。")),
    service.save(projectId, created.id, ownerId, revision, "requirements", requirements("并发保存 B。")),
  ]);
  assert.equal(concurrent.filter((result) => result.status === "fulfilled").length, 1);
  const conflict = concurrent.find((result) => result.status === "rejected");
  assert.ok(conflict?.status === "rejected" && conflict.reason instanceof DomainError && conflict.reason.code === "CONFLICT");
  let current = await service.get(projectId, created.id, ownerId);
  await service.review(projectId, created.id, ownerId, current.revision, "requirements");
  current = await service.save(projectId, created.id, ownerId, current.revision, "design", design(""));
  await assert.rejects(service.review(projectId, created.id, ownerId, current.revision, "design"), (error) =>
    error instanceof DomainError && error.details?.reason === "SPEC_CRITERIA_MISSING");
  current = await service.save(projectId, created.id, ownerId, current.revision, "design", design(exportCriterion));
  current = await service.review(projectId, created.id, ownerId, current.revision, "design");
  assert.equal(current.reviews.design?.criteriaSource, "design");
  current = await service.save(projectId, created.id, ownerId, current.revision, "tasks", taskPlan);
  await service.review(projectId, created.id, ownerId, current.revision, "tasks");

  await assert.rejects(service.startAttempt(projectId, created.id, "T-02", ownerId, current.revision, undefined, "blocked-dependency"), (error) => error instanceof DomainError && error.code === "CONFLICT");
  const [first, duplicate] = await Promise.all([
    service.startAttempt(projectId, created.id, "T-01", ownerId, current.revision, undefined, "task-one"),
    service.startAttempt(projectId, created.id, "T-01", ownerId, current.revision, undefined, "task-one"),
  ]);
  assert.equal(first.attemptId, duplicate.attemptId);
  await assert.rejects(service.startAttempt(projectId, created.id, "T-01", ownerId, current.revision, undefined, "second-active"), (error) => error instanceof DomainError && error.code === "CONFLICT");

  const uncertainRunId = newProductId("run");
  const callId = randomUUID();
  const uncertainCheckpoint = {
    ...checkpoint,
    executions: [{ executionId: randomUUID(), callId, name: "bash", input: { command: "make" }, dispatch: "dispatched", effects: "write", result: { status: "failed", outcome: "unknown" } }],
    specExecution: { kind: "task", specId: created.id, revision: current.revision, taskKey: "T-01", attemptId: first.attemptId },
  };
  await db.insert(runs).values({ id: uncertainRunId, conversationId: conversation.id, state: "running", workerId, fence: 1, leaseUntil: new Date(Date.now() + 60_000), checkpoint: uncertainCheckpoint as never, checkpointRevision: 1, revision: 1 });
  await db.update(pendingInputs).set({ status: "consumed", runId: uncertainRunId }).where(eq(pendingInputs.id, first.pendingInputId));
  await db.update(conversations).set({ activeRunId: uncertainRunId }).where(eq(conversations.id, conversation.id));
  await createRunService(db).finish({ id: uncertainRunId, conversationId: conversation.id, workerId, fence: 1 }, "timed_out", "RUN_DEADLINE");
  const timedOutAttempts = await service.attempts(projectId, created.id, ownerId, current.revision, "T-01");
  assert.ok(timedOutAttempts.items.find((attempt) => attempt.id === first.attemptId)?.releasedAt);
  const retryAfterTimeout = await service.startAttempt(projectId, created.id, "T-01", ownerId, current.revision, undefined, "retry-after-timeout");
  assert.notEqual(retryAfterTimeout.attemptId, first.attemptId);
  await db.update(pendingInputs).set({ status: "removed" }).where(eq(pendingInputs.id, retryAfterTimeout.pendingInputId));
  await db.update(specTaskAttempts).set({ releasedAt: new Date() }).where(eq(specTaskAttempts.id, retryAfterTimeout.attemptId));
  const attemptEvidence = async (taskKey: string, requestKey: string, note: string) => {
    const attempt = await service.startAttempt(projectId, created.id, taskKey, ownerId, current.revision, undefined, requestKey);
    const input = (await db.select().from(pendingInputs).where(eq(pendingInputs.id, attempt.pendingInputId)))[0]!;
    await db.update(pendingInputs).set({ status: "removed" }).where(eq(pendingInputs.id, input.id));
    await db.update(specTaskAttempts).set({ releasedAt: new Date() }).where(eq(specTaskAttempts.id, attempt.attemptId));
    await service.recordEvidence(projectId, created.id, ownerId, { expectedRevision: current.revision, evidenceId: randomUUID(), taskKey, checkKey: "C-01", source: { kind: "manual", attemptId: attempt.attemptId, passed: true, note } });
  };
  const settleTaskAttempt = async (attempt: { attemptId: string; pendingInputId: string }, executions: Record<string, unknown>[]) => {
    const runId = newProductId("run");
    const checkpointForRun = {
      ...checkpoint,
      executions,
      specExecution: { kind: "task", specId: created.id, revision: current.revision, taskKey: "T-01", attemptId: attempt.attemptId },
    };
    await db.insert(runs).values({ id: runId, conversationId: conversation.id, state: "running", workerId, fence: 1, leaseUntil: new Date(Date.now() + 60_000), checkpoint: checkpointForRun as never, checkpointRevision: 1, revision: 1, projection: { ...projection, messages: [] } as never });
    await db.update(pendingInputs).set({ status: "consumed", runId }).where(eq(pendingInputs.id, attempt.pendingInputId));
    await db.update(conversations).set({ activeRunId: runId }).where(eq(conversations.id, conversation.id));
    await createRunService(db).finish({ id: runId, conversationId: conversation.id, workerId, fence: 1 }, "succeeded");
  };
  const unmatchedAttempt = await service.startAttempt(projectId, created.id, "T-01", ownerId, current.revision, undefined, "task-one-unmatched-check");
  await settleTaskAttempt(unmatchedAttempt, [
    { executionId: randomUUID(), callId: randomUUID(), name: "bash", input: { command: "different", args: ["ok"] }, dispatch: "dispatched", effects: "read", result: { status: "succeeded", outcome: "known", value: { exitCode: 0 } } },
    { executionId: randomUUID(), callId: randomUUID(), name: "bash", input: { command: "printf", args: ["ok"] }, dispatch: "dispatched", effects: "read", result: { status: "succeeded", outcome: "known", value: { exitCode: 1 } } },
  ]);
  current = await service.get(projectId, created.id, ownerId);
  assert.equal(current.tasks.find((task) => task.key === "T-01")?.status, "needs_verification");
  assert.ok(!current.evidence.some((entry) => entry.source === "automatic" && entry.attemptId === unmatchedAttempt.attemptId));
  const automaticAttempt = await service.startAttempt(projectId, created.id, "T-01", ownerId, current.revision, undefined, "task-one-automatic-check");
  const automaticOperationId = randomUUID();
  await settleTaskAttempt(automaticAttempt, [
    { executionId: automaticOperationId, callId: randomUUID(), name: "bash", input: { command: "printf", args: ["ok"] }, dispatch: "dispatched", effects: "read", result: { status: "succeeded", outcome: "known", value: { exitCode: 0 } } },
  ]);
  current = await service.get(projectId, created.id, ownerId);
  assert.ok(current.evidence.some((entry) => entry.source === "automatic" && entry.taskKey === "T-01" && entry.checkKey === "C-01" && entry.attemptId === automaticAttempt.attemptId && entry.toolOperationId === automaticOperationId));
  await attemptEvidence("T-02", "task-two", "已检查下载结果");
  current = await service.get(projectId, created.id, ownerId);
  assert.ok(current.tasks.every((task) => task.status === "passed"));
  const oldEvidence = current.evidence;
  current = await service.accept(projectId, created.id, ownerId, current.revision);
  await assert.rejects(service.startAttempt(projectId, created.id, "T-01", ownerId, current.revision, undefined, "after-acceptance"), (error) => error instanceof DomainError && error.code === "CONFLICT");
  await assert.rejects(service.recordEvidence(projectId, created.id, ownerId, { expectedRevision: current.revision, evidenceId: randomUUID(), taskKey: "T-01", checkKey: "C-01", source: { kind: "manual", attemptId: first.attemptId, passed: true, note: "late" } }), (error) => error instanceof DomainError && error.code === "CONFLICT");

  const nextTasks = taskPlan.map((task) => task.key === "T-01" ? { ...task, objective: "在新版本中准备可导出的内容。" } : task);
  current = await service.save(projectId, created.id, ownerId, current.revision, "tasks", nextTasks);
  await service.review(projectId, created.id, ownerId, current.revision, "tasks");
  for (const old of oldEvidence) {
    await service.recordEvidence(projectId, created.id, ownerId, { expectedRevision: current.revision, evidenceId: randomUUID(), taskKey: old.taskKey, checkKey: old.checkKey, source: { kind: "carried", revision: current.revision - 1, evidenceId: old.id, note: "逐项复核后确认仍适用" } });
  }
  current = await service.accept(projectId, created.id, ownerId, current.revision);
  assert.ok(current.acceptance);
  const exported = await service.export(projectId, created.id, ownerId);
  const taskFile = exported.files.find((file) => file.name === "tasks.md");
  assert.ok(taskFile?.content.includes("## T-01"));
  assert.ok(taskFile?.content.includes("[x] C-01"));
  const skillSpec = await service.create(projectId, ownerId, { title: "会话内修订", brief: "初始需求" }, "skill-spec");
  let sequence = 0n;
  const settleSkillDraft = async (content: string, stage: "requirements" | "design" | "tasks" = "requirements", advanceWhileRunning = false) => {
    await db.insert(pendingInputs).values({
      conversationId: skillSpec.conversationId, sequence: ++sequence, mode: "next_run", fingerprint: randomUUID(),
      payload: { blocks: [{ id: "text", type: "text", text: "请修订草稿" }], mode: "next_run", configuration: { backendId: "nova", modelId: null, mode: "plan" } },
    });
    const prepared = await runService.prepare(skillSpec.conversationId, workerId);
    assert.ok(prepared?.run.checkpoint && prepared.specRevision);
    const execution = prepared.run.checkpoint.specExecution;
    assert.equal(execution?.kind, "discussion");
    assert.equal(execution?.revision, prepared.specRevision.revision, "recovery context must reference the exact saved revision");
    const operationId = randomUUID(), callId = randomUUID();
    const checkpointWithDraft: NonNullable<typeof prepared.run.checkpoint> = { ...prepared.run.checkpoint, executions: [{
      executionId: operationId, callId, runId: prepared.run.id, stepId: randomUUID(), idempotencyKey: randomUUID(),
      name: "spec_update", effects: "read", dispatch: "dispatched",
      input: { expectedRevision: prepared.specRevision.revision, stage, content },
      result: { name: "spec_update", callId, executionId: operationId, status: "succeeded", outcome: "known", value: { baseRevision: prepared.specRevision.revision, stage, content } },
    }] };
    await db.update(runs).set({ checkpoint: checkpointWithDraft }).where(eq(runs.id, prepared.run.id));
    if (advanceWhileRunning) await service.save(projectId, skillSpec.id, ownerId, prepared.specRevision.revision, "requirements", requirements("保留用户的新版本"));
    await runService.finish({ id: prepared.run.id, conversationId: skillSpec.conversationId, workerId, fence: prepared.run.fence }, "succeeded");
    return service.get(projectId, skillSpec.id, ownerId);
  };
  const drafted = await settleSkillDraft(requirements("由持久化的规格工具结果更新。"));
  assert.equal(drafted.revision, 2);
  assert.equal(drafted.requirementsMd, requirements("由持久化的规格工具结果更新。"));
  assert.deepEqual(drafted.reviews, {}, "Agent draft tools cannot confirm a stage");
  const staleDraft = await settleSkillDraft(requirements("迟到工具候选"), "requirements", true);
  assert.equal(staleDraft.requirementsMd, requirements("保留用户的新版本"));
  assert.equal(staleDraft.revision, 3);

  await service.review(projectId, skillSpec.id, ownerId, staleDraft.revision, "requirements");
  assert.equal((await settleSkillDraft(design(""), "design")).revision, staleDraft.revision);
  const draftedDesign = await settleSkillDraft(design(exportCriterion), "design");
  assert.equal(draftedDesign.revision, staleDraft.revision + 1);
  assert.equal(draftedDesign.designMd, design(exportCriterion));
  await service.review(projectId, skillSpec.id, ownerId, draftedDesign.revision, "design");
  assert.equal((await settleSkillDraft("[]", "tasks")).revision, draftedDesign.revision);
  const draftedTasks = await settleSkillDraft(JSON.stringify(taskPlan), "tasks");
  assert.equal(draftedTasks.revision, draftedDesign.revision + 1);
  assert.deepEqual(draftedTasks.taskPlan, taskPlan);
  assert.equal(draftedTasks.reviews.design?.criteriaSource, "design");
});
