import { index, pgTable, timestamp, uuid, text, integer } from "drizzle-orm/pg-core";
import { productId } from "./product-id.js";
import type { conversations } from "./conversation.table.js";
import type { projects } from "./project.table.js";
import type { specRevisions } from "./spec-revision.table.js";

export const specs = pgTable(
  "specs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    /** Spec 所属的 {@link projects.id}。 */
    projectId: uuid("project_id").notNull(),
    /** 用于讨论和执行此 Spec 的 {@link conversations.id}，每个会话只对应一份 Spec。 */
    conversationId: productId("conversation_id", "conversation").notNull().unique(),
    title: text("title").notNull(),
    /** 当前 {@link specRevisions.revision}，与此 Spec 的 `id` 一起定位修订。 */
    currentRevision: integer("current_revision").notNull().default(1),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("specs_project_updated_idx").on(table.projectId, table.updatedAt, table.id)],
);
