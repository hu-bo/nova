import {
  mergeModelParameters,
  incompatibleParameters,
  type ConnectionType,
  type ModelParameters,
  type ModelVariant,
} from "@nova/model-provider";
import type { ModelRow, ProviderRow } from "./model-config.repository.js";
import { DomainError } from "../../shared/domain-error.js";
export function connectionProtocol(connection: ConnectionType): ProviderRow["protocol"] {
  if (connection === "anthropic") return "anthropic";
  if (connection === "gemini") return "gemini";
  return "openai";
}
export function effectiveModelConnection(provider: ProviderRow, model: ModelRow) {
  let connectionType = provider.connectionType;
  if (!connectionType) connectionType = provider.protocol === "openai" ? "openai-compatible" : provider.protocol;
  return {
    connectionType,
    parameters: mergeModelParameters(provider.parameters, model.parameters),
    variants: model.variants ?? [],
  };
}
export function validateModelConnection(
  connectionType: ConnectionType,
  parameters: ModelParameters,
  variants: readonly ModelVariant[],
  maxOutput: number,
) {
  for (const variant of [{ id: "default", parameters: {} }, ...variants]) {
    const combined = mergeModelParameters(parameters, variant.parameters);
    const field = incompatibleParameters(connectionType, combined);
    if (field)
      throw new DomainError(
        "VALIDATION_ERROR",
        `Parameter ${field} in variant ${variant.id} is incompatible with ${connectionType}`,
      );
    const thinking = combined.options?.thinking;
    if (connectionType === "anthropic" && thinking && typeof thinking === "object" && !Array.isArray(thinking)) {
      const budget = thinking.budgetTokens;
      if (
        thinking.type === "enabled" &&
        (typeof budget !== "number" || !Number.isInteger(budget) || budget < 1024 || budget >= maxOutput)
      )
        throw new DomainError(
          "VALIDATION_ERROR",
          `Thinking budget in variant ${variant.id} must be at least 1024 and less than maxOutput`,
        );
    }
  }
}
