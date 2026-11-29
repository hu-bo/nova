import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { Pool } from "pg";
import { applySessionCommit, type AgentMessage, type ExecutionRecord, type SessionCommit, type ToolCallResult } from "@nnova/harness";
import { parseAcceptanceCriteria } from "@nova/agent-ui-contracts/spec";
import test from "node:test";
import { createDatabase } from "../database/index.js";
import { createConversationRepository } from "../src/modules/conversations/conversation.repository.js";
import { createIdentityRepository } from "../src/modules/identity/identity.repository.js";
import { createProjectRepository } from "../src/modules/projects/project.repository.js";
import { SpecService } from "../src/modules/specs/spec.service.js";
import { createRunService } from "../src/modules/runs/run.service.js";
import { nativeSnapshot } from "../src/modules/runs/runtime-adapter.js";
import { buildSystemInstructions } from "../src/modules/runs/nova-runtime.js";
import { specSkill } from "@nova/tools/harness";
import { DomainError } from "../src/shared/domain-error.js";
import { createScope } from "../src/shared/scope.js";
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

  const identities = createIdentityRepository(db);
  const ownerId = await identities.resolveDevUser("sdd-owner");
  const otherOwnerId = await identities.resolveDevUser("sdd-other");
  const { id: projectId } = await createProjectRepository(db).create({ ownerUserId: ownerId, name: "SDD integration" });
  const service = new SpecService(db);
  const runService = createRunService(db);
  const conversations = createConversationRepository(db);
  const withConversation = createScope(db).serviceTransaction({ repository: conversations });
  const workerId = "sdd-test-worker";
  type ToolResultFixture = Pick<ExecutionRecord, "name" | "input"> & {
    effects: NonNullable<ExecutionRecord["effects"]>;
    executionId?: string;
    result: Omit<ToolCallResult, "name" | "callId" | "executionId">;
  };
  type DraftStage = "requirements" | "design" | "tasks";
  const draftTool = (revision: number, stage: DraftStage, content: string): ToolResultFixture => ({
    name: "spec_update",
    effects: "read",
    input: { expectedRevision: revision, stage, content },
    result: { status: "succeeded", outcome: "known", value: { baseRevision: revision, stage, content } },
  });
  const startRun = async (
    conversationId: string,
    inputId: string,
    { answer, tools = [] }: { answer?: string; tools?: ToolResultFixture[] } = {},
  ) => {
    const prepared = await runService.prepare(conversationId, workerId);
    assert.ok(prepared && prepared.command.kind === "start");
    const { run, command, specRevision } = prepared;
    const { checkpoint } = run;
    assert.ok(checkpoint);
    assert.equal(checkpoint.reservedInputs[0]?.id, inputId);
    const claim = { id: run.id, conversationId, workerId, fence: run.fence };
    // Replace the model and tool results. Run ownership and input consumption use the worker's persistence path.
    let session = nativeSnapshot(checkpoint, run.revision);
    const commit = async (batch: SessionCommit) => {
      const next = applySessionCommit(session, batch);
      await runService.commitSession(claim, session.revision, next, batch);
      session = next;
    };
    const messages: AgentMessage[] = [{
      id: command.messageId,
      role: "user",
      parts: command.input.blocks.map((block) => {
        assert.ok(block.type === "text");
        return { type: "text", text: block.text };
      }),
    }];
    if (answer) messages.push({ id: randomUUID(), role: "assistant", parts: [{ type: "text", text: answer }] });
    await commit({ messages });
    for (const { executionId = randomUUID(), name, input, effects, result } of tools) {
      const callId = randomUUID();
      await commit({ execution: {
        executionId, callId, runId: run.id, name, input, effects,
        stepId: randomUUID(), idempotencyKey: randomUUID(), dispatch: "dispatched",
        result: { ...result, name, callId, executionId },
      } });
    }
    return { claim, specRevision, specExecution: checkpoint.specExecution };
  };
  const removeQueuedInput = (conversationId: string, inputId: string) =>
    withConversation(({ repository }) => repository.removePendingInput({ conversationId, inputId, ownerUserId: ownerId }));
  const firstQuery = "请为项目增加会话导出功能";
  const startInput = { title: firstQuery, brief: firstQuery, startGeneration: true };
  const [started, replayed] = await Promise.all([
    service.create(projectId, ownerId, startInput, "first-query"),
    service.create(projectId, ownerId, startInput, "first-query"),
  ]);
  assert.equal(started.id, replayed.id);
  const initialSnapshot = await withConversation(
    ({ repository }) => repository.snapshot(started.conversationId, ownerId),
    { isolationLevel: "repeatable read", accessMode: "read only" },
  );
  assert.equal(initialSnapshot.pendingInputs.length, 1, "Spec creation and first generation must enqueue atomically and idempotently");
  const [initialInput] = initialSnapshot.pendingInputs;
  assert.ok(initialInput);
  assert.deepEqual(initialInput.input.blocks, [{ id: "text", type: "text", text: firstQuery }]);
  assert.equal(initialInput.input.configuration?.mode, "plan");
  assert.equal(initialInput.input.mode, "next_run");
  assert.equal(initialSnapshot.conversation.specId, started.id);
  const created = await service.create(projectId, ownerId, { title: "导出", brief: "导出规格内容" }, "create-once");
  assert.deepEqual(await service.create(projectId, ownerId, { title: "导出", brief: "导出规格内容" }, "create-once"), created);
  await assert.rejects(service.get(randomUUID(), created.id, ownerId), (error) => error instanceof DomainError && error.code === "NOT_FOUND");
  await assert.rejects(service.get(projectId, created.id, otherOwnerId), (error) => error instanceof DomainError && error.code === "NOT_FOUND");

  const generation = await service.generate(projectId, created.id, ownerId, 1, "requirements", undefined, undefined, "late-generation");
  const savedInitial = await service.save(projectId, created.id, ownerId, 1, "requirements", requirements("手动保存的当前内容。"));
  const duplicateGeneration = await service.generate(projectId, created.id, ownerId, 1, "requirements", undefined, undefined, "late-generation");
  assert.equal(duplicateGeneration.pendingInputId, generation.pendingInputId);

  const firstGeneration = await startRun(started.conversationId, initialInput.id, { answer: "导出时需要包含附件吗？" });
  await runService.finish(firstGeneration.claim, "succeeded");
  assert.equal((await service.get(projectId, started.id, ownerId)).revision, 1, "a clarification must not replace the requirements draft");

  const lateText = requirements("不应覆盖手动保存版本的迟到生成内容。");
  const lateGeneration = await startRun(created.conversationId, generation.pendingInputId, {
    answer: lateText,
    tools: [draftTool(1, "requirements", lateText)],
  });
  await runService.finish(lateGeneration.claim, "succeeded");
  const afterLateGeneration = await service.get(projectId, created.id, ownerId);
  assert.equal(afterLateGeneration.currentRevision, savedInitial.revision);
  assert.equal(afterLateGeneration.requirementsMd, requirements("手动保存的当前内容。"));
  const conversation = await conversations.findById({ id: created.conversationId, ownerUserId: ownerId });
  assert.equal(conversation?.activeRunId, null, "the old generation run must have released the conversation");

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

  const uncertain = await startRun(created.conversationId, first.pendingInputId, { tools: [{
    name: "bash", input: { command: "make" }, effects: "write",
    result: { status: "failed", outcome: "unknown" },
  }] });
  await runService.finish(uncertain.claim, "timed_out", "RUN_DEADLINE");
  const timedOutAttempts = await service.attempts(projectId, created.id, ownerId, current.revision, "T-01");
  assert.ok(timedOutAttempts.items.find((attempt) => attempt.id === first.attemptId)?.releasedAt);
  const retryAfterTimeout = await service.startAttempt(projectId, created.id, "T-01", ownerId, current.revision, undefined, "retry-after-timeout");
  assert.notEqual(retryAfterTimeout.attemptId, first.attemptId);
  await removeQueuedInput(created.conversationId, retryAfterTimeout.pendingInputId);
  const attemptEvidence = async (taskKey: string, requestKey: string, note: string) => {
    const attempt = await service.startAttempt(projectId, created.id, taskKey, ownerId, current.revision, undefined, requestKey);
    await removeQueuedInput(created.conversationId, attempt.pendingInputId);
    await service.recordEvidence(projectId, created.id, ownerId, { expectedRevision: current.revision, evidenceId: randomUUID(), taskKey, checkKey: "C-01", source: { kind: "manual", attemptId: attempt.attemptId, passed: true, note } });
  };
  const unmatchedAttempt = await service.startAttempt(projectId, created.id, "T-01", ownerId, current.revision, undefined, "task-one-unmatched-check");
  const unmatchedRun = await startRun(created.conversationId, unmatchedAttempt.pendingInputId, { tools: [
    { name: "bash", input: { command: "different", args: ["ok"] }, effects: "read", result: { status: "succeeded", outcome: "known", value: { exitCode: 0 } } },
    { name: "bash", input: { command: "printf", args: ["ok"] }, effects: "read", result: { status: "succeeded", outcome: "known", value: { exitCode: 1 } } },
  ] });
  await runService.finish(unmatchedRun.claim, "succeeded");
  current = await service.get(projectId, created.id, ownerId);
  assert.equal(current.tasks.find((task) => task.key === "T-01")?.status, "needs_verification");
  assert.ok(!current.evidence.some((entry) => entry.source === "automatic" && entry.attemptId === unmatchedAttempt.attemptId));
  const automaticAttempt = await service.startAttempt(projectId, created.id, "T-01", ownerId, current.revision, undefined, "task-one-automatic-check");
  const automaticOperationId = randomUUID();
  const automaticRun = await startRun(created.conversationId, automaticAttempt.pendingInputId, { tools: [
    { executionId: automaticOperationId, name: "bash", input: { command: "printf", args: ["ok"] }, effects: "read", result: { status: "succeeded", outcome: "known", value: { exitCode: 0 } } },
  ] });
  await runService.finish(automaticRun.claim, "succeeded");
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
  const settleSkillDraft = async (content: string, stage: DraftStage = "requirements", advanceWhileRunning = false) => {
    const { revision } = await service.get(projectId, skillSpec.id, ownerId);
    const input = await withConversation(({ repository }) => repository.enqueue({
      conversationId: skillSpec.conversationId,
      ownerUserId: ownerId,
      mode: "next_run",
      blocks: [{ id: "text", type: "text", text: "请修订草稿" }],
    }));
    const { claim, specRevision, specExecution } = await startRun(skillSpec.conversationId, input.id, {
      tools: [draftTool(revision, stage, content)],
    });
    assert.equal(specExecution?.kind, "discussion");
    assert.equal(specExecution.revision, revision, "recovery context must reference the exact saved revision");
    assert.equal(specRevision?.revision, revision);
    if (advanceWhileRunning) await service.save(projectId, skillSpec.id, ownerId, revision, "requirements", requirements("保留用户的新版本"));
    await runService.finish(claim, "succeeded");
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
