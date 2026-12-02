import {
  listModels as fetchModels,
  listProviders as fetchProviders,
  listProviderUpstreamModels as fetchUpstreamModels,
  listProviderConnections as fetchProviderConnections,
  findModelMetadata as fetchModelMetadata,
} from "@/api/generated/model-config";
import { ApiClientError } from "@/api/errors";

export {
  createModel,
  createProvider,
  deleteModel,
  deleteProvider,
  getUsage,
  revealProviderCredential,
  updateModel,
  updateProvider,
} from "@/api/generated/model-config";

// 在查询进入缓存前校验列表结构，让协议错误进入页面的错误/重试状态。
function requireList<T>(data: T[], label: string): T[] {
  if (!Array.isArray(data)) {
    throw new ApiClientError(502, "INVALID_RESPONSE", `${label}列表响应格式错误，请检查服务版本`);
  }
  return data;
}

export async function listProviders(options?: Parameters<typeof fetchProviders>[0]) {
  return requireList(await fetchProviders(options), "Provider ");
}

export async function listModels(options?: Parameters<typeof fetchModels>[0]) {
  return requireList(await fetchModels(options), "模型");
}

export async function listProviderConnections(options?: Parameters<typeof fetchProviderConnections>[0]) {
  return requireList(await fetchProviderConnections(options), "连接方式");
}

export async function findModelMetadata(...args: Parameters<typeof fetchModelMetadata>) {
  return requireList(await fetchModelMetadata(...args), "模型参考数据");
}

export async function listProviderUpstreamModels(
  providerId: string,
  options?: Parameters<typeof fetchUpstreamModels>[1],
) {
  return requireList(await fetchUpstreamModels(providerId, options), "上游模型");
}

export type {
  CreateModelBody as CreateModel,
  CreateModelBodyInputModalitiesItem as InputModality,
  CreateProviderBody as CreateProvider,
  GetUsage200 as UsageReport,
  GetUsage200ItemsItem as UsageItem,
  GetUsageParams,
  GetUsageStatus as UsageStatus,
  ListModels200Item as Model,
  ListProviders200Item as Provider,
  ListProviderConnections200Item as ProviderConnection,
  ListProviderUpstreamModels200Item as UpstreamModel,
  UpdateModelBody as UpdateModel,
  UpdateProviderBody as UpdateProvider,
} from "@/api/generated/model-config";

export { ApiClientError, errorMessage, formFeedbackFrom } from "@/api/errors";
export type ThinkingLevel = string;
export type ReasoningFormat = string;
export type Protocol = "openai" | "anthropic" | "gemini";
