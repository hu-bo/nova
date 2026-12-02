import { z } from "zod";

export const parametersSchema = z
  .object({
    options: z.record(z.string(), z.json()).default({}),
    body: z.record(z.string(), z.json()).default({}),
    headers: z.record(z.string(), z.string()).default({}),
  })
  .strict();
export const parametersTextSchema = z.string().transform((text, ctx) => {
  let value: unknown;
  try {
    value = JSON.parse(text || "{}");
  } catch {
    ctx.addIssue({ code: "custom", message: "请输入有效的 JSON 对象" });
    return z.NEVER;
  }
  const parsed = parametersSchema.safeParse(value);
  if (!parsed.success) {
    ctx.addIssue({ code: "custom", message: "参数使用 options、body、headers 三个分组" });
    return z.NEVER;
  }
  return parsed.data;
});
export const variantFormSchema = z
  .object({
    id: z
      .string()
      .trim()
      .min(1, "请输入档位 ID")
      .max(64)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
    label: z.string().max(120).optional(),
    parameters: parametersTextSchema,
  })
  .transform(({ label, ...variant }) => ({ ...variant, ...(label ? { label } : {}) }));
