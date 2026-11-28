import { integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { projects } from "./project.table.js";
import type { remoteConnections } from "./remote-connection.table.js";
import type { runners } from "./runner-token.table.js";

/**
 * 项目环境绑定表:
 * - 一份 binding = 一个完整可执行环境快照(runner + workspace + 规范化 cwd + 指令配置)。
 * - 不允许跨字段拆开更新; 每次绑定变更都生成新 revision, 由 (project_id, revision) 唯一约束保证。
 * - invalidated_at IS NULL 的部分唯一索引保证每项目仅一个当前 binding。
 * - 旧会话仍持有原 binding revision, 不随当前 binding 变更自动跟进; 绑定的设备离线时
 *   可从会话入口直接切换 Runner (PUT /api/conversations/:id/binding, 在线设备不允许切走,
 *   见 docs/design/nova-client.md)。
 */
export type InstructionConfig =
  | { readonly source: "agents" | "claude" | "none" }
  | { readonly source: "custom"; readonly customPrompt: string };

export const projectBindings = pgTable(
  "project_bindings",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** 此环境修订所属的 {@link projects.id}。 */
    projectId: uuid("project_id").notNull(),
    revision: integer("revision").notNull(),
    /** Runner 环境使用的注册记录 {@link runners.id}，SSH 环境为 `null`。 */
    runnerId: uuid("runner_id"),
    /** SSH 环境使用的 {@link remoteConnections.id}，Runner 环境为 `null`。 */
    remoteConnectionId: uuid("remote_connection_id"),
    /** Runner 环境使用设备上报的工作区标识，SSH 环境使用连接派生的工作区标识。 */
    workspaceId: text("workspace_id").notNull(),
    canonicalCwd: text("canonical_cwd").notNull(),
    instructions: jsonb("instructions").$type<InstructionConfig>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    invalidatedAt: timestamp("invalidated_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("project_bindings_project_revision_idx").on(table.projectId, table.revision),
    uniqueIndex("project_bindings_project_current_idx").on(table.projectId).where(sql`${table.invalidatedAt} is null`),
  ],
);
