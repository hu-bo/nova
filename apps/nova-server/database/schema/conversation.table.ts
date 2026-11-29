import { bigint, jsonb, pgTable, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { userIdColumn } from "./user-id.js";
import type { users } from "./user.table.js";
import { productId, randomProductId } from "./product-id.js";
import { sql } from "drizzle-orm";
import type { Configuration, Goal, Todo } from "@nova/agent-ui-contracts";
import type { z } from "zod";
import type { bindingSchema } from "../../src/modules/projects/index.js";
import type { ConversationLocalSkillCatalogSnapshot } from "../../src/modules/skills/skill-directory.js";
import type { projectBindings } from "./project-binding.table.js";
import type { projects } from "./project.table.js";
import type { runs } from "./run.table.js";
import type { specs } from "./spec.table.js";

export interface ConversationMetadata {
  configuration?: Configuration;
  /** 本轮上下文用于恢复的检查点所属 {@link runs.id}。 */
  latestCheckpointRunId?: string | null;
  lastEventBatchId?: string;
  /** 会话持有的环境快照，`id` 来自 {@link projectBindings.id}。 */
  binding?: z.infer<typeof bindingSchema> | null;
  /** 会话初始化时固定的本地技能版本引用和诊断；旧会话允许缺省以兼容读取。 */
  localSkillCatalog?: ConversationLocalSkillCatalogSnapshot;
  goal?: Goal | null;
  plan?: Todo[];
  toolApprovals?: { environment: string; names: string[] } | null;
  /** 此会话关联的 {@link specs.id}。 */
  specId?: string;
}
export type ConversationMode = "chat" | "project";
export const conversations = pgTable("conversations", {
  id: productId("id", "conversation").default(randomProductId).primaryKey(),
  /** 会话归属用户的 {@link users.id}。 */
  ownerUserId: userIdColumn("owner_user_id").notNull(),
  mode: text("mode").$type<ConversationMode>().notNull(),
  /** 项目会话所属的 {@link projects.id}，普通聊天为 `null`。 */
  projectId: uuid("project_id"),
  creationKey: text("creation_key"),
  creationFingerprint: text("creation_fingerprint"),
  title: text("title"),
  contextEpoch: bigint("context_epoch", { mode: "number" }).default(1).notNull(),
  /** 当前未结束的 {@link runs.id}，无活动运行时为 `null`。 */
  activeRunId: productId("active_run_id", "run"),
  /** 最近启动的 {@link runs.id}，运行结束后仍保留。 */
  latestRunId: productId("latest_run_id", "run"),
  lastEventSequence: bigint("last_event_sequence", { mode: "bigint" })
    .default(sql`0`)
    .notNull(),
  eventFloorSequence: bigint("event_floor_sequence", { mode: "bigint" })
    .default(sql`0`)
    .notNull(),
  lastMessageSequence: bigint("last_message_sequence", { mode: "bigint" })
    .default(sql`0`)
    .notNull(),
  metadata: jsonb("metadata").$type<ConversationMetadata>().default({}).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
}, (table) => [
  uniqueIndex("conversations_creation_key_unique")
    .on(table.ownerUserId, table.creationKey)
    .where(sql`${table.creationKey} is not null`),
]);
