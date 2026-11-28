import { bigint, index, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { productId } from "./product-id.js";
import type { ProductEvent } from "@nova/agent-ui-contracts";
import type { conversations } from "./conversation.table.js";
import type { runs } from "./run.table.js";

export const uiEvents = pgTable(
  "ui_events",
  {
    /** 事件流所属的 {@link conversations.id}，与 `sequence` 组成主键。 */
    conversationId: productId("conversation_id", "conversation").notNull(),
    sequence: bigint("sequence", { mode: "bigint" }).notNull(),
    /** 事件关联的 {@link runs.id}，会话级事件可为 `null`。 */
    runId: productId("run_id", "run"),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).defaultNow().notNull(),
    type: text("type").$type<ProductEvent["type"]>().notNull(),
    payload: jsonb("payload").$type<ProductEvent["payload"]>().notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.conversationId, table.sequence], name: "ui_events_pkey" }),
    index("ui_events_occurred_at_idx").on(table.occurredAt),
  ],
);
