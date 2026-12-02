import { z } from "zod";
import { idSchema, publicErrorSchema } from "./messages.js";
import { agentProfileSchema, productSkillSchema } from "./skills.js";
export const runStateSchema = z.enum([
  "queued",
  "running",
  "waiting",
  "paused",
  "cancelling",
  "succeeded",
  "budget_exhausted",
  "failed",
  "timed_out",
  "cancelled",
]);
export const runViewSchema = z
  .object({
    id: idSchema,
    state: runStateSchema,
    reason: z.string().optional(),
    waiting: z.enum(["interaction", "external"]).optional(),
    error: publicErrorSchema.optional(),
    /** 本次 Run 采用的技能引用（§3 第 5 条）：刷新与历史查看不依赖临时 Composer 状态。 */
    skill: productSkillSchema.optional(),
  })
  .strict();
export const executionBudgetSchema = z
  .object({
    maxSteps: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    maxToolCalls: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  })
  .strict();
export const configurationSchema = z
  .object({
    backendId: z.string().min(1).default("nova"),
    agentProfile: agentProfileSchema.optional(),
    modelId: idSchema.nullable().default(null),
    mode: z.enum(["build", "plan", "auto"]).default("build"),
    reasoningEffort: z
      .string()
      .trim()
      .min(1)
      .max(64)
      .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/)
      .optional(),
    remoteConnectionId: idSchema.optional(),
    budget: executionBudgetSchema.optional(),
  })
  .strict();
export const outputTailSchema = z
  .object({ text: z.string(), startOffset: z.number().int().nonnegative(), nextOffset: z.number().int().nonnegative() })
  .strict()
  .refine((tail) => tail.nextOffset - tail.startOffset === tail.text.length, "Invalid output offsets");
export const toolOperationSchema = z
  .object({
    id: idSchema,
    callId: idSchema,
    state: z.enum(["queued", "running", "succeeded", "failed", "cancelled", "denied"]),
    attempt: z.number().int().positive().optional(),
    stdout: outputTailSchema.optional(),
    stderr: outputTailSchema.optional(),
    error: publicErrorSchema.optional(),
  })
  .strict();
export const capabilitiesSchema = z
  .object({
    tools: z.boolean(),
    approval: z.boolean(),
    question: z.boolean(),
    steering: z.boolean(),
    resume: z.boolean(),
    compact: z.boolean(),
    images: z.boolean(),
    files: z.boolean(),
  })
  .strict();
export const usageSchema = z
  .object({
    inputTokens: z.number().int().nonnegative().optional(),
    outputTokens: z.number().int().nonnegative().optional(),
    contextUsed: z.number().int().nonnegative().optional(),
    contextLimit: z.number().int().positive().optional(),
  })
  .strict();
export type RunView = z.infer<typeof runViewSchema>;
export type Configuration = z.infer<typeof configurationSchema>;
export type ToolOperation = z.infer<typeof toolOperationSchema>;
export type OutputTail = z.infer<typeof outputTailSchema>;
export type Capabilities = z.infer<typeof capabilitiesSchema>;
export type Usage = z.infer<typeof usageSchema>;
export function projectBackendId(
  binding: { remoteConnectionId?: string | null | undefined } | null,
): "nova" | "opencode" {
  return binding?.remoteConnectionId ? "opencode" : "nova";
}
/** ACP pilot: only capabilities whose permission boundary has been verified. */
export const OPENCODE_CAPABILITIES: Capabilities = {
  tools: true, approval: true, question: false, steering: false,
  resume: true, compact: false, images: false, files: false,
};
export function supportsExecutionMode(backendId: string, mode: Configuration["mode"]): boolean {
  return backendId !== "opencode" || mode === "build";
}
export const isActiveRun = (state: string | undefined) =>
  Boolean(state && ["queued", "running", "waiting", "paused", "cancelling"].includes(state));
