import { z } from "zod";
import { configurationSchema } from "@nova/agent-ui-contracts";

const runtimeSkillIdSchema = z.string().min(1).max(128).regex(/^[a-zA-Z][a-zA-Z0-9_.-]*$/);
const relativeResourcePathSchema = z
  .string()
  .min(1)
  .max(512)
  .refine((path) => !path.startsWith("/") && !path.includes("\\") && !path.split("/").some((part) => part === "" || part === "." || part === ".."));

const resourceSchema = z.object({ path: relativeResourcePathSchema }).strict();

const checkSchema = z
  .object({
    id: z.string().min(1).max(80),
    type: z.enum(["contains", "not_contains", "matches", "not_matches"]),
    value: z.string().min(1).max(500),
    required: z.boolean().default(true),
  })
  .strict()
  .superRefine((check, context) => {
    if (check.type !== "matches" && check.type !== "not_matches") return;
    try {
      new RegExp(check.value, "iu");
    } catch (error) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["value"],
        message: error instanceof Error ? error.message : "Invalid regular expression",
      });
    }
  });

const caseSchema = z
  .object({
    caseId: z.string().min(1).max(100),
    partition: z.enum(["development", "holdout"]),
    tags: z.array(z.string().min(1).max(80)).default([]),
    messages: z.array(z.string().min(1).max(32_000)).min(1).max(10),
    expectations: z.array(z.string().min(1).max(2_000)).default([]),
    checks: z.array(checkSchema).default([]),
  })
  .strict()
  .superRefine((testCase, context) => {
    const ids = testCase.checks.map((check) => check.id);
    if (new Set(ids).size !== ids.length)
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["checks"], message: "Check IDs must be unique within a case" });
  });

export const skillEvaluationSuiteSchema = z
  .object({
    schemaVersion: z.literal(1),
    suiteId: z.string().min(1).max(120).regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/),
    skill: z
      .object({
        runtimeId: runtimeSkillIdSchema,
        slug: z.string().regex(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/).optional(),
        version: z.string().regex(/^\d+\.\d+\.\d+(?:[-+][\w.-]+)?$/),
        path: z.string().min(1).max(1_024),
        resources: z.array(resourceSchema).default([]),
      })
      .strict(),
    model: z
      .object({
        configurationVersion: z.string().min(1).max(80).optional(),
        modelEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).default("MODEL"),
        apiKeyEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).default("OPENAI_API_KEY"),
        baseUrlEnv: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).default("OPENAI_BASE_URL"),
        contextWindow: z.number().int().positive().max(10_000_000).default(32_768),
        maxOutputTokens: z.number().int().positive().max(1_000_000).default(4_096),
        timeoutMs: z.number().int().positive().max(600_000).default(120_000),
        reasoningEffort: configurationSchema.shape.reasoningEffort,
        sampling: z
          .object({
            temperature: z.number().min(0).max(2).optional(),
            topP: z.number().gt(0).max(1).optional(),
            seed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).optional(),
          })
          .strict()
          .optional(),
      })
      .strict()
      .superRefine((model, context) => {
        if (model.maxOutputTokens >= model.contextWindow)
          context.addIssue({ code: z.ZodIssueCode.custom, path: ["maxOutputTokens"], message: "Must be less than contextWindow" });
        const names = [model.modelEnv, model.apiKeyEnv, model.baseUrlEnv];
        if (new Set(names).size !== names.length)
          context.addIssue({ code: z.ZodIssueCode.custom, message: "Model environment variable names must be distinct" });
      }),
    host: z
      .object({
        systemPrompt: z.string().min(1).max(32_000),
      })
      .strict(),
    seed: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER).default(1),
    budget: z
      .object({
        maxModelCalls: z.number().int().positive().max(1_000),
      })
      .strict(),
    cases: z.array(caseSchema).min(1).max(200),
  })
  .strict()
  .superRefine((suite, context) => {
    const ids = suite.cases.map((testCase) => testCase.caseId);
    if (new Set(ids).size !== ids.length)
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["cases"], message: "Case IDs must be unique" });
    const resources = suite.skill.resources.map((resource) => resource.path);
    if (new Set(resources).size !== resources.length)
      context.addIssue({ code: z.ZodIssueCode.custom, path: ["skill", "resources"], message: "Resource paths must be unique" });
  });

export type SkillEvaluationSuite = z.infer<typeof skillEvaluationSuiteSchema>;
export type SkillEvaluationCase = SkillEvaluationSuite["cases"][number];
export type SkillEvaluationCheck = SkillEvaluationCase["checks"][number];

