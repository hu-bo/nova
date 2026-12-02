import { okEnvelope, success } from "../../shared/response.schema.js";
import { errorResponses } from "../../shared/error.schema.js";
import type { FastifyInstance } from "fastify";
import type { ZodTypeProvider } from "fastify-type-provider-zod";
import { requirePrincipal } from "../../shared/authorization.js";
import { z } from "zod";
import {
  createModelBodySchema,
  createProviderBodySchema,
  getUsageQuerySchema,
  modelIdParamsSchema,
  modelSchema,
  providerCredentialSchema,
  providerIdParamsSchema,
  providerSchema,
  updateModelBodySchema,
  updateProviderBodySchema,
  upstreamModelSchema,
  usageReportSchema,
} from "./model-config.schema.js";
import type { ModelConfigService } from "./model-config.service.js";
import { providerConnections, providerConnectionSchema } from "./provider-connections.js";
import { ModelCatalog, modelMetadataQuerySchema, modelMetadataSchema } from "./model-catalog.js";

const adminErrorResponses = errorResponses(400, 401, 403, 404, 409, 500, 503);

export async function modelConfigRoutes(app: FastifyInstance, service: ModelConfigService): Promise<void> {
  const typed = app.withTypeProvider<ZodTypeProvider>();
  const catalog = new ModelCatalog();
  typed.get(
    "/model-metadata",
    {
      schema: {
        operationId: "findModelMetadata",
        tags: ["model-config"],
        querystring: modelMetadataQuerySchema,
        response: { 200: okEnvelope(modelMetadataSchema.array()), ...adminErrorResponses },
      },
    },
    async (request) => success(await catalog.find(request.query.modelId, request.query.providerId)),
  );
  typed.get(
    "/provider-connections",
    {
      schema: {
        operationId: "listProviderConnections",
        tags: ["model-config"],
        response: { 200: okEnvelope(providerConnectionSchema.array()), ...adminErrorResponses },
      },
    },
    async () => success(providerConnections),
  );
  typed.get(
    "/usage",
    {
      schema: {
        operationId: "getUsage",
        tags: ["model-config"],
        querystring: getUsageQuerySchema,
        response: { 200: okEnvelope(usageReportSchema), ...adminErrorResponses },
      },
    },
    async (request) => success(await service.getUsage(request.query)),
  );
  typed.get(
    "/providers",
    {
      schema: {
        operationId: "listProviders",
        tags: ["model-config"],
        response: { 200: okEnvelope(providerSchema.array()), ...adminErrorResponses },
      },
    },
    async () => success(await service.listProviders()),
  );

  typed.post(
    "/providers",
    {
      schema: {
        operationId: "createProvider",
        tags: ["model-config"],
        body: createProviderBodySchema,
        response: { 200: okEnvelope(providerSchema), ...adminErrorResponses },
      },
    },
    async (request, reply) =>
      reply.send(success(await service.createProvider(request.body, requirePrincipal(request)))),
  );

  typed.patch(
    "/providers/:providerId",
    {
      schema: {
        operationId: "updateProvider",
        tags: ["model-config"],
        params: providerIdParamsSchema,
        body: updateProviderBodySchema,
        response: { 200: okEnvelope(providerSchema), ...adminErrorResponses },
      },
    },
    async (request) =>
      success(await service.updateProvider(request.params.providerId, request.body, requirePrincipal(request))),
  );

  typed.get(
    "/providers/:providerId/credential",
    {
      schema: {
        operationId: "revealProviderCredential",
        tags: ["model-config"],
        params: providerIdParamsSchema,
        response: { 200: okEnvelope(providerCredentialSchema), ...adminErrorResponses },
      },
    },
    async (request) => {
      const data = providerCredentialSchema.parse(await service.revealProviderCredential(request.params.providerId));
      // 明文凭据只写日志事件用于追责，绝不记录 data.credential 本身。
      request.log.info(
        { providerId: request.params.providerId, revealedBy: requirePrincipal(request).localUserId },
        "Provider credential revealed",
      );
      return success(data);
    },
  );

  typed.get(
    "/providers/:providerId/upstream-models",
    {
      schema: {
        operationId: "listProviderUpstreamModels",
        tags: ["model-config"],
        params: providerIdParamsSchema,
        response: { 200: okEnvelope(upstreamModelSchema.array()), ...adminErrorResponses },
      },
    },
    async (request) =>
      success(upstreamModelSchema.array().parse(await service.listUpstreamModels(request.params.providerId))),
  );

  typed.delete(
    "/providers/:providerId",
    {
      schema: {
        operationId: "deleteProvider",
        tags: ["model-config"],
        params: providerIdParamsSchema,
        response: { 200: okEnvelope(z.null()), ...adminErrorResponses },
      },
    },
    async (request, reply) => {
      await service.deleteProvider(request.params.providerId);
      return reply.send(success(null));
    },
  );

  typed.get(
    "/models",
    {
      schema: {
        operationId: "listModels",
        tags: ["model-config"],
        response: { 200: okEnvelope(modelSchema.array()), ...adminErrorResponses },
      },
    },
    async () => success(await service.listModels()),
  );

  typed.post(
    "/models",
    {
      schema: {
        operationId: "createModel",
        tags: ["model-config"],
        body: createModelBodySchema,
        response: { 200: okEnvelope(modelSchema), ...adminErrorResponses },
      },
    },
    async (request, reply) => reply.send(success(await service.createModel(request.body))),
  );

  typed.patch(
    "/models/:modelId",
    {
      schema: {
        operationId: "updateModel",
        tags: ["model-config"],
        params: modelIdParamsSchema,
        body: updateModelBodySchema,
        response: { 200: okEnvelope(modelSchema), ...adminErrorResponses },
      },
    },
    async (request) => success(await service.updateModel(request.params.modelId, request.body)),
  );

  typed.delete(
    "/models/:modelId",
    {
      schema: {
        operationId: "deleteModel",
        tags: ["model-config"],
        params: modelIdParamsSchema,
        response: { 200: okEnvelope(z.null()), ...adminErrorResponses },
      },
    },
    async (request, reply) => {
      await service.deleteModel(request.params.modelId);
      return reply.send(success(null));
    },
  );
}
