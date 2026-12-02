/** Frontend presets only: no server or runtime module imports this entry point. */
import type { ConnectionType, ModelParameters, ModelVariant } from "./model-provider.js";
export interface ProviderModelPricing {
  currency: "CNY" | "USD";
  unit: "per-million-tokens";
  priceIn: string;
  priceOut: string;
  priceCacheRead: string;
  sourceUrl: string;
  verifiedAt: string;
  note?: string;
}
export interface ProviderModelTemplate {
  id: string;
  contextWindow: number;
  maxOutput: number;
  pricing?: ProviderModelPricing;
}
export interface ProviderTemplate {
  id: string;
  label: string;
  connectionType: ConnectionType;
  baseUrl: string;
  parameters: ModelParameters;
  suggestedVariants: ModelVariant[];
  models: ProviderModelTemplate[];
  credentialHint?: string;
}
const efforts = (ids: string[]): ModelVariant[] =>
  ids.map((id) => ({ id, parameters: { options: { reasoningEffort: id } } }));
const openaiModels: ProviderModelTemplate[] = [{ id: "gpt-5.4", contextWindow: 1_050_000, maxOutput: 128_000 }];
const qianwenPricingReference: Omit<ProviderModelPricing, "priceIn" | "priceOut" | "priceCacheRead"> = {
  currency: "CNY",
  unit: "per-million-tokens",
  sourceUrl: "https://platform.qianwenai.com/pricing/api",
  verifiedAt: "2026-12-02",
  note: "API 按量付费原价，仅供参考；Token Plan 套餐费用以套餐账单为准。",
};
export const providerTemplates: ProviderTemplate[] = [
  {
    id: "custom",
    label: "自定义 OpenAI Compatible Chat",
    connectionType: "openai-compatible",
    baseUrl: "https://api.openai.com/v1",
    parameters: {},
    suggestedVariants: [],
    models: [],
  },
  {
    id: "openai",
    label: "OpenAI Chat",
    connectionType: "openai-chat",
    baseUrl: "https://api.openai.com/v1",
    parameters: {},
    suggestedVariants: efforts(["low", "medium", "high", "xhigh"]),
    models: openaiModels,
  },
  {
    id: "openai-responses",
    label: "OpenAI Responses",
    connectionType: "openai-responses",
    baseUrl: "https://api.openai.com/v1",
    parameters: {},
    suggestedVariants: efforts(["low", "medium", "high", "xhigh"]),
    models: openaiModels,
  },
  {
    id: "qianwen-token-plan",
    label: "千问 Token Plan",
    connectionType: "openai-compatible",
    baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
    parameters: {},
    credentialHint: "使用阿里云 Token Plan 专属 API Key（sk-sp-），不要使用按量付费 Key。",
    models: [
      {
        id: "qwen3.8-flash",
        contextWindow: 1_000_000,
        maxOutput: 131_072,
        pricing: { ...qianwenPricingReference, priceIn: "0.8", priceOut: "2.7", priceCacheRead: "0.1" },
      },
      {
        id: "qwen3.8-max",
        contextWindow: 1_000_000,
        maxOutput: 131_072,
        pricing: { ...qianwenPricingReference, priceIn: "12", priceOut: "36", priceCacheRead: "1.5" },
      },
    ],
    suggestedVariants: [
      { id: "off", parameters: { body: { enable_thinking: false } } },
      ...["low", "medium", "xhigh"].map((id) => ({
        id,
        parameters: { body: { enable_thinking: true, reasoning_effort: id } },
      })),
    ],
  },
  {
    id: "minimax-coding-plan",
    label: "MiniMax Coding Plan / Token Plan",
    connectionType: "anthropic",
    baseUrl: "https://api.minimax.cn/anthropic",
    parameters: {},
    credentialHint: "使用 MiniMax 自家订阅专属 Key；此模板不使用普通按量付费 API Key。",
    models: [{ id: "MiniMax-M3.1-Flash", contextWindow: 1_000_000, maxOutput: 524_288 }],
    suggestedVariants: ["low", "medium", "high", "xhigh", "max"].map((id) => ({
      id,
      parameters: { body: { output_config: { effort: id } } },
    })),
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    connectionType: "openai-compatible",
    baseUrl: "https://api.deepseek.com/v1",
    parameters: {},
    models: [
      { id: "deepseek-flash", contextWindow: 1_000_000, maxOutput: 393_216 },
      { id: "deepseek-v4-pro", contextWindow: 1_000_000, maxOutput: 393_216 },
    ],
    suggestedVariants: [
      { id: "off", parameters: { body: { thinking: { type: "disabled" } } } },
      ...["low", "high", "max"].map((id) => ({
        id,
        parameters: { body: { thinking: { type: "enabled" }, reasoning_effort: id } },
      })),
    ],
  },
  {
    id: "anthropic",
    label: "Anthropic Messages",
    connectionType: "anthropic",
    baseUrl: "https://api.anthropic.com/v1",
    parameters: {},
    models: [
      { id: "claude-opus-5-5", contextWindow: 1_000_000, maxOutput: 128_000 },
      { id: "claude-opus-4-6", contextWindow: 1_000_000, maxOutput: 128_000 },
    ],
    suggestedVariants: ["low", "medium", "high", "max"].map((id) => ({
      id,
      parameters: { options: { thinking: { type: "adaptive" }, effort: id } },
    })),
  },
  {
    id: "gemini",
    label: "Gemini",
    connectionType: "gemini",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta",
    parameters: {},
    models: [{ id: "gemini-3.8-flash", contextWindow: 1_048_576, maxOutput: 65_536 }],
    suggestedVariants: ["low", "high"].map((id) => ({
      id,
      parameters: { options: { thinkingConfig: { thinkingLevel: id } } },
    })),
  },
];

