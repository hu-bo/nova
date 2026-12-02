import { z } from "zod";

export const modelMetadataQuerySchema = z
  .object({ modelId: z.string().trim().min(1).max(150), providerId: z.string().max(100).optional() })
  .strict();
export const modelMetadataSchema = z.object({
  source: z.literal("models.dev"),
  providerId: z.string(),
  modelId: z.string(),
  name: z.string(),
  fetchedAt: z.string().datetime(),
  updatedAt: z.string().optional(),
  contextWindow: z.number().int().positive().optional(),
  maxOutput: z.number().int().positive().optional(),
  priceIn: z.string().optional(),
  priceOut: z.string().optional(),
  priceCacheRead: z.string().optional(),
  currency: z.literal("USD"),
  priceUnit: z.literal("per-million-tokens"),
  supportsTools: z.boolean().optional(),
  supportsImages: z.boolean().optional(),
  reasoningLevels: z.array(z.string()).optional(),
});
const modelSchema = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  last_updated: z.string().optional(),
  limit: z.object({ context: z.number().positive().optional(), output: z.number().positive().optional() }).optional(),
  cost: z
    .object({
      input: z.number().nonnegative().optional(),
      output: z.number().nonnegative().optional(),
      cache_read: z.number().nonnegative().optional(),
    })
    .optional(),
  tool_call: z.boolean().optional(),
  modalities: z.object({ input: z.array(z.string()).optional() }).optional(),
  reasoning_options: z.array(z.object({ type: z.string(), values: z.array(z.string()).optional() })).optional(),
});
const catalogSchema = z.record(z.string(), z.object({ models: z.record(z.string(), modelSchema) }));
type Catalog = z.infer<typeof catalogSchema>;

/** Optional reference data; a catalog outage must not prevent manual model configuration. */
export class ModelCatalog {
  private cache?: { value: Catalog; fetchedAt: string; expiresAt: number };
  private pending: Promise<NonNullable<ModelCatalog["cache"]>> | undefined;
  constructor(private readonly fetch: typeof globalThis.fetch = globalThis.fetch) {}
  private async load() {
    if (this.cache && this.cache.expiresAt > Date.now()) return this.cache;
    if (this.pending) return this.pending;
    this.pending = (async () => {
      const response = await this.fetch("https://models.dev/api.json", {
        signal: AbortSignal.timeout(8000),
        redirect: "error",
      });
      if (!response.ok || !response.body) throw new Error("Model catalog unavailable");
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > 20 * 1024 * 1024) throw new Error("Model catalog is too large");
          chunks.push(value);
        }
      } finally {
        await reader.cancel().catch(() => {});
        reader.releaseLock();
      }
      const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const parsed = catalogSchema.parse(value);
      this.cache = { value: parsed, fetchedAt: new Date().toISOString(), expiresAt: Date.now() + 10 * 60_000 };
      return this.cache;
    })().finally(() => {
      this.pending = undefined;
    });
    return this.pending;
  }
  async find(modelId: string, providerId?: string) {
    let catalog: NonNullable<ModelCatalog["cache"]>;
    try {
      catalog = await this.load();
    } catch {
      if (!this.cache) return [];
      catalog = this.cache;
    }
    const candidates: z.infer<typeof modelMetadataSchema>[] = [];
    for (const [providerKey, provider] of Object.entries(catalog.value))
      for (const [key, model] of Object.entries(provider.models)) {
        if (key !== modelId && model.id !== modelId) continue;
        candidates.push({
          source: "models.dev",
          providerId: providerKey,
          modelId: key,
          name: model.name ?? key,
          fetchedAt: catalog.fetchedAt,
          currency: "USD",
          priceUnit: "per-million-tokens",
          ...(model.last_updated ? { updatedAt: model.last_updated } : {}),
          ...(model.limit?.context ? { contextWindow: model.limit.context } : {}),
          ...(model.limit?.output ? { maxOutput: model.limit.output } : {}),
          ...(model.cost?.input !== undefined
            ? { priceIn: model.cost.input.toFixed(8).replace(/\.?0+$/u, "") || "0" }
            : {}),
          ...(model.cost?.output !== undefined
            ? { priceOut: model.cost.output.toFixed(8).replace(/\.?0+$/u, "") || "0" }
            : {}),
          ...(model.cost?.cache_read !== undefined
            ? { priceCacheRead: model.cost.cache_read.toFixed(8).replace(/\.?0+$/u, "") || "0" }
            : {}),
          ...(model.tool_call !== undefined ? { supportsTools: model.tool_call } : {}),
          ...(model.modalities?.input ? { supportsImages: model.modalities.input.includes("image") } : {}),
          ...(model.reasoning_options
            ? {
                reasoningLevels: model.reasoning_options.flatMap((option) =>
                  option.type === "effort" ? (option.values ?? []) : [],
                ),
              }
            : {}),
        });
      }
    return candidates
      .sort((a, b) => Number(b.providerId === providerId) - Number(a.providerId === providerId))
      .slice(0, 30);
  }
}
