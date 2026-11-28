import { foreignKey, index, pgTable, timestamp, uniqueIndex, uuid, text, integer } from "drizzle-orm/pg-core";
import { productId } from "./product-id.js";
import { sql } from "drizzle-orm";
import { specRevisions } from "./spec-revision.table.js";
import type { pendingInputs } from "./pending-input.table.js";

export const specTaskAttempts = pgTable(
  "spec_task_attempts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** 与 {@link specRevisions.specId} 对应，并和 `revision` 一起定位目标修订。 */
    specId: uuid("spec_id").notNull(),
    /** 此尝试采用的 {@link specRevisions.revision}。 */
    revision: integer("revision").notNull(),
    /** {@link specRevisions.taskPlan} 中的任务键，在指定修订内解析。 */
    taskKey: text("task_key").notNull(),
    /** 触发此任务尝试的 {@link pendingInputs.id}。 */
    pendingInputId: productId("pending_input_id", "pendingInput").notNull().unique(),
    requestKey: text("request_key").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    releasedAt: timestamp("released_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("spec_task_attempts_request_unique").on(table.specId, table.requestKey),
    uniqueIndex("spec_task_attempts_active_unique").on(table.specId).where(sql`${table.releasedAt} is null`),
    index("spec_task_attempts_history_idx").on(table.specId, table.revision, table.taskKey, table.createdAt, table.id),
    foreignKey({
      columns: [table.specId, table.revision],
      foreignColumns: [specRevisions.specId, specRevisions.revision],
      name: "spec_task_attempts_revision_fk",
    }).onDelete("cascade"),
  ],
);
