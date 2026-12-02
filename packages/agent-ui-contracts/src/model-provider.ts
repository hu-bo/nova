import { z } from "zod";
import type { JsonValue } from "./messages.js";

export const connectionTypes = ["openai-chat", "openai-compatible", "openai-responses", "anthropic", "gemini"] as const;
export const connectionTypeSchema = z.enum(connectionTypes);
export type ConnectionType = z.infer<typeof connectionTypeSchema>;
export const variantIdSchema = z
  .string()
  .trim()
  .min(1)
  .max(64)
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/);

const reservedBodyFields = new Set([
  "model",
  "messages",
  "input",
  "contents",
  "systemInstruction",
  "system",
  "instructions",
  "tools",
  "tool_choice",
  "toolChoice",
  "toolConfig",
  "functions",
  "function_call",
  "stream",
  "stream_options",
  "max_tokens",
  "max_completion_tokens",
  "max_output_tokens",
  "maxOutputTokens",
  "generationConfig",
]);
const reservedOptions = new Set(["apiKey", "baseURL", "fetch", "headers"]);
const reservedHeaders = new Set(["authorization", "cookie", "host", "content-length", "x-api-key", "x-goog-api-key"]);
// Validate recursively at the boundary. OpenAPI treats JSON values as arbitrary values,
// avoiding recursive $defs that the OpenAPI 3.0 client generators cannot resolve.
const jsonValueValidator = z.json();
const parameterValueSchema = z.custom<JsonValue>(
  (value) => jsonValueValidator.safeParse(value).success,
  "Invalid JSON value",
);
const jsonObjectSchema = z.record(z.string(), parameterValueSchema).superRefine((value, ctx) => {
  if (JSON.stringify(value).length > 32_768) ctx.addIssue({ code: "custom", message: "Parameters exceed 32 KiB" });
  const visit = (item: JsonValue): boolean => {
    if (!item || typeof item !== "object") return false;
    if (Array.isArray(item)) return item.some(visit);
    return Object.entries(item).some(
      ([key, child]) => ["__proto__", "constructor", "prototype"].includes(key) || visit(child),
    );
  };
  if (visit(value)) ctx.addIssue({ code: "custom", message: "Unsafe parameter key" });
});

export const modelParametersSchema = z
  .object({
    options: jsonObjectSchema.optional(),
    body: jsonObjectSchema.optional(),
    headers: z
      .record(
        z
          .string()
          .min(1)
          .max(128)
          .regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u),
        z.string().max(2048),
      )
      .optional(),
  })
  .strict()
  .superRefine((value, ctx) => {
    for (const key of Object.keys(value.body ?? {}))
      if (reservedBodyFields.has(key))
        ctx.addIssue({ code: "custom", path: ["body", key], message: "Field is managed by the runtime" });
    for (const key of Object.keys(value.options ?? {}))
      if (reservedOptions.has(key))
        ctx.addIssue({ code: "custom", path: ["options", key], message: "Use the connection fields instead" });
    for (const [key, header] of Object.entries(value.headers ?? {}))
      if (reservedHeaders.has(key.toLowerCase()) || /[\r\n]/u.test(key + header))
        ctx.addIssue({ code: "custom", path: ["headers", key], message: "Invalid or reserved header" });
  });
export type ModelParameters = z.infer<typeof modelParametersSchema>;
export const modelVariantSchema = z
  .object({
    id: variantIdSchema,
    label: z.string().trim().min(1).max(120).optional(),
    parameters: modelParametersSchema.default({}),
  })
  .strict();
export const modelVariantsSchema = z
  .array(modelVariantSchema)
  .max(32)
  .superRefine((variants, ctx) => {
    if (new Set(variants.map((variant) => variant.id)).size !== variants.length)
      ctx.addIssue({ code: "custom", message: "Variant IDs must be unique" });
  });
export type ModelVariant = z.infer<typeof modelVariantSchema>;

function mergeObject(previous: Record<string, JsonValue>, next: Record<string, JsonValue>): Record<string, JsonValue> {
  const result = { ...previous };
  for (const [key, value] of Object.entries(next)) {
    const existing = result[key];
    if (
      existing &&
      typeof existing === "object" &&
      !Array.isArray(existing) &&
      value &&
      typeof value === "object" &&
      !Array.isArray(value)
    )
      result[key] = mergeObject(existing, value);
    else result[key] = value;
  }
  return result;
}

/** Connection defaults, model parameters, then the selected variant; arrays replace rather than concatenate. */
export function mergeModelParameters(...layers: readonly (ModelParameters | undefined)[]): ModelParameters {
  let options: Record<string, JsonValue> = {};
  let body: Record<string, JsonValue> = {};
  const headers = new Headers();
  for (const layer of layers) {
    options = mergeObject(options, layer?.options ?? {});
    body = mergeObject(body, layer?.body ?? {});
    for (const [key, value] of Object.entries(layer?.headers ?? {})) headers.set(key, value);
  }
  const mergedHeaders: Record<string, string> = {};
  headers.forEach((value, key) => {
    mergedHeaders[key] = value;
  });
  return { options, body, headers: mergedHeaders };
}

export function incompatibleParameters(connection: ConnectionType, parameters: ModelParameters): string | undefined {
  const options = parameters.options ?? {};
  const foreign = {
    "openai-chat": ["thinking", "effort", "thinkingConfig"],
    "openai-compatible": ["thinking", "effort", "thinkingConfig"],
    "openai-responses": ["thinking", "effort", "thinkingConfig"],
    anthropic: ["reasoningEffort", "reasoningSummary", "thinkingConfig", "systemMessageMode"],
    gemini: ["reasoningEffort", "reasoningSummary", "thinking", "effort", "systemMessageMode"],
  } satisfies Record<ConnectionType, readonly string[]>;
  const foreignBody = {
    "openai-chat": ["output_config", "thinkingConfig"],
    "openai-compatible": ["output_config", "thinkingConfig"],
    "openai-responses": ["output_config", "thinkingConfig"],
    anthropic: ["reasoning_effort", "enable_thinking", "reasoning_split", "thinkingConfig"],
    gemini: ["reasoning_effort", "enable_thinking", "reasoning_split", "thinking", "output_config"],
  } satisfies Record<ConnectionType, readonly string[]>;
  return (
    foreign[connection].find((key) => Object.hasOwn(options, key)) ??
    foreignBody[connection].find((key) => Object.hasOwn(parameters.body ?? {}, key))
  );
}
