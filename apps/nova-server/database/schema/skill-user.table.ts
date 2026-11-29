import { index, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { userIdColumn } from "./user-id.js";
import type { users } from "./user.table.js";
import type { projects } from "./project.table.js";
import type { runners } from "./runner-token.table.js";
import { skills } from "./skill.table.js";

/** 用户、逻辑项目与本地运行位置对技能定义的归属。每个技能最多有一个所有者范围。 */
export const skillUsers = pgTable(
  "skill_users",
  {
    /** 此用户范围记录对应的 {@link skills.id}，一对一扩展技能定义。 */
    skillId: uuid("skill_id")
      .primaryKey()
      .references(() => skills.id, { onDelete: "cascade" }),
    /** 用户技能归属用户的 {@link users.id}；内置技能不创建归属行。 */
    ownerUserId: userIdColumn("owner_user_id").notNull(),
    /** 用户技能所属的逻辑工作区 {@link projects.id}；个人技能为空。 */
    projectId: uuid("project_id"),
    /** 本地技能最近一次来源的 Runner 注册记录 {@link runners.id}；平台技能为空。 */
    runnerId: uuid("runner_id"),
    /** 本地技能最近一次来源的 Runner 工作区标识。 */
    workspaceId: text("workspace_id"),
    /** 本地技能最近一次来源的相对工作目录。 */
    relativeCwd: text("relative_cwd"),
  },
  (table) => [
    index("skill_users_owner_project_idx").on(table.ownerUserId, table.projectId),
    index("skill_users_owner_runner_idx").on(table.ownerUserId, table.runnerId),
  ],
);

export type SkillUserRow = typeof skillUsers.$inferSelect;
