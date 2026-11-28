import { index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { userIdColumn } from "./user-id.js";
import type { users } from "./user.table.js";

/**
 * 项目表:
 * - deleted_at: 软删除标记, 删除流程先置 tombstone 再由附属 job 清理附件引用;
 *   物理删除走单独的 GC job。
 */
export const projects = pgTable(
  "projects",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** 项目归属用户的 {@link users.id}，业务查询按该字段限定访问范围。 */
    ownerUserId: userIdColumn("owner_user_id").notNull(),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
  },
  (table) => [
    // 历史列表按 owner 过滤; 创建时间 + id 复合排序保证稳定分页
    index("projects_owner_created_idx").on(table.ownerUserId, table.createdAt, table.id),
    // 软删除时间戳, GC job 周期扫描
    index("projects_deleted_at_idx").on(table.deletedAt),
  ],
);
