import { execFileSync } from "node:child_process";
import { appendFile, mkdir, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { relative, resolve } from "node:path";
import { workspaceRoot } from "../../../paths.js";
import type { SkillEvaluationSuite } from "./eval.schema.js";
import { executeHarnessCase, type EvaluationGroup, type EvaluationRun } from "./eval-harness.js";
import { evaluateSkillStatic, type StaticFinding } from "./eval-static.js";
import { sha256, type FrozenSkillSnapshot, type SkillEvaluationModelConfig } from "./eval-snapshot.js";

export type EvaluationMode = "static" | "dynamic" | "compare";

export type EvaluationOptions = {
  mode: EvaluationMode;
  repeats: number;
  suitePath: string;
  model?: SkillEvaluationModelConfig;
};

type Manifest = {
  schemaVersion: 1;
  evaluationId: string;
  status: "running" | "complete";
  mode: EvaluationMode;
  suiteId: string;
  suitePath: string;
  suiteSha256: string;
  skill: { runtimeId: string; version: string; sha256: string; byteLength: number; resources: Record<string, { sha256: string; byteLength: number }> };
  model: {
    provider: "openai-chat";
    configurationVersion: string | null;
    model: string;
    endpointHost: string;
    endpointSha256: string;
    contextWindow: number;
    maxOutputTokens: number;
    reasoningEffort: string;
    sampling: NonNullable<SkillEvaluationSuite["model"]["sampling"]> | null;
  } | null;
  seed: number;
  host: {
    systemPromptSha256: string;
    codeRevision: string | null;
    workingTreeDiffSha256: string | null;
    changedFiles: number;
    changedLines: number;
    untrackedFiles: number;
  };
  plannedRuns: number;
  completedRuns: number;
  createdAt: string;
  completedAt: string | null;
};

function hostSnapshot(systemPrompt: string): Manifest["host"] {
  try {
    const codeRevision = execFileSync("git", ["rev-parse", "HEAD"], { cwd: workspaceRoot, encoding: "utf8" }).trim();
    const diffSummary = execFileSync("git", ["diff", "--numstat", "HEAD", "--"], { cwd: workspaceRoot, encoding: "utf8" });
    const diff = execFileSync("git", ["diff", "--binary", "HEAD", "--"], {
      cwd: workspaceRoot,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    });
    const status = execFileSync("git", ["status", "--porcelain", "--untracked-files=all"], { cwd: workspaceRoot, encoding: "utf8" });
    let changedLines = 0;
    let changedFiles = 0;
    let untrackedFiles = 0;
    for (const line of diffSummary.split(/\r?\n/u)) {
      if (!line) continue;
      const [added, removed] = line.split("\t");
      if (added !== "-") changedLines += Number(added) || 0;
      if (removed !== "-") changedLines += Number(removed) || 0;
    }
    for (const line of status.split(/\r?\n/u)) {
      if (!line) continue;
      changedFiles += 1;
      if (line.startsWith("??")) untrackedFiles += 1;
    }
    return {
      systemPromptSha256: sha256(systemPrompt),
      codeRevision,
      workingTreeDiffSha256: sha256(`${diff}\n${status}`),
      changedFiles,
      changedLines,
      untrackedFiles,
    };
  } catch {
    return {
      systemPromptSha256: sha256(systemPrompt),
      codeRevision: null,
      workingTreeDiffSha256: null,
      changedFiles: 0,
      changedLines: 0,
      untrackedFiles: 0,
    };
  }
}

function requiredCheckOutcome(run: EvaluationRun | undefined): boolean | null {
  if (!run || run.status !== "succeeded") return null;
  const required = run.checks.filter((check) => check.required);
  if (required.length === 0) return null;
  return required.every((check) => check.passed);
}

function pairSummary(runs: readonly EvaluationRun[]) {
  const keys = new Map(runs.map((run) => [`${run.caseId}\u0000${run.repeat}`, { caseId: run.caseId, repeat: run.repeat }]));
  const pairs = [...keys.values()].map(({ caseId, repeat }) => {
    const baseline = runs.find((run) => run.caseId === caseId && run.repeat === repeat && run.group === "baseline");
    const withSkill = runs.find((run) => run.caseId === caseId && run.repeat === repeat && run.group === "with_skill");
    const before = requiredCheckOutcome(baseline);
    const after = requiredCheckOutcome(withSkill);
    let change: "improved" | "regressed" | "same" | "unknown" = "unknown";
    if (before !== null && after !== null) {
      if (before === after) change = "same";
      else if (after) change = "improved";
      else change = "regressed";
    }
    return {
      caseId,
      repeat,
      baselineStatus: baseline?.status ?? "missing",
      withSkillStatus: withSkill?.status ?? "missing",
      baselineRequiredChecksPassed: before,
      withSkillRequiredChecksPassed: after,
      change,
    };
  });
  return {
    planned: pairs.length,
    measured: pairs.filter((pair) => pair.change !== "unknown").length,
    improved: pairs.filter((pair) => pair.change === "improved").length,
    regressed: pairs.filter((pair) => pair.change === "regressed").length,
    same: pairs.filter((pair) => pair.change === "same").length,
    unknown: pairs.filter((pair) => pair.change === "unknown").length,
    pairs,
  };
}

function escapeCell(value: string): string {
  return value.replaceAll("|", "\\|").replaceAll("\n", " ");
}

function pairedCheckStatus(passed: boolean | null, executionStatus: string): string {
  if (passed === null) return executionStatus;
  return passed ? "checks pass" : "checks fail";
}

function reportMarkdown(input: {
  manifest: Manifest;
  findings: readonly StaticFinding[];
  runs: readonly EvaluationRun[];
  suite: SkillEvaluationSuite;
}): string {
  const { manifest, findings, runs, suite } = input;
  const successful = runs.filter((run) => run.status === "succeeded").length;
  const failed = runs.length - successful;
  const inputTokens = runs.reduce<number | null>((total, run) => {
    if (total === null || run.inputTokens === null) return null;
    return total + run.inputTokens;
  }, 0);
  const outputTokens = runs.reduce<number | null>((total, run) => {
    if (total === null || run.outputTokens === null) return null;
    return total + run.outputTokens;
  }, 0);
  const pairs = manifest.mode === "compare" ? pairSummary(runs) : undefined;
  const lines = [
    `# Skill evaluation: ${suite.suiteId}`,
    "",
    `- Evaluation: \`${manifest.evaluationId}\``,
    `- Mode: \`${manifest.mode}\``,
    `- Comparison order seed: ${manifest.seed}`,
    `- Skill: \`${suite.skill.runtimeId}@${suite.skill.version}\``,
    `- Snapshot SHA-256: \`${manifest.skill.sha256}\``,
    `- Host: ${manifest.host.codeRevision ?? "unknown revision"}; ${manifest.host.changedFiles} changed files (${manifest.host.untrackedFiles} untracked), ${manifest.host.changedLines} tracked changed lines`,
    `- Model: \`${manifest.model?.model ?? "not used"}\` (${manifest.model?.endpointHost ?? ""})`,
    `- Harness runs: ${runs.length}/${manifest.plannedRuns} (${successful} succeeded, ${failed} failed)`,
    `- Token usage: input ${runs.length ? inputTokens ?? "unknown" : "not collected"}, output ${runs.length ? outputTokens ?? "unknown" : "not collected"}; cost not collected`,
    ...(manifest.model
      ? [
          `- Model settings: context ${manifest.model.contextWindow}, output ${manifest.model.maxOutputTokens}, reasoning ${manifest.model.reasoningEffort}, sampling ${JSON.stringify(manifest.model.sampling)}`,
          `- Model configuration version: ${manifest.model.configurationVersion ?? "not supplied"}`,
        ]
      : []),
    `- Semantic review: not run; cases below require author review against their expectations`,
    "",
    "## Static findings",
    "",
  ];
  if (findings.length === 0) lines.push("No deterministic rule findings.");
  else {
    lines.push("| Severity | Rule | Line | Finding | Evidence |", "| --- | --- | ---: | --- | --- |");
    for (const finding of findings)
      lines.push(
        `| ${finding.severity} | ${escapeCell(finding.ruleId)} | ${finding.line ?? "-"} | ${escapeCell(finding.message)} | ${escapeCell(finding.evidence ?? "-")} |`,
      );
  }
  if (pairs) {
    lines.push(
      "",
      "## Paired comparison",
      "",
      `Measured ${pairs.measured}/${pairs.planned}; improved ${pairs.improved}, regressed ${pairs.regressed}, same ${pairs.same}, unknown ${pairs.unknown}. These are deterministic required-check outcomes, not a semantic quality score.`,
      "",
      "| Case | Repeat | Baseline | With skill | Change |",
      "| --- | ---: | --- | --- | --- |",
    );
    for (const pair of pairs.pairs)
      lines.push(
        `| ${escapeCell(pair.caseId)} | ${pair.repeat} | ${pairedCheckStatus(pair.baselineRequiredChecksPassed, pair.baselineStatus)} | ${pairedCheckStatus(pair.withSkillRequiredChecksPassed, pair.withSkillStatus)} | ${pair.change} |`,
      );
  }
  lines.push("", "## Cases for author review", "");
  for (const testCase of suite.cases) {
    lines.push(`### ${testCase.caseId} (${testCase.partition})`, "");
    for (const expectation of testCase.expectations) lines.push(`- Expected behavior: ${expectation}`);
    const caseRuns = runs.filter((run) => run.caseId === testCase.caseId);
    for (const run of caseRuns) {
      lines.push(`- Run ${run.repeat}, ${run.group}: ${run.status}${run.errorCode ? ` (${run.errorCode})` : ""}`);
      for (const message of run.transcript.filter((item) => item.role === "assistant"))
        lines.push("", `  ${message.text.replaceAll("\n", "\n  ")}`);
      for (const check of run.checks) lines.push(`- Check \`${check.id}\`: ${check.passed ? "pass" : "fail"}${check.required ? " (required)" : " (informational)"}`);
    }
    lines.push("");
  }
  lines.push("## Limits", "", "This report uses one local Harness model configuration and the frozen text snapshot. No tools, Nova Run API, runner, semantic grader, price table, or cost estimate was used.", "");
  return lines.join("\n");
}

async function writeAtomic(path: string, content: string): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, content, "utf8");
  await rename(temporary, path);
}

