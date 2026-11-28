import { bigint, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { productId, randomProductId } from "./product-id.js";
import type { SubmitInput } from "@nova/agent-ui-contracts";
import type { AcceptedExecution } from "../../src/modules/runs/agent-profile.js";
import type { conversations } from "./conversation.table.js";
import type { messages } from "./message.table.js";
import type { runs } from "./run.table.js";
import type { specs } from "./spec.table.js";
import type { specRevisions } from "./spec-revision.table.js";
import type { specTaskAttempts } from "./spec-task-attempt.table.js";

export type PendingInputStatus = "queued" | "consumed" | "removed" | "rejected";
/** 队列中的 Spec 请求以 {@link specs.id} 和 {@link specRevisions.revision} 固定修订，任务请求还带 {@link specTaskAttempts.id}。 */
export type SpecInputMetadata =
  | { kind: "generation"; specId: string; revision: number; stage: "requirements" | "design" | "tasks" }
  | { kind: "task"; specId: string; revision: number; taskKey: string; attemptId: string };
export const pendingInputs = pgTable(
  "pending_inputs",
  {
    id: productId("id", "pendingInput").default(randomProductId).primaryKey(),
    /** 接收此输入的 {@link conversations.id}。 */
    conversationId: productId("conversation_id", "conversation").notNull(),
    sequence: bigint("sequence", { mode: "bigint" }).notNull(),
    mode: text("mode").$type<SubmitInput["mode"]>().notNull(),
    status: text("status").$type<PendingInputStatus>().default("queued").notNull(),
    payload: jsonb("payload")
      .$type<Omit<SubmitInput, "mode"> & { execution?: AcceptedExecution; spec?: SpecInputMetadata }>()
      .notNull(),
    idempotencyKey: text("idempotency_key"),
    fingerprint: text("fingerprint").notNull(),
    /** 接收或已预留此输入的 {@link runs.id}。 */
    runId: productId("run_id", "run"),
    /** 为输入预留的 {@link messages.id}，可在消息落库前分配。 */
    messageId: uuid("message_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    index("pending_inputs_conversation_status_sequence_idx").on(table.conversationId, table.status, table.sequence),
  ],
);
