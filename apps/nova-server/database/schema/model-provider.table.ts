import { boolean, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { userIdColumn } from "./user-id.js";
import type { users } from "./user.table.js";
import type { ProviderId, ProviderProtocol } from "@nnova/harness/plugins/model-ai-sdk";

export type { ProviderProtocol };

/**
 * Provider credentials are encrypted by the model-config service before persistence.
 * Deleted providers remain as tombstones so model references and audit history survive.
 */
export const modelProviders = pgTable(
  "model_providers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    protocol: text("protocol").$type<ProviderProtocol>().notNull(),
    /** 模型插件注册的 {@link ProviderId}。为 `null` 时沿用旧提供商的逐模型适配器选择。 */
    adapterId: text("adapter_id").$type<ProviderId>(),
    name: text("name").notNull(),
    baseUrl: text("base_url").notNull(),
    credentialCiphertext: text("credential_ciphertext"),
    credentialMasked: text("credential_masked").notNull(),
    enabled: boolean("enabled").default(false).notNull(),
    /** 私有模型提供商归属用户的 {@link users.id}，平台共享提供商为 `null`。 */
    ownerId: userIdColumn("owner_id"),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index("model_providers_deleted_at_idx").on(table.deletedAt)],
);