function outputId(suiteId: string): string {
  const timestamp = new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
  return `${suiteId}-${timestamp}-${randomUUID().slice(0, 8)}`;
}

function plannedRuns(mode: EvaluationMode, repeats: number, suite: SkillEvaluationSuite): number {
  if (mode === "static") return 0;
  const groups = mode === "compare" ? 2 : 1;
  return suite.cases.length * repeats * groups;
}

function groupsFor(mode: EvaluationMode, seed: number, caseId: string, repeat: number): readonly EvaluationGroup[] {
  if (mode !== "compare") return ["with_skill"];
  const firstGroup = Number.parseInt(sha256(`${seed}:${caseId}:${repeat}`).slice(0, 8), 16) % 2 === 0
    ? "baseline"
    : "with_skill";
  return firstGroup === "baseline" ? ["baseline", "with_skill"] : ["with_skill", "baseline"];
}

export async function runSkillEvaluation(
  suite: SkillEvaluationSuite,
  snapshot: FrozenSkillSnapshot,
  options: EvaluationOptions,
): Promise<{ outputDirectory: string; staticErrorCount: number }> {
  if (options.mode === "dynamic" || options.mode === "compare") {
    if (snapshot.resources.size > 0) throw new Error("Harness text evaluation does not materialize skill resources yet");
    if (!options.model) throw new Error("Dynamic evaluation requires local model configuration");
  }
  const evaluationId = outputId(suite.suiteId);
  const outputDirectory = resolve(workspaceRoot, "output", "skill-evals", evaluationId);
  await mkdir(outputDirectory, { recursive: true });
  const runLogPath = resolve(outputDirectory, "runs.jsonl");
  await writeFile(runLogPath, "", "utf8");

  const expectedRunCount = plannedRuns(options.mode, options.repeats, suite);
  const suiteSha256 = sha256(JSON.stringify(suite));
  const resources = Object.fromEntries(
    [...snapshot.resources.entries()].map(([path, resource]) => [path, { sha256: resource.sha256, byteLength: resource.byteLength }]),
  );
  let manifest: Manifest = {
    schemaVersion: 1,
    evaluationId,
    status: "running",
    mode: options.mode,
    suiteId: suite.suiteId,
    suitePath: relative(workspaceRoot, resolve(options.suitePath)).replaceAll("\\", "/"),
    suiteSha256,
    skill: {
      runtimeId: suite.skill.runtimeId,
      version: suite.skill.version,
      sha256: snapshot.sha256,
      byteLength: snapshot.byteLength,
      resources,
    },
    model: options.model
      ? {
          provider: "openai-chat",
          configurationVersion: suite.model.configurationVersion ?? null,
          model: options.model.model,
          endpointHost: options.model.endpointHost,
          endpointSha256: sha256(options.model.baseURL),
          contextWindow: suite.model.contextWindow,
          maxOutputTokens: suite.model.maxOutputTokens,
          reasoningEffort: suite.model.reasoningEffort ?? "provider-default",
          sampling: suite.model.sampling ?? null,
        }
      : null,
    seed: suite.seed,
    host: hostSnapshot(suite.host.systemPrompt),
    plannedRuns: expectedRunCount,
    completedRuns: 0,
    createdAt: new Date().toISOString(),
    completedAt: null,
  };
  const manifestPath = resolve(outputDirectory, "manifest.json");
  await writeAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const findings = evaluateSkillStatic(suite, { content: snapshot.content, resources: snapshot.resources });
  const runs: EvaluationRun[] = [];

  if (options.mode !== "static") {
    for (let repeat = 1; repeat <= options.repeats; repeat++) {
      for (const testCase of suite.cases) {
        for (const group of groupsFor(options.mode, suite.seed, testCase.caseId, repeat)) {
          const run = await executeHarnessCase({
            suite,
            model: options.model!,
            skillContent: snapshot.content,
            testCase,
            group,
            repeat,
            evaluationId,
            snapshotDigests: {
              suite: suiteSha256,
              skill: snapshot.sha256,
              model: sha256(JSON.stringify(manifest.model)),
              host: sha256(JSON.stringify(manifest.host)),
              caseData: sha256(JSON.stringify({ partition: testCase.partition, tags: testCase.tags, messages: testCase.messages })),
              criteria: sha256(JSON.stringify({ expectations: testCase.expectations, checks: testCase.checks })),
            },
          });
          runs.push(run);
          await appendFile(runLogPath, `${JSON.stringify(run)}\n`, "utf8");
          manifest = { ...manifest, completedRuns: runs.length };
          await writeAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
          console.log(`${run.caseId} repeat=${run.repeat} group=${run.group} status=${run.status}${run.errorCode ? ` error=${run.errorCode}` : ""}`);
        }
      }
    }
  }

  manifest = { ...manifest, status: "complete", completedAt: new Date().toISOString() };
  await writeAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
  const report = {
    schemaVersion: 1,
    evaluationId,
    suiteId: suite.suiteId,
    mode: options.mode,
    manifest,
    staticFindings: findings,
    semanticReview: { status: "not_run", reason: "No semantic grader is configured" },
    runs,
    pairing: options.mode === "compare" ? pairSummary(runs) : null,
  };
  await writeAtomic(resolve(outputDirectory, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
  await writeAtomic(resolve(outputDirectory, "report.md"), reportMarkdown({ manifest, findings, runs, suite }));
  console.log(`Report: ${relative(workspaceRoot, resolve(outputDirectory, "report.md")).replaceAll("\\", "/")}`);
  return { outputDirectory, staticErrorCount: findings.filter((finding) => finding.severity === "error").length };
}

