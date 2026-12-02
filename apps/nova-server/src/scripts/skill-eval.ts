#!/usr/bin/env node
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { config as loadDotenv } from "dotenv";
import { workspaceRoot } from "../paths.js";
import { SKILL_CONTEXT_BUDGET_CHARACTERS } from "../modules/skills/skill-definition.js";
import { evaluateSkillStatic } from "../modules/skills/evaluation/eval-static.js";
import type { EvaluationMode } from "../modules/skills/evaluation/eval-report.js";
import { runSkillEvaluation } from "../modules/skills/evaluation/eval-report.js";
import { readEvaluationModelConfig, readEvaluationSuite } from "../modules/skills/evaluation/eval-snapshot.js";

type Options = {
  suitePath: string;
  mode: EvaluationMode;
  repeats: number;
  check: boolean;
  help: boolean;
  repeatsProvided: boolean;
};

function parseArgs(args: readonly string[]): Options {
  let suitePath: string | undefined;
  let mode: EvaluationMode = "static";
  let repeats = 1;
  let check = false;
  let help = false;
  let modeProvided = false;
  let repeatsProvided = false;
  for (let index = 0; index < args.length; index++) {
    const argument = args[index]!;
    if (argument === "--suite") {
      const value = args[++index];
      if (!value) throw new Error("--suite requires a path");
      suitePath = resolve(process.cwd(), value);
    } else if (argument === "--mode") {
      const value = args[++index];
      if (value !== "static" && value !== "dynamic" && value !== "compare") throw new Error("--mode must be static, dynamic, or compare");
      mode = value;
      modeProvided = true;
    } else if (argument === "--repeats") {
      const value = Number(args[++index]);
      if (!Number.isSafeInteger(value) || value < 1 || value > 20) throw new Error("--repeats must be between 1 and 20");
      repeats = value;
      repeatsProvided = true;
    } else if (argument === "--check") check = true;
    else if (argument === "--help" || argument === "-h") help = true;
    else throw new Error(`Unknown option: ${argument}`);
  }
  if (!help && !suitePath) throw new Error("--suite is required");
  if (check && (modeProvided || repeatsProvided)) throw new Error("--check cannot be combined with --mode or --repeats");
  if (mode === "static" && repeatsProvided) throw new Error("--repeats applies only to dynamic or compare mode");
  if (mode === "compare" && !repeatsProvided) repeats = 3;
  return { suitePath: suitePath ?? "", mode, repeats, check, help, repeatsProvided };
}

function helpText(): string {
  return [
    "Usage: pnpm --filter @nova/nova-server exec tsx src/scripts/skill-eval.ts --suite <suite.json> [options]",
    "",
    "Options:",
    "  --check                   Validate suite, frozen inputs, local model config, and Harness build; no model request",
    "  --mode static             Deterministic skill checks only (default)",
    "  --mode dynamic            Run each case with the target skill through Harness",
    "  --mode compare            Run paired baseline / with-skill cases (default 3 repeats)",
    "  --repeats N               Repetitions for dynamic or compare (1-20)",
    "  --help                    Show this help",
    "",
    "Model settings come from the named environment variables in the suite; the workspace .env is loaded when present.",
  ].join("\n");
}

const harnessArtifacts = [
  "packages/harness/dist/index.js",
  "packages/model-provider/dist/index.js",
  "packages/harness/dist/plugins/context/index.js",
  "packages/harness/dist/plugins/session-memory/index.js",
  "packages/harness/dist/plugins/tools/index.js",
  "packages/harness/dist/plugins/basic-loop/index.js",
  "packages/harness/dist/plugins/skills/index.js",
] as const;

function verifyHarnessBuild(): void {
  const missing = harnessArtifacts.filter((path) => !existsSync(resolve(workspaceRoot, path)));
  if (missing.length > 0)
    throw new Error(`Harness build is missing; run pnpm --filter @nnova/harness build && pnpm --filter @nova/model-provider build (missing ${missing.join(", ")})`);
}

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(helpText());
    return;
  }
  loadDotenv({ path: resolve(workspaceRoot, ".env"), override: false });
  const { suite, snapshot } = await readEvaluationSuite(options.suitePath);
  const dynamic = options.check || options.mode === "dynamic" || options.mode === "compare";
  const model = dynamic ? readEvaluationModelConfig(suite, process.env) : undefined;
  const staticFindings = evaluateSkillStatic(suite, { content: snapshot.content, resources: snapshot.resources });
  const staticErrors = staticFindings.filter((finding) => finding.severity === "error");
  if (dynamic && snapshot.resources.size > 0)
    throw new Error("Harness text evaluation does not materialize skill resources yet");
  if (dynamic && snapshot.content.length > SKILL_CONTEXT_BUDGET_CHARACTERS)
    throw new Error(`Skill snapshot exceeds Harness skill context limit (${SKILL_CONTEXT_BUDGET_CHARACTERS} characters)`);
  const messagesPerRepeat = suite.cases.reduce((total, testCase) => total + testCase.messages.length, 0);
  let plannedModelCalls = 0;
  if (options.check) plannedModelCalls = messagesPerRepeat * 3 * 2;
  else if (options.mode === "compare") plannedModelCalls = messagesPerRepeat * options.repeats * 2;
  else if (options.mode === "dynamic") plannedModelCalls = messagesPerRepeat * options.repeats;
  if (plannedModelCalls > suite.budget.maxModelCalls)
    throw new Error(`Planned ${plannedModelCalls} model calls exceeds budget.maxModelCalls (${suite.budget.maxModelCalls})`);
  if (dynamic) verifyHarnessBuild();
  if (options.check) {
    if (staticErrors.length > 0)
      throw new Error(
        `Skill snapshot has static errors: ${staticErrors.map((finding) => `${finding.ruleId}${finding.line ? `:${finding.line}` : ""}`).join(", ")}`,
      );
    console.log(
      JSON.stringify(
        {
          status: "ready",
          suiteId: suite.suiteId,
          cases: suite.cases.length,
          skillSha256: snapshot.sha256,
          resourceCount: snapshot.resources.size,
          staticWarnings: staticFindings.filter((finding) => finding.severity === "warning").length,
          model: model ? { model: model.model, endpointHost: model.endpointHost } : null,
          plannedModelCalls,
          budgetModelCalls: suite.budget.maxModelCalls,
          modelRequested: false,
        },
        null,
        2,
      ),
    );
    return;
  }
  const outcome = await runSkillEvaluation(suite, snapshot, {
    mode: options.mode,
    repeats: options.repeats,
    suitePath: options.suitePath,
    ...(model ? { model } : {}),
  });
  console.log(`Evaluation complete: ${outcome.outputDirectory}`);
  if (options.mode === "static" && outcome.staticErrorCount > 0) process.exitCode = 1;
}

try {
  await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : "Skill evaluation failed");
  process.exitCode = 1;
}

