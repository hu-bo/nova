import { bigint, jsonb, pgTable, text, timestamp, uuid, uniqueIndex } from "drizzle-orm/pg-core";
import { productId } from "./product-id.js";
import type { Block, Message } from "@nova/agent-ui-contracts";
import type { conversations } from "./conversation.table.js";
import type { runs } from "./run.table.js";
import type { skills } from "./skill.table.js";
import type { skillVersions } from "./skill-version.table.js";

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** 消息所属的 {@link conversations.id}。 */
    conversationId: productId("conversation_id", "conversation").notNull(),
    /** 消息关联的 {@link runs.id}，未关联运行时为 `null`。 */
    runId: productId("run_id", "run"),
    sequence: bigint("sequence", { mode: "bigint" }).notNull(),
    role: text("role").$type<Message["role"]>().notNull(),
    state: text("state").$type<Message["state"]>().default("completed").notNull(),
    blocks: jsonb("blocks").$type<Block[]>().default([]).notNull(),
    source: jsonb("source").$type<Message["source"]>(),
    /** 所用技能的展示快照，记录 {@link skills.id} 或内置技能标识，以及 {@link skillVersions.version}。 */
    skill: jsonb("skill").$type<Message["skill"]>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("messages_conversation_sequence_unique").on(table.conversationId, table.sequence),
  ],
);
