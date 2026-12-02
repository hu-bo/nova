import { z } from "zod";
import { conversationIdSchema, runIdSchema } from "@nova/agent-ui-contracts";
import {
  connectionTypeSchema,
  modelParametersSchema,
  modelVariantsSchema,
  variantIdSchema,
} from "@nova/model-provider";
export { connectionTypeSchema, modelParametersSchema, modelVariantsSchema };

export const providerProtocolSchema = z.enum(["openai", "anthropic", "gemini"]);
export const thinkingLevelSchema = variantIdSchema;
export const reasoningFormatSchema = z.string().min(1).max(64);
export const inputModalitySchema = z.enum(["text", "image"]);
const priceSchema = z
  .string()
  .regex(/^\d{1,12}(\.\d{1,8})?$/, "Price must be non-negative and fit 12 integer digits plus 8 decimals");

const baseUrlSchema = z
  .string()
  .trim()
  .min(1)
  .max(2048)
  .url()
  .refine((value) => {
    const url = URL.parse(value);
    return url !== null && url.protocol === "https:" && !url.username && !url.password;
  }, "Provider URL must use HTTPS and cannot contain URL credentials");

export const createProviderBodySchema = z
  .object({
    connectionType: connectionTypeSchema,
    parameters: modelParametersSchema.optional(),
    name: z.string().trim().min(1).max(80),
    baseUrl: baseUrlSchema,
    credential: z.string().trim().min(1).max(4096),
    enabled: z.boolean().default(false),
    isPublic: z.boolean().default(false),
  })
  .strict();
export const updateProviderBodySchema = createProviderBodySchema
  .partial()
  .extend({ credential: z.string().max(4096).optional() })
  .strict()
  .refine((body) => Object.keys(body).length > 0, "At least one field must be supplied");

const modelPropertiesSchema = z
  .object({
    publicName: z.string().trim().min(1).max(100),
    providerId: z.string().uuid(),
    upstreamName: z.string().trim().min(1).max(150),
    contextWindow: z.number().int().positive().max(10_000_000),
    maxOutput: z.number().int().positive().max(10_000_000),
    variants: modelVariantsSchema.optional(),
    parameters: modelParametersSchema.optional(),
    supportsTools: z.boolean().default(true),
    parallelToolCalls: z.boolean().default(true),
    inputModalities: z.array(inputModalitySchema).min(1).max(2).default(["text"]),
    enabled: z.boolean().default(false),
    priceIn: priceSchema.default("0"),
    priceOut: priceSchema.default("0"),
    priceCacheRead: priceSchema.default("0"),
  })
  .strict();

export const modelConfigurationSchema = modelPropertiesSchema.superRefine((model, context) => {
  if (model.maxOutput > model.contextWindow) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["maxOutput"], message: "Cannot exceed contextWindow" });
  }
  if (!model.inputModalities.includes("text")) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ["inputModalities"], message: "Text input is required" });
  }
});

export const createModelBodySchema = modelConfigurationSchema;
export const updateModelBodySchema = modelPropertiesSchema
  .partial()
  .strict()
  .refine((body) => Object.keys(body).length > 0, "At least one field must be supplied");

export const providerIdParamsSchema = z.object({ providerId: z.string().uuid() }).strict();
export const modelIdParamsSchema = z.object({ modelId: z.string().uuid() }).strict();

/** 明文凭据仅在 reveal 响应里短暂出现；列表与写入 DTO 从不携带该字段。 */
export const providerCredentialSchema = z.object({
  credential: z.string(),
});

/** 上游 OpenAI 兼容 `GET /models` 的原始条目（仅取本控制台需要的字段）。 */
export const upstreamModelsResponseSchema = z.object({
  data: z
    .array(
      z.object({
        id: z.string().min(1),
        owned_by: z.string().nullish(),
      }),
    )
    .max(5000),
});

export const upstreamModelSchema = z.object({
  name: z.string(),
  ownedBy: z.string().nullable(),
});

export const providerSchema = z.object({
  id: z.string().uuid(),
  adapterId: z.string().nullable(),
  connectionType: connectionTypeSchema.nullable(),
  parameters: modelParametersSchema,
  protocol: providerProtocolSchema,
  name: z.string(),
  baseUrl: z.string().url(),
  credentialMasked: z.string(),
  enabled: z.boolean(),
  isPublic: z.boolean(),
  ownerId: z.string().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const modelSchema = z.object({
  id: z.string().uuid(),
  publicName: z.string(),
  providerId: z.string().uuid(),
  providerName: z.string(),
  upstreamName: z.string(),
  contextWindow: z.number().int(),
  maxOutput: z.number().int(),
  thinkingLevels: z.array(thinkingLevelSchema),
  parallelToolCalls: z.boolean(),
  reasoningFormat: reasoningFormatSchema,
  parameters: modelParametersSchema,
  variants: modelVariantsSchema.nullable(),
  supportsTools: z.boolean(),
  inputModalities: z.array(inputModalitySchema),
  enabled: z.boolean(),
  priceIn: z.string(),
  priceOut: z.string(),
  priceCacheRead: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export const usageStatusSchema = z.enum(["succeeded", "failed", "cancelled", "timed_out"]);
export const getUsageQuerySchema = z
  .object({
    from: z.iso.datetime().optional(),
    to: z.iso.datetime().optional(),
    modelId: z.string().uuid().optional(),
    status: usageStatusSchema.optional(),
  })
  .strict()
  .refine((query) => !query.from || !query.to || query.from <= query.to, {
    path: ["to"],
    message: "The end time must not be before the start time",
  });

const usageTotalsSchema = z.object({
  requests: z.number().int().nonnegative(),
  input: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
  cacheRead: z.number().int().nonnegative(),
  reasoning: z.number().int().nonnegative(),
  cost: z.string(),
});
const usageItemSchema = z.object({
  id: runIdSchema,
  conversationId: conversationIdSchema,
  conversationTitle: z.string(),
  runId: runIdSchema,
  modelId: z.string().uuid(),
  modelName: z.string(),
  modelConfigVersion: z.number().int().positive(),
  status: usageStatusSchema,
  input: z.number().int().nonnegative(),
  output: z.number().int().nonnegative(),
  cacheRead: z.number().int().nonnegative(),
  reasoning: z.number().int().nonnegative(),
  cost: z.string(),
  estimated: z.boolean(),
  createdAt: z.string().datetime(),
});
export const usageReportSchema = z.object({
  generatedAt: z.string().datetime(),
  from: z.string().datetime(),
  to: z.string().datetime(),
  totals: usageTotalsSchema,
  items: usageItemSchema.array(),
});

export type CreateProviderInput = z.infer<typeof createProviderBodySchema>;
export type UpdateProviderInput = z.infer<typeof updateProviderBodySchema>;
export type CreateModelInput = z.infer<typeof createModelBodySchema>;
export type UpdateModelInput = z.infer<typeof updateModelBodySchema>;
export type GetUsageQuery = z.infer<typeof getUsageQuerySchema>;