export const providerModelTemplates = providerTemplates.flatMap((providerTemplate) =>
  providerTemplate.models.map((model) => ({
    key: `${providerTemplate.id}/${model.id}`,
    providerTemplate,
    model,
  })),
);

export interface LegacyModelConfiguration {
  adapterId?: string | null | undefined;
  protocol?: string | undefined;
  reasoningFormat: string;
  thinkingLevels: readonly string[];
  maxOutput: number;
}
/** Only the editor interprets old vendor IDs; it submits concrete protocol parameters. */
export function legacyConnectionType(
  input: Pick<LegacyModelConfiguration, "adapterId" | "protocol" | "reasoningFormat">,
): ConnectionType {
  if (input.protocol === "anthropic") return "anthropic";
  if (input.protocol === "gemini") return "gemini";
  if (input.adapterId === "openai" || (!input.adapterId && input.reasoningFormat === "openai")) return "openai-chat";
  return "openai-compatible";
}
export function legacyModelConfiguration(input: LegacyModelConfiguration): {
  parameters: ModelParameters;
  variants: ModelVariant[];
} {
  const kind = input.adapterId ?? input.reasoningFormat;
  const parameters: ModelParameters =
    kind === "minimax" && input.protocol !== "anthropic" ? { body: { reasoning_split: true } } : {};
  if (input.reasoningFormat === "none") return { parameters, variants: [] };
  const variants = input.thinkingLevels
    .filter((id) => !(kind.startsWith("minimax") && id === "off"))
    .map((id): ModelVariant => {
      const off = id === "off";
      if (kind === "qianwen" || kind === "qwen")
        return {
          id,
          parameters: { body: off ? { enable_thinking: false } : { enable_thinking: true, reasoning_effort: id } },
        };
      if (kind === "deepseek")
        return {
          id,
          parameters: {
            body: off
              ? { thinking: { type: "disabled" } }
              : { thinking: { type: "enabled" }, reasoning_effort: id === "medium" ? "high" : id },
          },
        };
      if (input.protocol === "anthropic" || kind === "anthropic" || kind.endsWith("-anthropic")) {
        if (kind.startsWith("minimax")) return { id, parameters: { body: { output_config: { effort: id } } } };
        const budgets: Record<string, number> = { low: 1024, medium: 4096, high: 8192, max: 16384 };
        return {
          id,
          parameters: {
            options: {
              thinking: off
                ? { type: "disabled" }
                : { type: "enabled", budgetTokens: Math.min(input.maxOutput - 1, budgets[id] ?? input.maxOutput - 1) },
            },
          },
        };
      }
      return { id, parameters: { options: { reasoningEffort: off ? "none" : id } } };
    });
  return { parameters, variants };
}
