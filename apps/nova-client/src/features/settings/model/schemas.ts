import { z } from 'zod';
const parametersSchema = z
  .object({
    options: z.record(z.string(), z.unknown()).default({}),
    body: z.record(z.string(), z.unknown()).default({}),
    headers: z.record(z.string(), z.string()).default({}),
  })
  .strict()
  .refine((value) => z.json().safeParse(value).success, '参数必须是有效 JSON');

/** Validate private model configuration before submitting it to the server. */
export const modelProfileSchema = z
  .object({
    providerName: z.string().trim().min(1, '请输入配置名称').max(40, '最多 40 个字符'),
    provider: z.enum(['openai', 'anthropic', 'gemini']),
    connectionType: z
      .enum(['openai-chat', 'openai-compatible', 'openai-responses', 'anthropic', 'gemini'])
      .optional(),
    parameters: parametersSchema.optional(),
    providerParameters: parametersSchema.optional(),
    variants: z
      .array(
        z.object({
          id: z
            .string()
            .trim()
            .min(1)
            .max(64)
            .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
          label: z.string().optional(),
          parameters: parametersSchema,
        }),
      )
      .max(32)
      .nullable()
      .optional(),
    endpoint: z.url('请输入有效的 API 地址').refine((value) => {
      const url = new URL(value);
      return (
        !url.username &&
        !url.password &&
        (url.protocol === 'https:' ||
          (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
      );
    }, '请使用 HTTPS 或本机 HTTP 地址'),
    model: z.string().trim().min(1, '请输入模型名称'),
    credential: z.string(),
    contextWindow: z.number().int().positive('必须大于 0'),
    maxOutput: z.number().int().positive('必须大于 0'),
    reasoningFormat: z.enum(['none', 'openai', 'anthropic', 'deepseek', 'minimax', 'qwen']),
    thinkingLevels: z.array(z.string().trim().min(1).max(64)),
    parallelToolCalls: z.boolean(),
    supportsImages: z.boolean(),
    supportsTools: z.boolean().default(true),
  })
  .refine((value) => value.maxOutput <= value.contextWindow, {
    path: ['maxOutput'],
    message: '不能大于上下文窗口',
  })
  .refine(
    (value) =>
      value.connectionType !== undefined ||
      value.variants !== undefined ||
      (value.reasoningFormat === 'none'
        ? value.thinkingLevels.length === 0
        : value.thinkingLevels.length > 0),
    {
      path: ['thinkingLevels'],
      message: '推理格式与支持的强度不匹配',
    },
  );

export type ModelProfileForm = z.infer<typeof modelProfileSchema>;
const modelConfigurationSchema = z
  .object({
    parameters: modelProfileSchema.shape.parameters,
    providerParameters: modelProfileSchema.shape.providerParameters,
    variants: modelProfileSchema.shape.variants,
  })
  .strict();
export const modelProfileEditorSchema = modelProfileSchema
  .safeExtend({ configurationText: z.string() })
  .transform(({ configurationText, ...profile }, ctx) => {
    try {
      const config: unknown = JSON.parse(configurationText || '{}');
      const parsed = modelConfigurationSchema.safeParse(config);
      if (!parsed.success) throw new Error('Invalid configuration');
      const variants = parsed.data.variants ?? profile.variants;
      let provider: ModelProfileForm['provider'] = 'openai';
      if (profile.connectionType === 'anthropic') provider = 'anthropic';
      if (profile.connectionType === 'gemini') provider = 'gemini';
      if (variants == null) return { ...profile, ...parsed.data, provider };
      return {
        ...profile,
        ...parsed.data,
        provider,
        variants,
        thinkingLevels: variants.map((variant) => variant.id),
        reasoningFormat: variants.length ? ('openai' as const) : ('none' as const),
      };
    } catch {
      ctx.addIssue({
        code: 'custom',
        path: ['configurationText'],
        message: '请输入有效的模型参数与档位 JSON',
      });
      return z.NEVER;
    }
  });
export type ModelProfileEditorFields = z.input<typeof modelProfileEditorSchema>;

export type ModelReasoningFormat = ModelProfileForm['reasoningFormat'];
export type ModelThinkingLevel = ModelProfileForm['thinkingLevels'][number];

export function emptyModelProfile(): ModelProfileForm {
  return {
    providerName: '',
    provider: 'openai',
    connectionType: 'openai-compatible',
    parameters: { options: {}, body: {}, headers: {} },
    providerParameters: { options: {}, body: {}, headers: {} },
    variants: [],
    endpoint: 'https://api.openai.com/v1',
    model: '',
    credential: '',
    contextWindow: 200_000,
    maxOutput: 16_384,
    reasoningFormat: 'none',
    thinkingLevels: [],
    parallelToolCalls: true,
    supportsImages: true,
    supportsTools: true,
  };
}
