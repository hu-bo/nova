import { jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { userIdColumn } from "./user-id.js";
import type { users } from "./user.table.js";

/**
 * workspace 级工具授权表:「总是允许」(scope=session) 的 grant 按 (用户, workspace) 持久。
 * - `workspace` 与 `run.repository.ts` 的 `workspaceKey` 一致:
 *   runner 为 runner:<runnerId>:<workspaceId>，SSH 为 ssh:<remoteConnectionId>:<canonicalCwd>，
 *   即绑定同一工作目录的所有对话（无论项目会话还是普通对话）在后续 run 共享这份 toolName 授权。
 * - 未绑定 workspace 的普通对话使用固定值 "chat": 该行退化为用户级 grant（只看 owner_user_id + "chat"），
 *   该用户的普通对话跨会话延续，与任一 workspace 的 grant 互不串用。会话级缓存仍另存 `conversation.metadata.toolApprovals`。
 * - scope=once 的一次性审批只留在 run checkpoint 内，不进本表。
 */
export const toolApprovals = pgTable(
  "tool_approvals",
  {
    /** 授权归属用户的 {@link users.id}。 */
    ownerUserId: userIdColumn("owner_user_id").notNull(),
    /** workspace 标识，未绑定 workspace 的普通对话为 "chat"；见模块注释。 */
    workspace: text("workspace").notNull(),
    /** 已放行的 toolName 列表（如 bash、write_file）。 */
    names: jsonb("names").$type<string[]>().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.ownerUserId, table.workspace], name: "tool_approvals_pkey" })],
);
