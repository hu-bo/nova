import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import type { SkillEvaluationCase, SkillEvaluationSuite } from "./eval.schema.js";
import type { SkillEvaluationModelConfig } from "./eval-snapshot.js";
import { evaluateResponseChecks } from "./eval-static.js";

export type EvaluationGroup = "baseline" | "with_skill";

export type EvaluationRun = {
  evaluationId: string;
  runId: string;
  caseId: string;
  repeat: number;
  group: EvaluationGroup;
  sessionId: string;
  startedAt: string;
  durationMs: number;
  status: "succeeded" | "failed";
  errorCode: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  snapshotDigests: {
    suite: string;
    skill: string;
    model: string;
    host: string;
    caseData: string;
    criteria: string;
  };
  transcript: { role: "user" | "assistant"; text: string }[];
  checks: ReturnType<typeof evaluateResponseChecks>;
};

export type DynamicExecutionConfig = {
  suite: SkillEvaluationSuite;
  model: SkillEvaluationModelConfig;
  skillContent: string;
  testCase: SkillEvaluationCase;
  group: EvaluationGroup;
  repeat: number;
  evaluationId: string;
  snapshotDigests: EvaluationRun["snapshotDigests"];
};

function addUsage(total: number | null, value: unknown): number | null {
  if (total === null || typeof value !== "number" || !Number.isFinite(value) || value < 0) return null;
  return total + value;
}

export async function executeHarnessCase(config: DynamicExecutionConfig): Promise<EvaluationRun> {
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const runId = randomUUID();
  const sessionId = `skill-eval-${randomUUID()}`;
  const transcript: EvaluationRun["transcript"] = [];
  let inputTokens: number | null = 0;
  let outputTokens: number | null = 0;
  let finalText = "";

  try {
    const [harness, modelPlugin, contextPlugin, sessionPlugin, toolsPlugin, loopPlugin, skillsPlugin] = await Promise.all([
      import("@nnova/harness"),
      import("@nnova/harness/plugins/model-ai-sdk"),
      import("@nnova/harness/plugins/context"),
      import("@nnova/harness/plugins/session-memory"),
      import("@nnova/harness/plugins/tools"),
      import("@nnova/harness/plugins/basic-loop"),
      import("@nnova/harness/plugins/skills"),
    ]);
    const kernel = await harness.createAgentKernel({
      maxConcurrentRuns: 1,
      defaultTimeoutMs: config.suite.model.timeoutMs,
      configure: async (context) => {
        await context.plugin(
          modelPlugin.aiSdkModelPlugin({
            models: [
              {
                id: "skill-eval",
                protocol: "openai-chat",
                baseURL: config.model.baseURL,
                apiKey: config.model.apiKey,
                model: config.model.model,
                contextWindow: config.suite.model.contextWindow,
                maxOutputTokens: config.suite.model.maxOutputTokens,
              },
            ],
            defaultModel: "skill-eval",
          }, {
            fetch: async (input, init) => {
              if (!init?.body || typeof init.body !== "string") return fetch(input, init);
              const body = JSON.parse(init.body) as Record<string, unknown>;
              if (config.suite.model.reasoningEffort) body.reasoning_effort = config.suite.model.reasoningEffort;
              if (config.suite.model.sampling?.temperature !== undefined) body.temperature = config.suite.model.sampling.temperature;
              if (config.suite.model.sampling?.topP !== undefined) body.top_p = config.suite.model.sampling.topP;
              if (config.suite.model.sampling?.seed !== undefined) body.seed = config.suite.model.sampling.seed;
              return fetch(input, { ...init, body: JSON.stringify(body) });
            },
          }),
        );
        await context.plugin(sessionPlugin.memorySessionPlugin());
        await context.plugin(toolsPlugin.toolRuntimePlugin());
        await context.plugin(
          skillsPlugin.skillsPlugin({
            skills: [
              {
                id: config.suite.skill.runtimeId,
                version: config.suite.skill.version,
                content: config.skillContent,
              },
            ],
            selected: config.group === "with_skill" ? [config.suite.skill.runtimeId] : [],
          }),
        );
        await context.plugin(contextPlugin.contextPlugin());
        await context.plugin(loopPlugin.basicLoopPlugin({ maxSteps: 1, maxToolCalls: 1 }));
      },
    });

    try {
      const agent = await kernel.createAgent({
        sessionId,
        systemPrompt: config.suite.host.systemPrompt,
        tools: [],
        allowedTools: [],
      });
      try {
        for (const message of config.testCase.messages) {
          transcript.push({ role: "user", text: message });
          const result = await agent.send({ text: message, timeoutMs: config.suite.model.timeoutMs });
          inputTokens = addUsage(inputTokens, result.usage.inputTokens);
          outputTokens = addUsage(outputTokens, result.usage.outputTokens);
          if (result.kind !== "completed" || result.status !== "succeeded") {
            const error = result.error?.code;
            throw new Error(typeof error === "string" ? error : "MODEL_REQUEST_FAILED");
          }
          finalText = result.text;
          transcript.push({ role: "assistant", text: result.text });
        }
      } finally {
        await agent.dispose();
      }
    } finally {
      await kernel.dispose();
    }

    return {
      evaluationId: config.evaluationId,
      runId,
      caseId: config.testCase.caseId,
      repeat: config.repeat,
      group: config.group,
      sessionId,
      startedAt,
      durationMs: Math.round(performance.now() - started),
      status: "succeeded",
      errorCode: null,
      inputTokens,
      outputTokens,
      snapshotDigests: config.snapshotDigests,
      transcript,
      checks: evaluateResponseChecks(finalText, config.testCase.checks),
    };
  } catch (error) {
    const errorCode = error instanceof Error && /^[A-Z][A-Z0-9_]{1,79}$/u.test(error.message) ? error.message : "MODEL_REQUEST_FAILED";
    return {
      evaluationId: config.evaluationId,
      runId,
      caseId: config.testCase.caseId,
      repeat: config.repeat,
      group: config.group,
      sessionId,
      startedAt,
      durationMs: Math.round(performance.now() - started),
      status: "failed",
      errorCode,
      inputTokens,
      outputTokens,
      snapshotDigests: config.snapshotDigests,
      transcript,
      checks: [],
    };
  }
}

