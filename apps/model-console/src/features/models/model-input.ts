import { mergeModelParameters, modelParametersSchema } from "@nova/agent-ui-contracts/model-provider";
import { legacyModelConfiguration } from "@nova/agent-ui-contracts/provider-templates";
import type { CreateModel, Model, Provider } from "@/api/client";

/**
 * 模型目录条目去掉服务端元信息后的完整注册体。
 * 编辑表单回填与状态切换（停用/启用需要重新提交完整能力配置）共用这一投影。
 */
export type ModelInput = Required<CreateModel>;

export function toModelInput(model: Model, provider?: Provider): ModelInput {
  const legacy = legacyModelConfiguration({ ...model, adapterId: provider?.adapterId, protocol: provider?.protocol });
  return {
    publicName: model.publicName,
    providerId: model.providerId,
    upstreamName: model.upstreamName,
    contextWindow: model.contextWindow,
    maxOutput: model.maxOutput,
    parallelToolCalls: model.parallelToolCalls,
    variants: (model.variants ?? legacy.variants).map(({ id, label, parameters }) => ({
      id,
      ...(label ? { label } : {}),
      parameters: { options: parameters.options ?? {}, body: parameters.body ?? {}, headers: parameters.headers ?? {} },
    })),
    parameters: normalizedParameters(
      model.variants == null
        ? mergeModelParameters(legacy.parameters, modelParametersSchema.parse(model.parameters))
        : model.parameters,
    ),
    supportsTools: model.supportsTools,
    inputModalities: model.inputModalities,
    enabled: model.enabled,
    priceIn: model.priceIn,
    priceOut: model.priceOut,
    priceCacheRead: model.priceCacheRead,
  };
}

function normalizedParameters(parameters: {
  options?: Record<string, unknown> | undefined;
  body?: Record<string, unknown> | undefined;
  headers?: Record<string, string> | undefined;
}) {
  return { options: parameters.options ?? {}, body: parameters.body ?? {}, headers: parameters.headers ?? {} };
}
