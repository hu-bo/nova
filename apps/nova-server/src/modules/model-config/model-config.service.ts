import type { ServiceTransaction } from "../../shared/scope.js";
import { z } from "zod";
import { incompatibleParameters, mergeModelParameters } from "@nova/model-provider";
import { connectionProtocol, effectiveModelConnection, validateModelConnection } from "./model-connection.js";
import type { ModelConfigRepository } from "./model-config.repository.js";
import { DomainError } from "../../shared/domain-error.js";
import type { Principal } from "../identity/index.js";
import { createCredentialCipher, maskCredential } from "./credential-cipher.js";
import type { ModelRow, ProviderRow } from "./model-config.repository.js";
import {
  modelConfigurationSchema,
  upstreamModelsResponseSchema,
  usageReportSchema,
  type CreateModelInput,
  type CreateProviderInput,
  type GetUsageQuery,
  type UpdateModelInput,
  type UpdateProviderInput,
} from "./model-config.schema.js";

export class ModelConfigService {
  private readonly credentialCipher: ReturnType<typeof createCredentialCipher>;

  constructor(
    private readonly repository: ModelConfigRepository,
    encryptionKey: string | undefined,
    private readonly transaction: ServiceTransaction<{ repository: ModelConfigRepository }>,
    /** 注入点：测试替换上游请求；生产默认走全局 fetch。 */
    private readonly upstreamFetch: typeof globalThis.fetch = globalThis.fetch,
  ) {
    this.credentialCipher = createCredentialCipher(encryptionKey);
  }

  async listProviders() {
    return (await this.repository.listProviders()).map(toProviderDto);
  }

  /**
   * 解密返回 Provider 的明文凭据，供控制台"复制密钥"使用。路由已限定 admin；
   * 无凭据（如 tombstone 或未落盘）时抛 NOT_FOUND，不返回空串以免前端误判成功。
   */
  async revealProviderCredential(id: string) {
    const provider = await this.repository.findProvider(id);
    if (!provider || !provider.credentialCiphertext)
      throw new DomainError("NOT_FOUND", "Provider credential not found");
    return { credential: this.credentialCipher.decrypt(provider.credentialCiphertext) };
  }

