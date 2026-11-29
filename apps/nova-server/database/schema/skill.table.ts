import { boolean, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { SkillExecutionRequirements, SkillSource } from "@nova/agent-ui-contracts";
import type { skillVersions } from "./skill-version.table.js";

/**
 * 技能管理身份表（docs/design/nova-skills.md §8.1）：
 * - builtin/platform：保存平台草稿（draftBody/draftRequirements），草稿保存携带 draftRevision 防并发覆盖；
 *   currentPublishedVersionId 指向最新已发布版本，仅作列表展示，执行引用固定到确切版本行。
 * - 用户、项目与 Runner 环境归属保存在 skill_users；技能定义本身不携带使用者上下文。
 * - runner-global/runner-project 的磁盘文件保持唯一可编辑源，不复制一份可独立修改的草稿。
 * - 归属由服务端在已认证 Runner session 下校验，不信任客户端/Runner 上报的 ID（红线 2）。
 */
export const skills = pgTable(
  "skills",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    source: text("source").$type<SkillSource>().notNull(),
    /** frontmatter `name`：小写 kebab-case、≤64，与本地目录/文件名一致；解析派生，不允许另行维护。 */
    slug: text("slug").notNull(),
    /** 展示名（内置与平台可登记元数据）；本地技能为 null，展示回退 slug。 */
    displayName: text("display_name"),
    /** 当前草稿/登记的说明（内置登记与本地目录摘要派生；发布正文以 skill_versions 为准）。 */
    description: text("description").notNull().default(""),
    draftBody: text("draft_body"),
    draftRequirements: jsonb("draft_requirements").$type<SkillExecutionRequirements>(),
    draftRevision: integer("draft_revision").default(1).notNull(),
    /** 当前发布的 {@link skillVersions.id}，服务层保证版本归属此技能。 */
    currentPublishedVersionId: uuid("current_published_version_id"),
    /** 停用只拒绝新的选择；已接受排队/恢复与历史保持原版本可用（§6 末段）。 */
    disabled: boolean("disabled").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    // 内置确切 ID 保护：`nova.*` 由部署登记占位，磁盘同名文件不能替换（§4.3）。
    uniqueIndex("skills_builtin_slug_uidx").on(table.slug).where(sql`source = 'builtin'`),
  ],
);

/** Repository 将 skills 定义与 skill_users 归属联接后返回此领域行。 */
export type SkillRow = typeof skills.$inferSelect & {
  ownerUserId: string | null;
  projectId: string | null;
  runnerId: string | null;
  workspaceId: string | null;
  relativeCwd: string | null;
};
