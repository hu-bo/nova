import {
  boolean,
  check,
  index,
  integer,
  jsonb,
  numeric,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { ModelParameters, ModelVariant } from "@nova/model-provider";
import { sql } from "drizzle-orm";
import type { modelProviders } from "./model-provider.table.js";

export type ThinkingLevel = string;
export type ReasoningFormat = string;
export type InputModality = "text" | "image";

/** Model catalog entries are soft-deleted so public names remain reserved. */
export const modelConfigs = pgTable(
  "model_configs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    version: integer("version").default(1).notNull(),
    publicName: text("public_name").notNull(),
    /** 负责调用上游模型的 {@link modelProviders.id}。 */
    providerId: uuid("provider_id").notNull(),
    upstreamName: text("upstream_name").notNull(),
    contextWindow: integer("context_window").notNull(),
    maxOutput: integer("max_output").notNull(),
    thinkingLevels: jsonb("thinking_levels").$type<ThinkingLevel[]>().default([]).notNull(),
    parallelToolCalls: boolean("parallel_tool_calls").default(true).notNull(),
    reasoningFormat: text("reasoning_format").$type<ReasoningFormat>().default("none").notNull(),
    parameters: jsonb("parameters").$type<ModelParameters>().default({}).notNull(),
    /** Null denotes a legacy model awaiting conversion; [] explicitly has no variants. */
    variants: jsonb("variants").$type<ModelVariant[]>(),
    supportsTools: boolean("supports_tools").default(true).notNull(),
    supportsImages: boolean("supports_images").default(false).notNull(),
    enabled: boolean("enabled").default(false).notNull(),
    priceIn: numeric("price_in", { precision: 20, scale: 8 }).default("0").notNull(),
    priceOut: numeric("price_out", { precision: 20, scale: 8 }).default("0").notNull(),
    priceCacheRead: numeric("price_cache_read", { precision: 20, scale: 8 }).default("0").notNull(),
    deletedAt: timestamp("deleted_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex("model_configs_public_name_unique").on(table.publicName),
    index("model_configs_provider_id_idx").on(table.providerId),
    index("model_configs_deleted_at_idx").on(table.deletedAt),
    // 与接口值域（model-config.schema / user-model-profiles 的 positive + max 10_000_000）对齐。
    check("model_configs_context_window_range", sql`${table.contextWindow} between 1 and 10000000`),
    check("model_configs_max_output_range", sql`${table.maxOutput} between 1 and 10000000`),
  ],
);
