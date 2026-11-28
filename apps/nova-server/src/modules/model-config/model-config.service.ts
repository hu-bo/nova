import type { ServiceTransaction } from "../../shared/scope.js";
import { modelProviders, type ModelProviderDefinition } from "@nnova/harness/plugins/model-ai-sdk";
import type { ModelConfigRepository } from "./model-config.repository.js";
import { DomainError } from "../../shared/domain-error.js";
import type { Principal } from "../identity/index.js";
import { createCredentialCipher, maskCredential } from "./credential-cipher.js";
import type { ModelRow, ProviderRow } from "./model-config.repository.js";
import {
  modelConfigurationSchema,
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
  ) {
    this.credentialCipher = createCredentialCipher(encryptionKey);
  }

  async listProviders() {
    return (await this.repository.listProviders()).map(toProviderDto);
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
    const adapter = input.adapterId ? modelProviders[input.adapterId] : undefined;
    const protocol = adapter?.protocol ?? input.protocol;
    if (!protocol) throw new DomainError("VALIDATION_ERROR", "Choose a provider adapter");
    const provider = await this.repository.createProvider({
      protocol,
      adapterId: input.adapterId ?? null,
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
      const adapterId = input.adapterId ?? current.adapterId;
      const adapter = adapterId ? modelProviders[adapterId] : undefined;
      if (adapter && input.protocol && input.protocol !== adapter.protocol)
        throw new DomainError("VALIDATION_ERROR", "Protocol does not match the provider adapter");
      const nextProtocol = adapter?.protocol ?? input.protocol ?? current.protocol;
      const changingAdapter = input.adapterId !== undefined && current.adapterId !== input.adapterId;
      // A connection dialect cannot change underneath registered model configurations.
      if ((changingAdapter || nextProtocol !== current.protocol) && (await repository.hasProviderModels(id)))
        throw new DomainError("CONFLICT", "Create a new provider to change the adapter of registered models");
      if (input.adapterId !== undefined) {
        patch.adapterId = input.adapterId;
        patch.protocol = modelProviders[input.adapterId].protocol;
      } else if (input.protocol !== undefined) patch.protocol = input.protocol;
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
    return (await this.repository.listModels()).map(toModelDto);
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
        thinkingLevels: input.thinkingLevels ?? current.thinkingLevels,
        parallelToolCalls: input.parallelToolCalls ?? current.parallelToolCalls,
        reasoningFormat: input.reasoningFormat ?? current.reasoningFormat,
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
    return toModelDto(model);
  }
}

function safeCount(value: string) {
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 0) throw new Error("Aggregated model usage exceeds the safe integer range");
  return count;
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

function toModelDto(model: ModelRow & { providerName: string }) {
  return {
    id: model.id,
    publicName: model.publicName,
    providerId: model.providerId,
    providerName: model.providerName,
    upstreamName: model.upstreamName,
    contextWindow: model.contextWindow,
    maxOutput: model.maxOutput,
    thinkingLevels: [...model.thinkingLevels],
    parallelToolCalls: model.parallelToolCalls,
    reasoningFormat: model.reasoningFormat,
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
  const adapter: ModelProviderDefinition | undefined = provider.adapterId
    ? modelProviders[provider.adapterId]
    : undefined;
  if (adapter && input.thinkingLevels.some((level) => !adapter.thinkingLevels.includes(level)))
    throw new DomainError("VALIDATION_ERROR", "Selected thinking levels are not supported by the provider adapter");
  let reasoningFormat = input.reasoningFormat ?? "none";
  if (adapter) reasoningFormat = input.thinkingLevels.length ? adapter.reasoningFormat : "none";
  const { inputModalities, ...validated } = modelConfigurationSchema.parse({ ...input, reasoningFormat });
  return {
    ...validated,
    supportsImages: inputModalities.includes("image"),
  };
}
