import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import type { LanguageModel, streamText } from "ai";
import { z } from "zod";
import { FrameworkError } from "@nnova/harness";
import {
  incompatibleParameters,
  mergeModelParameters,
  type ConnectionType,
  type ModelParameters,
  type ModelVariant,
} from "./configuration.js";

export const modelConnections = {
  "openai-chat": { id: "openai-chat", label: "OpenAI Chat", defaultBaseURL: "https://api.openai.com/v1" },
  "openai-compatible": {
    id: "openai-compatible",
    label: "OpenAI Compatible Chat",
    defaultBaseURL: "https://api.openai.com/v1",
  },
  "openai-responses": {
    id: "openai-responses",
    label: "OpenAI Responses",
    defaultBaseURL: "https://api.openai.com/v1",
  },
  anthropic: { id: "anthropic", label: "Anthropic Messages", defaultBaseURL: "https://api.anthropic.com/v1" },
  gemini: { id: "gemini", label: "Gemini", defaultBaseURL: "https://generativelanguage.googleapis.com/v1beta" },
} as const satisfies Record<ConnectionType, { id: ConnectionType; label: string; defaultBaseURL: string }>;

export interface ConnectionRoute {
  connectionType: ConnectionType;
  apiKey: string;
  baseURL?: string;
  model: string;
  parallelToolCalls?: boolean;
  parameters?: ModelParameters;
  variants?: readonly ModelVariant[];
}

function parameterFetch(fetch: typeof globalThis.fetch, parameters: ModelParameters): typeof globalThis.fetch {
  return async (input, init) => {
    const headers = new Headers(init?.headers);
    for (const [key, value] of Object.entries(parameters.headers ?? {})) headers.set(key, value);
    let body = init?.body;
    if (Object.keys(parameters.body ?? {}).length > 0) {
      if (typeof body !== "string") throw new FrameworkError("MODEL_CONFIG", "Expected a JSON model request.");
      const value: unknown = JSON.parse(body);
      const original = z.record(z.string(), z.json()).parse(value);
      body = JSON.stringify(mergeModelParameters({ body: original }, { body: parameters.body }).body);
    }
    return fetch(input, { ...init, body, headers });
  };
}

export function bindConnection(
  route: ConnectionRoute,
  fetch: typeof globalThis.fetch,
  variantId?: string,
): { model: LanguageModel; providerOptions: Parameters<typeof streamText>[0]["providerOptions"] } {
  const variant = variantId === undefined ? undefined : route.variants?.find((item) => item.id === variantId);
  if (variantId !== undefined && !variant)
    throw new FrameworkError("MODEL_CONFIG", "Selected model variant is unavailable.");
  const parameters = mergeModelParameters(route.parameters, variant?.parameters);
  if (incompatibleParameters(route.connectionType, parameters))
    throw new FrameworkError("MODEL_CONFIG", "Model parameters do not match the connection type.");
  const options = parameters.options ?? {};
  const baseURL = (route.baseURL ?? modelConnections[route.connectionType].defaultBaseURL).replace(/\/$/u, "");
  const transport = parameterFetch(fetch, parameters);
  const common = { baseURL, apiKey: route.apiKey, fetch: transport };
  switch (route.connectionType) {
    case "openai-chat":
      return {
        model: createOpenAI(common).chat(route.model),
        providerOptions: { openai: { parallelToolCalls: route.parallelToolCalls ?? true, ...options } },
      };
    case "openai-responses":
      return {
        model: createOpenAI(common).responses(route.model),
        providerOptions: { openai: { parallelToolCalls: route.parallelToolCalls ?? true, ...options } },
      };
    case "openai-compatible":
      return {
        model: createOpenAICompatible({
          ...common,
          name: "openai-compatible",
          includeUsage: true,
          transformRequestBody: (body) => ({ ...body, parallel_tool_calls: route.parallelToolCalls ?? true }),
        }).chatModel(route.model),
        providerOptions: { openaiCompatible: options },
      };
    case "anthropic":
      return {
        model: createAnthropic({ ...common, baseURL: /\/v1$/u.test(baseURL) ? baseURL : baseURL + "/v1" })(route.model),
        providerOptions: { anthropic: { disableParallelToolUse: route.parallelToolCalls === false, ...options } },
      };
    case "gemini":
      return { model: createGoogleGenerativeAI(common)(route.model), providerOptions: { google: options } };
  }
}
