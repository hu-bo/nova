import { index, jsonb, pgTable, text as pgTableText, timestamp, uuid } from "drizzle-orm/pg-core";
import { userIdColumn } from "./user-id.js";
import type { users } from "./user.table.js";

/**
 * Runner token 表:
 * - token hash 用于连接校验，AES-GCM 密文供所属用户复制连接凭据；旧记录密文可为空。
 * - status: active / rotated / revoked; 同一 (owner_user_id, token_hash) 唯一索引保证
 *   不重复使用; prev_token_hash 在轮换时写入, 用于回溯审计。
 */
export type RunnerTokenStatus = "active" | "rotated" | "revoked";

export const runnerTokens = pgTable(
  "runner_tokens",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Runner 令牌归属用户的 {@link users.id}。 */
    ownerUserId: userIdColumn("owner_user_id").notNull(),
    tokenHash: pgTableText("token_hash").notNull(),
    tokenCiphertext: pgTableText("token_ciphertext"),
    prevTokenHash: pgTableText("prev_token_hash"),
    label: pgTableText("label"),
    capabilities: jsonb("capabilities").$type<readonly string[]>().default([]).notNull(),
    status: pgTableText("status").$type<RunnerTokenStatus>().default("active").notNull(),
    statusChangedAt: timestamp("status_changed_at", { withTimezone: true }).defaultNow().notNull(),
    rotatedAt: timestamp("rotated_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
    lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("runner_tokens_owner_hash_idx").on(table.ownerUserId, table.tokenHash),
    index("runner_tokens_status_idx").on(table.status, table.statusChangedAt),
  ],
);

/**
 * Runner 设备表:
 * - 注册事务按用户串行化，并按归属用户和设备标识查找已有记录。
 * - lastSeenAt 由 heartbeat 持续更新, 离线判定阈值由 server 运维常量给出。
 */
export const runners = pgTable(
  "runners",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Runner 注册记录归属用户的 {@link users.id}。 */
    ownerUserId: userIdColumn("owner_user_id").notNull(),
    /** Runner 注册时上报的设备标识，用于在同一用户名下识别设备。 */
    runnerId: pgTableText("runner_id").notNull(),
    /** Runner 上报的本次启动标识。 */
    bootId: pgTableText("boot_id"),
    /** Runner 注册时上报的首个工作区标识。 */
    workspaceId: pgTableText("workspace_id"),
    capabilities: jsonb("capabilities").$type<readonly string[]>().default([]).notNull(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("runners_owner_runner_idx").on(table.ownerUserId, table.runnerId)],
);
