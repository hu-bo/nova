import { boolean, index, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { userIdColumn } from "./user-id.js";
import type { users } from "./user.table.js";
import type { ConnectionType, ModelParameters } from "@nova/model-provider";
export type ProviderProtocol = "openai" | "anthropic" | "gemini";

/**
 * Provider credentials are encrypted by the model-config service before persistence.
 * Deleted providers remain as tombstones so model references and audit history survive.
 */
export const modelProviders = pgTable(
  "model_providers",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    protocol: text("protocol").$type<ProviderProtocol>().notNull(),
    /** Legacy UI migration metadata; ignored by the runtime. */
    adapterId: text("adapter_id"),
    connectionType: text("connection_type").$type<ConnectionType>(),
    parameters: jsonb("parameters").$type<ModelParameters>().default({}).notNull(),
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
