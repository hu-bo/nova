import { bigint, index, jsonb, pgTable, text as pgTableText, timestamp } from "drizzle-orm/pg-core";
import { productId, randomProductId } from "./product-id.js";
import type { Snapshot } from "@nova/agent-ui-contracts";
import type { Checkpoint } from "../../src/modules/runs/runtime-adapter.js";
import type { StreamState } from "../../src/modules/runs/stream-state.js";
import type { conversations } from "./conversation.table.js";

/**
 * 运行表:
 * - state 记录运行生命周期，checkpoint 和 session_commits 保存恢复所需的执行事实。
 * - 单会话非终态 run 互斥由 runs 部分唯一索引保证 (state IN 非终态集合);
 *   此处不声明唯一索引, 留给后续 migration 阶段补齐。
 * - worker_id/lease_until 表达当前 worker claim; fence 表达单调 token, 防 lease
 *   失效后旧 worker 写回。
 */
export type RunState =
  | "queued"
  | "running"
  | "waiting"
  | "paused"
  | "cancelling"
  | "succeeded"
  | "budget_exhausted"
  | "failed"
  | "timed_out"
  | "cancelled";

export const runs = pgTable(
  "runs",
  {
    id: productId("id", "run").default(randomProductId).primaryKey(),
    /** 发起此运行的 {@link conversations.id}。 */
    conversationId: productId("conversation_id", "conversation").notNull(),
    state: pgTableText("state").$type<RunState>().notNull(),
    deadlineAt: timestamp("deadline_at", { withTimezone: true }),
    failureReason: pgTableText("failure_reason"),
    checkpoint: jsonb("checkpoint").$type<Checkpoint>(),
    checkpointMetadata: jsonb("checkpoint_metadata").$type<Omit<Checkpoint, "nativeState" | "executions">>(),
    checkpointRevision: bigint("checkpoint_revision", { mode: "number" }).default(1).notNull(),
    effectState: pgTableText("effect_state").$type<"known" | "pending" | "unknown">().default("known").notNull(),
    projection: jsonb("projection").$type<Snapshot>(),
    streamState: jsonb("stream_state").$type<StreamState>(),
    fence: bigint("fence", { mode: "number" }).default(1).notNull(),
    workerId: pgTableText("worker_id"),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    revision: bigint("revision", { mode: "number" }).default(1).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("runs_conversation_state_idx").on(table.conversationId, table.state),
    index("runs_worker_lease_idx").on(table.workerId, table.leaseUntil),
  ],
);
