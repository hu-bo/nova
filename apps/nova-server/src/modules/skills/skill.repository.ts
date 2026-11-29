import { and, asc, desc, eq, ilike, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { createScope, defineRepository, type Scope } from "../../shared/scope.js";
import { skillUsers, skills, skillVersions, type Database } from "../../../database/index.js";
import type { SkillExecutionRequirements, SkillSource } from "@nova/agent-ui-contracts";
import type { SkillRow } from "../../../database/schema/skill.table.js";
import type { SkillUserRow } from "../../../database/schema/skill-user.table.js";

/** 项目范围过滤：undefined=不过滤，null=仅个人技能（无项目归属），否则限定项目。 */
function projectScopeFilter(projectId?: string | null) {
  if (projectId === undefined) return undefined;
  if (projectId === null) return isNull(skillUsers.projectId);
  return eq(skillUsers.projectId, projectId);
}

function withUser(skill: typeof skills.$inferSelect, user: SkillUserRow | null): SkillRow {
  return {
    ...skill,
    ownerUserId: user?.ownerUserId ?? null,
    projectId: user?.projectId ?? null,
    runnerId: user?.runnerId ?? null,
    workspaceId: user?.workspaceId ?? null,
    relativeCwd: user?.relativeCwd ?? null,
  };
}

/**
 * Skills 数据访问（docs/design/nova-skills.md §8.1）。SQL 全部留在本层；
 * 版本行不可变：没有 UPDATE/DELETE skill_versions 正文的入口（红线 4、§6）。
 */
export const skillRepository = defineRepository(({ db, requireTransaction }) => ({
  async findRowById(id: string) {
    const [row] = await db
      .select({ skill: skills, user: skillUsers })
      .from(skills)
      .leftJoin(skillUsers, eq(skills.id, skillUsers.skillId))
      .where(eq(skills.id, id));
    return row ? withUser(row.skill, row.user) : undefined;
  },
  async findOwnedRow(id: string, ownerUserId: string) {
    const [row] = await db
      .select({ skill: skills, user: skillUsers })
      .from(skills)
      .innerJoin(skillUsers, eq(skills.id, skillUsers.skillId))
      .where(and(eq(skills.id, id), eq(skillUsers.ownerUserId, ownerUserId)));
    return row ? withUser(row.skill, row.user) : undefined;
  },
  async findBuiltinBySlug(slug: string) {
    const [row] = await db
      .select({ skill: skills, user: skillUsers })
      .from(skills)
      .leftJoin(skillUsers, eq(skills.id, skillUsers.skillId))
      .where(and(eq(skills.source, "builtin"), eq(skills.slug, slug)));
    return row ? withUser(row.skill, row.user) : undefined;
  },
  async listBuiltins() {
    const rows = await db
      .select({ skill: skills })
      .from(skills)
      .where(eq(skills.source, "builtin"))
      .orderBy(asc(skills.slug));
    return rows.map(({ skill }) => withUser(skill, null));
  },
  /** 平台目录：当前用户所有 platform 技能；可按项目过滤（projectId=null 表示个人技能）。 */
  async listPlatform(ownerUserId: string, filters: { projectId?: string | null; q?: string; limit: number; cursor?: { updatedAt: Date; id: string } }) {
    const projectFilter = projectScopeFilter(filters.projectId);
    const where = and(
      eq(skills.source, "platform"),
      eq(skillUsers.ownerUserId, ownerUserId),
      projectFilter,
      filters.q
        ? or(ilike(skills.slug, `%${filters.q}%`), ilike(skills.description, `%${filters.q}%`))
        : undefined,
      filters.cursor
        ? or(
            lt(skills.updatedAt, filters.cursor.updatedAt),
            and(eq(skills.updatedAt, filters.cursor.updatedAt), lt(skills.id, filters.cursor.id)),
          )
        : undefined,
    );
    return db
      .select({ skill: skills, user: skillUsers })
      .from(skills)
      .innerJoin(skillUsers, eq(skills.id, skillUsers.skillId))
      .where(where)
      .orderBy(desc(skills.updatedAt), desc(skills.id))
      .limit(filters.limit + 1)
      .then((rows) => rows.map(({ skill, user }) => withUser(skill, user)));
  },
  /** 本地技能 ID 按用户与逻辑工作区稳定；设备路径仅作为最近一次扫描定位信息。 */
  async findLocalIdentity(input: {
    ownerUserId: string;
    runnerId: string;
    source: Extract<SkillSource, "runner-global" | "runner-project">;
    projectId: string | null;
    workspaceId: string | null;
    relativeCwd: string | null;
    slug: string;
  }) {
    const scopeFilter = and(
      eq(skillUsers.ownerUserId, input.ownerUserId),
      eq(skills.source, input.source),
      input.projectId === null ? isNull(skillUsers.projectId) : eq(skillUsers.projectId, input.projectId),
      eq(skills.slug, input.slug),
    );
    const [row] = await db
      .select({ skill: skills, user: skillUsers })
      .from(skills)
      .innerJoin(skillUsers, eq(skills.id, skillUsers.skillId))
      .where(
        input.source === "runner-project" && input.projectId === null
          ? and(
              scopeFilter,
              eq(skillUsers.runnerId, input.runnerId),
              input.workspaceId === null ? isNull(skillUsers.workspaceId) : eq(skillUsers.workspaceId, input.workspaceId),
              input.relativeCwd === null ? isNull(skillUsers.relativeCwd) : eq(skillUsers.relativeCwd, input.relativeCwd),
            )
          : scopeFilter,
      )
      .orderBy(asc(skills.createdAt), asc(skills.id))
      .limit(1);
    if (row || input.projectId === null || input.source !== "runner-project")
      return row ? withUser(row.skill, row.user) : undefined;

    // 迁移窗口内复用唯一定位到的旧项目行，避免更换 Runner 后丢失已接受版本。
    const [legacy] = await db
      .select({ skill: skills, user: skillUsers })
      .from(skills)
      .innerJoin(skillUsers, eq(skills.id, skillUsers.skillId))
      .where(
        and(
          eq(skillUsers.ownerUserId, input.ownerUserId),
          eq(skills.source, input.source),
          isNull(skillUsers.projectId),
          eq(skillUsers.runnerId, input.runnerId),
          input.workspaceId === null ? isNull(skillUsers.workspaceId) : eq(skillUsers.workspaceId, input.workspaceId),
          input.relativeCwd === null ? isNull(skillUsers.relativeCwd) : eq(skillUsers.relativeCwd, input.relativeCwd),
          eq(skills.slug, input.slug),
        ),
      )
      .limit(1);
    return legacy ? withUser(legacy.skill, legacy.user) : undefined;
  },
  async insertLocalIdentity(input: {
    ownerUserId: string;
    runnerId: string;
    source: Extract<SkillSource, "runner-global" | "runner-project">;
    projectId: string | null;
    workspaceId: string | null;
    relativeCwd: string | null;
    slug: string;
    description: string;
  }) {
    requireTransaction();
    const identity =
      input.source === "runner-project" && input.projectId === null
        ? [input.ownerUserId, input.source, input.projectId, input.runnerId, input.workspaceId, input.relativeCwd, input.slug]
        : [input.ownerUserId, input.source, input.projectId, input.slug];
    await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${JSON.stringify(identity)}, 0))`);
    const locator = {
      ownerUserId: input.ownerUserId,
      runnerId: input.runnerId,
      source: input.source,
      projectId: input.projectId,
      workspaceId: input.workspaceId,
      relativeCwd: input.relativeCwd,
      slug: input.slug,
    };
    const existing = await this.findLocalIdentity(locator);
    if (existing) {
      const [user] = await db
        .update(skillUsers)
        .set({
          projectId: input.projectId,
          runnerId: input.runnerId,
          workspaceId: input.workspaceId,
          relativeCwd: input.relativeCwd,
        })
        .where(eq(skillUsers.skillId, existing.id))
        .returning();
      const [skill] = await db
        .update(skills)
        .set({
          description: input.description,
          updatedAt: new Date(),
        })
        .where(eq(skills.id, existing.id))
        .returning();
      return skill && user ? withUser(skill, user) : existing;
    }
    const [skill] = await db
      .insert(skills)
      .values({ source: input.source, slug: input.slug, description: input.description })
      .onConflictDoNothing()
      .returning();
    if (skill) {
      const [user] = await db
        .insert(skillUsers)
        .values({
          skillId: skill.id,
          ownerUserId: input.ownerUserId,
          projectId: input.projectId,
          runnerId: input.runnerId,
          workspaceId: input.workspaceId,
          relativeCwd: input.relativeCwd,
        })
        .returning();
      if (!user) throw new Error("Local skill ownership registration failed");
      return withUser(skill, user);
    }
    const raced = await this.findLocalIdentity(locator);
    if (!raced) throw new Error("Local skill identity registration failed");
    return raced;
  },
  /** 兼容查询：一个 Runner 上全部本地来源索引。 */
  async listAllLocalByRunner(ownerUserId: string, runnerRowId: string) {
    const rows = await db
      .select({ skill: skills, user: skillUsers })
      .from(skills)
      .innerJoin(skillUsers, eq(skills.id, skillUsers.skillId))
      .where(and(eq(skillUsers.ownerUserId, ownerUserId), eq(skillUsers.runnerId, runnerRowId)));
    return rows.map(({ skill, user }) => withUser(skill, user));
  },
  async listLocalForEnvironment(input: {
    ownerUserId: string;
    projectId: string | null;
    runnerRowId: string | null;
    workspaceId: string | null;
    relativeCwd: string | null;
  }) {
    return db
      .select({ skill: skills, version: skillVersions, user: skillUsers })
      .from(skills)
      .innerJoin(skillUsers, eq(skills.id, skillUsers.skillId))
      .innerJoin(skillVersions, eq(skills.currentPublishedVersionId, skillVersions.id))
      .where(
        and(
          eq(skillUsers.ownerUserId, input.ownerUserId),
          or(
            and(eq(skills.source, "runner-global"), isNull(skillUsers.projectId)),
            input.projectId ? and(eq(skills.source, "runner-project"), eq(skillUsers.projectId, input.projectId)) : undefined,
            input.runnerRowId
              ? and(
                  eq(skills.source, "runner-project"),
                  isNull(skillUsers.projectId),
                  eq(skillUsers.runnerId, input.runnerRowId),
                  input.workspaceId === null ? isNull(skillUsers.workspaceId) : eq(skillUsers.workspaceId, input.workspaceId),
                  input.relativeCwd === null ? isNull(skillUsers.relativeCwd) : eq(skillUsers.relativeCwd, input.relativeCwd),
                )
              : undefined,
          ),
        ),
      )
      .orderBy(asc(skills.createdAt), asc(skills.id))
      .then((rows) => rows.map(({ skill, version, user }) => ({ skill: withUser(skill, user), version })));
  },
  async listLocalForVersionIds(input: { ownerUserId: string; projectId: string | null; versionIds: readonly string[] }) {
    if (input.versionIds.length === 0) return [];
    return db
      .select({ skill: skills, version: skillVersions, user: skillUsers })
      .from(skills)
      .innerJoin(skillUsers, eq(skills.id, skillUsers.skillId))
      .innerJoin(skillVersions, eq(skills.id, skillVersions.skillId))
      .where(
        and(
          eq(skillUsers.ownerUserId, input.ownerUserId),
          inArray(skillVersions.id, [...input.versionIds]),
          or(
            and(eq(skills.source, "runner-global"), isNull(skillUsers.projectId)),
            input.projectId
              ? and(eq(skills.source, "runner-project"), eq(skillUsers.projectId, input.projectId))
              : undefined,
          ),
        ),
      )
      .orderBy(asc(skills.createdAt), asc(skills.id))
      .then((rows) => rows.map(({ skill, version, user }) => ({ skill: withUser(skill, user), version })));
  },
  async listLocalByProject(input: { ownerUserId: string; runnerRowId: string; workspaceId: string; relativeCwd: string }) {
    const rows = await db
      .select({ skill: skills, user: skillUsers })
      .from(skills)
      .innerJoin(skillUsers, eq(skills.id, skillUsers.skillId))
      .where(
        and(
          eq(skillUsers.ownerUserId, input.ownerUserId),
          eq(skills.source, "runner-project"),
          eq(skillUsers.runnerId, input.runnerRowId),
          eq(skillUsers.workspaceId, input.workspaceId),
          eq(skillUsers.relativeCwd, input.relativeCwd),
        ),
      );
    return rows.map(({ skill, user }) => withUser(skill, user));
  },
  async insertPlatformSkill(input: {
    ownerUserId: string;
    projectId: string | null;
    slug: string;
    displayName: string | null;
    description: string;
    draftBody: string;
    draftRequirements: SkillExecutionRequirements;
  }) {
    requireTransaction();
    const [skill] = await db
      .insert(skills)
      .values({
        source: "platform",
        slug: input.slug,
        displayName: input.displayName,
        description: input.description,
        draftBody: input.draftBody,
        draftRequirements: input.draftRequirements,
      })
      .returning();
    if (!skill) throw new Error("Skill draft creation failed");
    const [user] = await db
      .insert(skillUsers)
      .values({ skillId: skill.id, ownerUserId: input.ownerUserId, projectId: input.projectId })
      .returning();
    if (!user) throw new Error("Skill ownership registration failed");
    return withUser(skill, user);
  },
  /** 内置登记行（source=builtin，无所有者）；slug 唯一索引由并发兜底使用。 */
  async insertBuiltinSkill(input: { slug: string; displayName: string | null; description: string }) {
    const [skill] = await db
      .insert(skills)
      .values({ source: "builtin", slug: input.slug, displayName: input.displayName, description: input.description })
      .returning();
    if (!skill) throw new Error("Builtin skill registration failed");
    return withUser(skill, null);
  },
  /** 草稿保存携带 expectedRevision 防并发覆盖（§8.2）；返回 undefined 表示 revision 不符或不可见。 */
  async updateDraft(
    skillId: string,
    ownerUserId: string,
    expectedRevision: number,
    patch: { draftBody: string; slug: string; description: string; requirements: SkillExecutionRequirements },
  ) {
    const [skill] = await db
      .update(skills)
      .set({
        draftBody: patch.draftBody,
        slug: patch.slug,
        description: patch.description,
        draftRequirements: patch.requirements,
        draftRevision: sql`${skills.draftRevision} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(skills.id, skillId),
          eq(skills.draftRevision, expectedRevision),
          inArray(skills.id, db.select({ skillId: skillUsers.skillId }).from(skillUsers).where(eq(skillUsers.ownerUserId, ownerUserId))),
        ),
      )
      .returning();
    return skill ? this.findOwnedRow(skillId, ownerUserId) : undefined;
  },
  async disableSkill(skillId: string, ownerUserId: string) {
    const [skill] = await db
      .update(skills)
      .set({ disabled: true, updatedAt: new Date() })
      .where(
        and(
          eq(skills.id, skillId),
          inArray(skills.id, db.select({ skillId: skillUsers.skillId }).from(skillUsers).where(eq(skillUsers.ownerUserId, ownerUserId))),
        ),
      )
      .returning();
    return skill ? this.findOwnedRow(skillId, ownerUserId) : undefined;
  },
  async setCurrentPublishedVersion(skillId: string, versionId: string) {
    await db
      .update(skills)
      .set({ currentPublishedVersionId: versionId, updatedAt: new Date() })
      .where(eq(skills.id, skillId));
  },

  // ---- skill_versions：不可变，只有插入与读取 ----
  async findVersion(skillId: string, version: string) {
    const [row] = await db
      .select()
      .from(skillVersions)
      .where(and(eq(skillVersions.skillId, skillId), eq(skillVersions.version, version)));
    return row;
  },
  async findVersionById(versionId: string) {
    const [row] = await db.select().from(skillVersions).where(eq(skillVersions.id, versionId));
    return row;
  },
  /** 同摘要复用版本行：本地快照按 (skillId, sha256) 命中已有版本（§4.3 末段）。 */
  async findVersionBySha(skillId: string, sha256: string) {
    const [row] = await db
      .select()
      .from(skillVersions)
      .where(and(eq(skillVersions.skillId, skillId), eq(skillVersions.sha256, sha256)))
      .limit(1);
    return row;
  },
  /** 本地磁盘摘要 → 已接受版本（快照复用与漂移判定的同一事实源）。 */
  async findVersionBySourceSha(skillId: string, sourceSha256: string) {
    const [row] = await db
      .select()
      .from(skillVersions)
      .where(and(eq(skillVersions.skillId, skillId), eq(skillVersions.sourceSha256, sourceSha256)))
      .limit(1);
    return row;
  },
  async countVersions(skillId: string) {
    const [row] = await db
      .select({ total: sql<number>`count(*)::int` })
      .from(skillVersions)
      .where(eq(skillVersions.skillId, skillId));
    return Number(row?.total ?? 0);
  },
  async insertVersion(input: {
    skillId: string;
    version: string;
    body: string;
    slug: string;
    description: string;
    displayName: string | null;
    requirements: SkillExecutionRequirements;
    sha256: string;
    sourceSha256: string | null;
    resources: { path: string; size: number; sha256: string }[] | null;
  }) {
    const [row] = await db.insert(skillVersions).values(input).onConflictDoNothing().returning();
    if (row) return row;
    const existing = await this.findVersion(input.skillId, input.version);
    if (!existing) throw new Error("Skill version insert failed");
    return existing;
  },
  async listVersions(skillId: string, filters: { limit: number; cursor?: Date }) {
    return db
      .select()
      .from(skillVersions)
      .where(
        and(
          eq(skillVersions.skillId, skillId),
          filters.cursor ? lt(skillVersions.createdAt, filters.cursor) : undefined,
        ),
      )
      .orderBy(desc(skillVersions.createdAt), desc(skillVersions.id))
      .limit(filters.limit + 1);
  },
  /** 目录合并的批量摘要查询：按 (skillId, source_sha256) 命中本地已接受版本，避免逐条查询。 */
  async listVersionsBySourceSha(pairs: readonly { skillId: string; sourceSha256: string }[]) {
    if (pairs.length === 0) return [];
    return db
      .select()
      .from(skillVersions)
      .where(
        inArray(
          sql`(${skillVersions.skillId}, ${skillVersions.sourceSha256})`,
          pairs.map((pair) => sql`(${pair.skillId}::uuid, ${pair.sourceSha256})`),
        ),
      );
  },
}));
function repositoryForScope(scope: Scope) {
  return scope.get(skillRepository);
}

type SkillRepositoryMethods = ReturnType<typeof repositoryForScope>;
type SkillRepositoryTransactionMethods = Omit<SkillRepositoryMethods, "tx">;

export type SkillRepository = SkillRepositoryMethods & {
  transaction<R>(operation: (repository: SkillRepositoryTransactionMethods) => Promise<R>): Promise<R>;
};

export function createSkillRepository(db: Database): SkillRepository {
  const scope = createScope(db);
  return Object.assign(repositoryForScope(scope), {
    transaction<R>(operation: (repository: SkillRepositoryTransactionMethods) => Promise<R>) {
      return scope.transaction((transactionScope) => operation(repositoryForScope(transactionScope)));
    },
  });
}
