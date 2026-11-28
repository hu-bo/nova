import { index, integer, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import type { conversations } from "./conversation.table.js";
import type { runs } from "./run.table.js";

export const jobs = pgTable(
  "jobs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    kind: text("kind").notNull(),
    /** 由 `kind` 决定归属，例如 `run.wake` 使用 {@link conversations.id}，`artifact.purge` 使用 {@link runs.id}。 */
    aggregateId: text("aggregate_id"),
    dedupeKey: text("dedupe_key"),
    payload: jsonb("payload").$type<Record<string, unknown>>().default({}).notNull(),
    availableAt: timestamp("available_at", { withTimezone: true }).defaultNow().notNull(),
    attempt: integer("attempt").default(0).notNull(),
    maxAttempts: integer("max_attempts").default(5).notNull(),
    leaseUntil: timestamp("lease_until", { withTimezone: true }),
    status: text("status").default("queued").notNull(),
    safeErrorCode: text("safe_error_code"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("jobs_status_available_idx").on(table.status, table.availableAt),
    uniqueIndex("jobs_kind_aggregate_dedupe_idx").on(table.kind, table.aggregateId, table.dedupeKey),
  ],
);
