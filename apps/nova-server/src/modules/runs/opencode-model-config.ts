import type { ConnectionType } from "@nova/model-provider";
import type { CredentialCatalogEntry } from "../model-config/index.js";

/**
 * Nova 连接类型到 OpenCode provider 包的映射；自定义端点一律走 compatible 包。
 * 单一来源：下发配置与入队校验共用同一张表。
 */
const providerPackages = {
  "openai-chat": "@opencode/ai/providers/openai-compatible",
  "openai-compatible": "@opencode/ai/providers/openai-compatible",
  "openai-responses": "@opencode/ai/providers/openai-compatible/responses",
  anthropic: "@opencode/ai/providers/anthropic-compatible",
  gemini: "@opencode/ai/providers/google",
} as const satisfies Record<ConnectionType, string>;

/** 下发配置相对远程用户主目录的路径（OpenCode 全局配置位置，覆盖语义见 docs/guides/opencode-acp.md）。 */
export const OPENCODE_CONFIG_PATH = ".config/opencode/opencode.json";

/**
 * Nova provider/model → OpenCode 引用 `nova-<providerId>/<modelId>`。
 * 键直接取行 UUID：不含 `/` 与 `#`，不受显示名改名影响，也与 OpenCode 引用长度上限（128）兼容。
 */
export const openCodeModelRef = (entry: CredentialCatalogEntry) =>
  `nova-${entry.provider.id}/${entry.modelId}`;

export type OpenCodeModelConfig = { content: string; defaultRef: string | null };

type OpenCodeModelEntry = {
  modelID: string;
  name: string;
  capabilities: { tools: boolean; input: string[]; output: string[] };
  limit: { context: number; output: number };
};
type OpenCodeProviderEntry = {
  name: string;
  package: string;
  settings: { baseURL: string; apiKey: string };
  models: Record<string, OpenCodeModelEntry>;
};

/**
 * 把 Nova 模型目录转换成 OpenCode 全局配置内容。
 * defaultRef 未命中目录时回退到第一项；目录为空时不写 model/providers。
 */
export function buildOpenCodeModelConfig(
  entries: readonly CredentialCatalogEntry[],
  defaultRef?: string | null,
): OpenCodeModelConfig {
  const providers = new Map<string, OpenCodeProviderEntry>();
  const refs: string[] = [];
  for (const entry of entries) {
    let provider = providers.get(entry.provider.id);
    if (!provider) {
      provider = {
        name: entry.provider.name,
        package: providerPackages[entry.provider.connectionType],
        settings: { baseURL: entry.provider.baseUrl, apiKey: entry.provider.credential },
        models: {},
      };
      providers.set(entry.provider.id, provider);
    }
    provider.models[entry.modelId] = {
      modelID: entry.upstreamName,
      name: entry.upstreamName,
      capabilities: {
        tools: entry.supportsTools,
        input: entry.supportsImages ? ["text", "image"] : ["text"],
        output: ["text"],
      },
      limit: { context: entry.contextWindow, output: entry.maxOutput },
    };
    refs.push(openCodeModelRef(entry));
  }
  const index = defaultRef ? refs.indexOf(defaultRef) : -1;
  const selected = index >= 0 ? index : refs.length ? 0 : undefined;
  const config: Record<string, unknown> = { $schema: "https://opencode.ai/config.json" };
  if (selected !== undefined) config.model = refs[selected];
  if (providers.size)
    config.providers = Object.fromEntries(
      [...providers].map(([id, value]) => [`nova-${id}`, value]),
    );
  return {
    content: JSON.stringify(config, null, 2) + "\n",
    defaultRef: selected === undefined ? null : (refs[selected] ?? null),
  };
}
