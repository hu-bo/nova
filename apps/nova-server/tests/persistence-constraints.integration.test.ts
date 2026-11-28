import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { eq } from "drizzle-orm";
import { Pool } from "pg";
import test from "node:test";
import { createDatabase, modelConfigs, skills } from "../database/index.js";
import { createIdentityRepository } from "../src/modules/identity/identity.repository.js";
import { createSkillRepository } from "../src/modules/skills/skill.repository.js";

const url = process.env.TEST_DATABASE_URL;

// 库级验收：本地技能身份唯一性（NULLS NOT DISTINCT + uuid 引用）与缩减后的列域约束。
test("persistence constraints with real PostgreSQL", { skip: !url }, async (t) => {
  const admin = new Pool({ connectionString: url });
  const schemaName = "nova_schema_test_" + randomUUID().replaceAll("-", "");
  await admin.query('CREATE SCHEMA "' + schemaName + '"');
  const target = new URL(url!);
  target.searchParams.set("options", "-c search_path=" + schemaName);
  const pool = new Pool({ connectionString: target.toString() });
  t.after(async () => {
    await pool.end();
    await admin.query('DROP SCHEMA "' + schemaName + '" CASCADE');
    await admin.end();
  });
  const directory = new URL("../database/migrations/", import.meta.url);
  const migrationFiles = (await readdir(directory)).filter((file) => file.endsWith(".sql")).sort();
  for (const file of migrationFiles)
    await pool.query((await readFile(new URL(file, directory), "utf8")).replaceAll('"public".', ""));

  const db = createDatabase(pool);
  const owner = await createIdentityRepository(db).resolveDevUser(randomUUID());
  const repository = createSkillRepository(db);
  const globalIdentity = (overrides: Partial<Parameters<typeof repository.insertLocalIdentity>[0]> = {}) => ({
    ownerUserId: owner,
    runnerId: randomUUID(),
    source: "runner-global" as const,
    workspaceId: null,
    relativeCwd: null,
    slug: "pdf-tools",
    description: "PDF 工具",
    ...overrides,
  });

  await t.test("repeated catalog refreshes reuse one identity row for global skills", async () => {
    const input = globalIdentity();
    const first = await repository.insertLocalIdentity(input);
    const second = await repository.insertLocalIdentity({ ...input, description: "PDF 工具(新说明)" });
    assert.equal(second.id, first.id);
    assert.equal(second.description, "PDF 工具(新说明)");
    const rows = await db.select().from(skills).where(eq(skills.source, "runner-global"));
    assert.equal(rows.length, 1);
  });

  await t.test("concurrent refreshes of the same identity settle on one row", async () => {
    const input = globalIdentity({ slug: "docx-tools" });
    const [first, second] = await Promise.all([
      repository.insertLocalIdentity(input),
      repository.insertLocalIdentity(input),
    ]);
    assert.equal(second.id, first.id);
    const rows = await db.select().from(skills).where(eq(skills.slug, "docx-tools"));
    assert.equal(rows.length, 1);
  });

  await t.test("the same slug reported by different runners stays two identities", async () => {
    const runnerA = randomUUID(), runnerB = randomUUID();
    const onA = await repository.insertLocalIdentity(globalIdentity({ runnerId: runnerA }));
    const onB = await repository.insertLocalIdentity(globalIdentity({ runnerId: runnerB }));
    assert.notEqual(onA.id, onB.id);
    const againOnA = await repository.insertLocalIdentity(globalIdentity({ runnerId: runnerA }));
    assert.equal(againOnA.id, onA.id);
  });

  await t.test("project identities distinguish workspace directories", async () => {
    const runnerId = randomUUID();
    const base = { ownerUserId: owner, runnerId, source: "runner-project" as const, slug: "git-helper", description: "Git" };
    const root = await repository.insertLocalIdentity({ ...base, workspaceId: "ws-1", relativeCwd: "." });
    const again = await repository.insertLocalIdentity({ ...base, workspaceId: "ws-1", relativeCwd: "." });
    assert.equal(again.id, root.id);
    const otherDir = await repository.insertLocalIdentity({ ...base, workspaceId: "ws-1", relativeCwd: "tools" });
    assert.notEqual(otherDir.id, root.id);
  });

  await t.test("model window columns are bounded integers", async () => {
    const [column] = (await pool.query(
      "select data_type from information_schema.columns where table_schema = current_schema() and table_name = 'model_configs' and column_name = 'context_window'",
    )).rows;
    assert.equal(column.data_type, "integer");
    const providerId = randomUUID();
    const insertModel = (name: string, contextWindow: number, maxOutput: number) =>
      db.insert(modelConfigs).values({ publicName: name, providerId, upstreamName: "u", contextWindow, maxOutput }).returning({ id: modelConfigs.id });
    const lower = await insertModel("lower-bound", 1, 1);
    assert.ok(lower[0]?.id);
    const upper = await insertModel("upper-bound", 10_000_000, 10_000_000);
    assert.ok(upper[0]?.id);
    const [stored] = await db
      .select({ contextWindow: modelConfigs.contextWindow })
      .from(modelConfigs)
      .where(eq(modelConfigs.publicName, "upper-bound"));
    assert.equal(stored.contextWindow, 10_000_000);
    const checkViolation = (error: { code?: string; cause?: { code?: string } }) =>
      (error.code ?? error.cause?.code) === "23514";
    await assert.rejects(insertModel("zero", 0, 1), checkViolation);
    await assert.rejects(insertModel("past-upper", 10_000_001, 1), checkViolation);
  });

  await t.test("retired protocol and terminal-timestamp columns are gone", async () => {
    await assert.rejects(pool.query("select schema_version from jobs"), { code: "42703" });
    await assert.rejects(pool.query("select consumed_at from pending_inputs"), { code: "42703" });
    await assert.rejects(pool.query("select removed_at from pending_inputs"), { code: "42703" });
    const [runnerColumn] = (await pool.query(
      "select data_type from information_schema.columns where table_schema = current_schema() and table_name = 'skills' and column_name = 'runner_id'",
    )).rows;
    assert.equal(runnerColumn.data_type, "uuid");
  });
});