  /** Query model discovery when supported; configuration remains editable when an upstream has no list endpoint. */
  async listUpstreamModels(id: string) {
    const provider = await this.repository.findProvider(id);
    if (!provider) throw new DomainError("NOT_FOUND", "Provider not found");
    if (!provider.credentialCiphertext)
      throw new DomainError("VALIDATION_ERROR", "A stored credential is required to pull the model list");
    const credential = this.credentialCipher.decrypt(provider.credentialCiphertext);
    let baseUrl = provider.baseUrl.replace(/\/$/, "");
    if ((provider.connectionType === "anthropic" || provider.protocol === "anthropic") && !baseUrl.endsWith("/v1"))
      baseUrl += "/v1";
    const url = baseUrl + "/models";
    const headers: Record<string, string> = { accept: "application/json" };
    if (provider.connectionType === "anthropic" || provider.protocol === "anthropic") {
      headers["x-api-key"] = credential;
      headers["anthropic-version"] = "2023-06-01";
    } else if (provider.connectionType === "gemini") headers["x-goog-api-key"] = credential;
    else headers.authorization = `Bearer ${credential}`;
    let response: Response;
    try {
      response = await this.upstreamFetch(url, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(15_000),
        redirect: "error",
      });
    } catch (cause) {
      throw new DomainError("SERVICE_UNAVAILABLE", "The provider model list could not be reached", undefined, {
        cause,
      });
    }
    if (response.status === 401 || response.status === 403)
      throw new DomainError("UNAUTHORIZED", "The provider rejected the credential while pulling models");
    if (!response.ok)
      throw new DomainError("SERVICE_UNAVAILABLE", `The provider model list request failed (${response.status})`);
    const text = await response.text().catch(() => {
      throw new DomainError("SERVICE_UNAVAILABLE", "The provider model list response could not be read");
    });
    if (text.length > 2_000_000)
      throw new DomainError("SERVICE_UNAVAILABLE", "The provider model list response is too large");
    const payload = parseJson(text);
    const gemini = z.object({ models: z.array(z.object({ name: z.string() })) }).safeParse(payload);
    if (provider.connectionType === "gemini" && gemini.success)
      return gemini.data.models.map((model) => ({ name: model.name.replace(/^models\//u, ""), ownedBy: null }));
    const parsed = upstreamModelsResponseSchema.safeParse(payload);
    if (!parsed.success) throw new DomainError("SERVICE_UNAVAILABLE", "The provider model list response is malformed");
    return parsed.data.data.map((entry) => ({ name: entry.id, ownedBy: entry.owned_by ?? null }));
  }

  async getUsage(query: GetUsageQuery) {
    const now = new Date();
    const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    const from = query.from ? new Date(query.from) : monthStart;
    const to = query.to ? new Date(query.to) : now;
    if (from > to) throw new DomainError("VALIDATION_ERROR", "The end time must not be before the start time");
    const { totals, rows } = await this.repository.getUsage(query, from, to);
    if (!totals) throw new Error("Failed to aggregate model usage");
    return usageReportSchema.parse({
      generatedAt: now.toISOString(),
      from: from.toISOString(),
      to: to.toISOString(),
      totals: {
        requests: safeCount(String(totals.requests)),
        input: safeCount(totals.input),
        output: safeCount(totals.output),
        cacheRead: safeCount(totals.cacheRead),
        reasoning: safeCount(totals.reasoning),
        cost: normalizeDecimal(totals.cost),
      },
      items: rows.map(({ usage, conversationTitle }) => ({
        id: usage.runId,
        conversationId: usage.conversationId,
        conversationTitle: conversationTitle ?? "",
        runId: usage.runId,
        modelId: usage.modelId,
        modelName: usage.modelName,
        modelConfigVersion: usage.modelConfigVersion,
        status: usage.status,
        input: usage.inputTokens,
        output: usage.outputTokens,
        cacheRead: usage.cacheReadTokens,
        reasoning: usage.reasoningTokens,
        cost: normalizeDecimal(usage.cost),
        estimated: usage.estimated,
        createdAt: usage.createdAt.toISOString(),
      })),
    });
  }

  async createProvider(input: CreateProviderInput, principal: Principal) {
    const protocol = connectionProtocol(input.connectionType);
    if (incompatibleParameters(input.connectionType, input.parameters ?? {}))
      throw new DomainError("VALIDATION_ERROR", "Provider parameters do not match the connection type");
    const provider = await this.repository.createProvider({
      protocol,
      adapterId: null,
      connectionType: input.connectionType,
      parameters: input.parameters ?? {},
      name: input.name,
      baseUrl: input.baseUrl,
      credentialCiphertext: this.credentialCipher.encrypt(input.credential),
      credentialMasked: maskCredential(input.credential),
      enabled: input.enabled,
      ownerId: input.isPublic ? null : principal.localUserId,
    });
    return toProviderDto(provider);
  }

  async updateProvider(id: string, input: UpdateProviderInput, principal: Principal) {
    return this.transaction(async ({ repository }) => {
      const current = await repository.lockProvider(id);
      if (!current) throw new DomainError("NOT_FOUND", "Provider not found");
      const patch: Parameters<ModelConfigRepository["updateProvider"]>[1] = {};
      const connectionType =
        input.connectionType ??
        current.connectionType ??
        (current.protocol === "openai" ? "openai-compatible" : current.protocol);
      const parameters = input.parameters ?? current.parameters;
      if (incompatibleParameters(connectionType, parameters))
        throw new DomainError("VALIDATION_ERROR", "Provider parameters do not match the connection type");
      if (input.connectionType !== undefined || input.parameters !== undefined) {
        for (const model of (await repository.listModels()).filter((item) => item.providerId === id)) {
          try {
            validateModelConnection(
              connectionType,
              mergeModelParameters(parameters, model.parameters),
              model.variants ?? [],
              model.maxOutput,
            );
          } catch (error) {
            if (error instanceof DomainError)
              throw new DomainError("VALIDATION_ERROR", `Model ${model.publicName}: ${error.message}`, {
                modelId: model.id,
              });
            throw error;
          }
        }
      }
      if (input.connectionType !== undefined) {
        patch.connectionType = input.connectionType;
        patch.protocol = connectionProtocol(input.connectionType);
        patch.adapterId = null;
      }
      if (input.parameters !== undefined) patch.parameters = input.parameters;
      if (input.name !== undefined) patch.name = input.name;
      if (input.baseUrl !== undefined) patch.baseUrl = input.baseUrl;
      if (input.enabled !== undefined) patch.enabled = input.enabled;
      if (input.isPublic !== undefined) {
        patch.ownerId = input.isPublic ? null : (current.ownerId ?? principal.localUserId);
      }
      const credential = input.credential?.trim();
      if (credential) {
        patch.credentialCiphertext = this.credentialCipher.encrypt(credential);
        patch.credentialMasked = maskCredential(credential);
      }
      const provider = await repository.updateProvider(id, patch);
      if (!provider) throw new DomainError("NOT_FOUND", "Provider not found");
      return toProviderDto(provider);
    });
  }

  async deleteProvider(id: string): Promise<void> {
    return this.transaction(async ({ repository }) => {
      if (!(await repository.deleteProvider(id))) throw new DomainError("NOT_FOUND", "Provider not found");
    });
  }

  async listModels() {
    const providers = new Map((await this.repository.listProviders()).map((provider) => [provider.id, provider]));
    return (await this.repository.listModels()).map((model) => toModelDto(model, providers.get(model.providerId)));
  }

  async createModel(input: CreateModelInput) {
    return this.transaction(async ({ repository }) => {
      const provider = await repository.lockProvider(input.providerId);
      if (!provider) throw new DomainError("NOT_FOUND", "Provider not found");
      if (input.enabled && !provider.enabled) {
        throw new DomainError("CONFLICT", "Enable the provider before enabling a model");
      }
      if (await repository.isModelNameTaken(input.publicName)) {
        throw new DomainError("CONFLICT", "This public model name is already reserved");
      }
      const model = await repository.createModel(toModelWrite(input, provider));
      return this.getModelDto(model.id, repository);
    });
  }

  async updateModel(id: string, input: UpdateModelInput) {
    return this.transaction(async ({ repository }) => {
      const current = await repository.findModel(id);
      if (!current) throw new DomainError("NOT_FOUND", "Model not found");
      const model = {
        publicName: input.publicName ?? current.publicName,
        providerId: input.providerId ?? current.providerId,
        upstreamName: input.upstreamName ?? current.upstreamName,
        contextWindow: input.contextWindow ?? current.contextWindow,
        maxOutput: input.maxOutput ?? current.maxOutput,
        parallelToolCalls: input.parallelToolCalls ?? current.parallelToolCalls,
        variants: input.variants ?? current.variants ?? undefined,
        parameters: input.parameters ?? current.parameters ?? {},
        supportsTools: input.supportsTools ?? current.supportsTools ?? true,
        inputModalities: input.inputModalities ?? modelInputModalities(current.supportsImages),
        enabled: input.enabled ?? current.enabled,
        priceIn: input.priceIn ?? current.priceIn,
        priceOut: input.priceOut ?? current.priceOut,
        priceCacheRead: input.priceCacheRead ?? current.priceCacheRead,
      };
      const provider = await repository.lockProvider(model.providerId);
      if (!provider) throw new DomainError("NOT_FOUND", "Provider not found");
      if (model.enabled && !provider.enabled) {
        throw new DomainError("CONFLICT", "Enable the provider before enabling a model");
      }
      if (await repository.isModelNameTaken(model.publicName, id)) {
        throw new DomainError("CONFLICT", "This public model name is already reserved");
      }
      await repository.updateModel(id, toModelWrite(model, provider));
      return this.getModelDto(id, repository);
    });
  }

  async deleteModel(id: string): Promise<void> {
    if (!(await this.repository.deleteModel(id))) throw new DomainError("NOT_FOUND", "Model not found");
  }

  private async getModelDto(id: string, repository: ModelConfigRepository) {
    const model = await repository.findModel(id);
    if (!model) throw new DomainError("NOT_FOUND", "Model not found");
    return toModelDto(model, await repository.findProvider(model.providerId));
  }
}

function safeCount(value: string) {
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 0)
    throw new Error("Aggregated model usage exceeds the safe integer range");
  return count;
}

/** 上游响应可能不是合法 JSON；解析失败交给调用方的形状校验兜底，不让异常逃逸。 */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function normalizeDecimal(value: string) {
  const [integer = "0", fraction] = value.split(".");
  const normalizedFraction = fraction?.replace(/0+$/, "");
  return normalizedFraction ? `${integer}.${normalizedFraction}` : integer;
}

function toProviderDto(provider: ProviderRow) {
  return {
    id: provider.id,
    adapterId: provider.adapterId,
    connectionType: provider.connectionType ?? null,
    parameters: provider.parameters ?? {},
    protocol: provider.protocol,
    name: provider.name,
    baseUrl: provider.baseUrl,
    credentialMasked: provider.credentialMasked,
    enabled: provider.enabled,
    isPublic: provider.ownerId === null,
    ownerId: provider.ownerId,
    createdAt: provider.createdAt.toISOString(),
    updatedAt: provider.updatedAt.toISOString(),
  };
}

function toModelDto(model: ModelRow & { providerName: string }, provider?: ProviderRow) {
  const variants = model.variants;
  return {
    id: model.id,
    publicName: model.publicName,
    providerId: model.providerId,
    providerName: model.providerName,
    upstreamName: model.upstreamName,
    contextWindow: model.contextWindow,
    maxOutput: model.maxOutput,
    thinkingLevels: variants?.map((variant) => variant.id) ?? model.thinkingLevels,
    parallelToolCalls: model.parallelToolCalls,
    reasoningFormat: model.reasoningFormat,
    variants,
    parameters: model.parameters ?? {},
    supportsTools: model.supportsTools ?? true,
    inputModalities: modelInputModalities(model.supportsImages),
    enabled: model.enabled,
    priceIn: model.priceIn,
    priceOut: model.priceOut,
    priceCacheRead: model.priceCacheRead,
    createdAt: model.createdAt.toISOString(),
    updatedAt: model.updatedAt.toISOString(),
  };
}

function modelInputModalities(supportsImages: boolean): CreateModelInput["inputModalities"] {
  return supportsImages ? ["text", "image"] : ["text"];
}

function toModelWrite(input: CreateModelInput, provider: ProviderRow) {
  const validated = modelConfigurationSchema.parse(input);
  const variants = validated.variants ?? [];
  const parameters = validated.parameters ?? {};
  const connectionType =
    provider.connectionType ?? (provider.protocol === "openai" ? "openai-compatible" : provider.protocol);
  validateModelConnection(
    connectionType,
    mergeModelParameters(provider.parameters, parameters),
    variants,
    input.maxOutput,
  );
  const { inputModalities, ...fields } = validated;
  return {
    ...fields,
    parameters,
    variants,
    thinkingLevels: variants.map((variant) => variant.id),
    reasoningFormat: "none",
    supportsImages: inputModalities.includes("image"),
  };
}
