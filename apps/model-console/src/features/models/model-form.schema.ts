import { z } from "zod";

const price = z.string().regex(/^\d+(\.\d{1,8})?$/, "请输入非负金额，最多 8 位小数");
const supportedReasoningLevels = z.array(z.enum(["off", "low", "medium", "high", "max"]));
export const reasoningLevelsSchema = z
  .union([
    z.array(z.string()),
    z.string().transform((value) =>
      value
        .split(/[,，]/)
        .map((level) => level.trim())
        .filter(Boolean),
    ),
  ])
  .refine((levels) => supportedReasoningLevels.safeParse(levels).success, {
    error: "等级须为 off、low、medium、high 或 max",
    abort: true,
  })
  .pipe(supportedReasoningLevels);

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
    thinkingLevels: reasoningLevelsSchema,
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
    if (new Set(values.thinkingLevels).size !== values.thinkingLevels.length)
      issues.push(customIssue(values.thinkingLevels, ["thinkingLevels"], "Reasoning levels 不能重复"));
  });

export type ModelFormValues = z.infer<typeof modelSchema>;
export type ModelFormFields = z.input<typeof modelSchema>;
