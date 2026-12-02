import { FrameworkError, type JsonValue } from "@nnova/harness";
import { z } from "zod";
export function jsonValue(value: unknown): JsonValue {
  const parsed = z.json().safeParse(value);
  if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data)) > 1_000_000)
    throw new FrameworkError("INVALID_INPUT", "Expected bounded JSON data.");
  return parsed.data;
}
export function positive(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value <= 0)
    throw new FrameworkError("INVALID_CONFIG", name + " must be a positive integer.");
  return value;
}
