import { z } from "zod";
import { parametersTextSchema, variantFormSchema } from "./model-parameters.schema";

const price = z.string().regex(/^\d+(\.\d{1,8})?$/, "请输入非负金额，最多 8 位小数");

/** 自定义校验失败：挂到指定字段，避免每条规则手工拼装 issue 对象。 */
const customIssue = (input: unknown, path: [string], message: string) => ({
  input,
  code: "custom" as const,
  path,
  message,
});
export const modelSchema = z
  .object({
    publicName: z.string().trim().min(1, "请输入公开模型名").max(100),
    providerId: z.string().min(1, "请选择 Provider"),
    upstreamName: z.string().trim().min(1, "请输入上游模型名").max(150),
    contextWindow: z.number().int().positive("必须大于 0"),
    maxOutput: z.number().int().positive("必须大于 0"),
    variants: z.array(variantFormSchema).max(32),
    parameters: parametersTextSchema,
    supportsTools: z.boolean(),
    parallelToolCalls: z.boolean(),
    inputModalities: z.array(z.enum(["text", "image"])),
    enabled: z.boolean(),
    priceIn: price,
    priceOut: price,
    priceCacheRead: price,
  })
  .check(({ value: values, issues }) => {
    if (values.maxOutput > values.contextWindow)
      issues.push(customIssue(values.maxOutput, ["maxOutput"], "不能超过上下文窗口"));
    if (!values.inputModalities.includes("text"))
      issues.push(customIssue(values.inputModalities, ["inputModalities"], "必须支持文本输入"));
    if (new Set(values.variants.map((variant) => variant.id)).size !== values.variants.length)
      issues.push(customIssue(values.variants, ["variants"], "档位 ID 不能重复"));
  });

export type ModelFormValues = z.infer<typeof modelSchema>;
export type ModelFormFields = z.input<typeof modelSchema>;
