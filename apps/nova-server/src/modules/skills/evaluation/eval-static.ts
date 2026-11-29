import { parseSkillMarkdown } from "../skill-definition.js";
import type { SkillEvaluationCheck, SkillEvaluationSuite } from "./eval.schema.js";

export type StaticFinding = {
  ruleId: string;
  severity: "error" | "warning";
  line: number | null;
  message: string;
  evidence: string | null;
};

type FrozenSkill = {
  content: string;
  resources: ReadonlyMap<string, { content: Buffer; sha256: string }>;
};

function lineAt(text: string, index: number): number {
  return text.slice(0, index).split("\n").length;
}

function referencePath(rawTarget: string): string | undefined {
  const target = rawTarget.trim().replace(/^<|>$/g, "").split(/[?#]/u, 1)[0] ?? "";
  if (!target || target.startsWith("#") || /^[a-z][a-z\d+.-]*:/iu.test(target) || target.startsWith("//")) return undefined;
  try {
    return decodeURIComponent(target).replace(/^\.\//u, "");
  } catch {
    return target;
  }
}

function contradictionFindings(content: string): StaticFinding[] {
  const directives = new Map<string, { polarity: "positive" | "negative"; line: number; text: string }>();
  const findings: StaticFinding[] = [];
  const lines = content.split("\n");
  const english = /\b(always|never|must(?:\s+not)?|should(?:\s+not)?|do\s+not|don't)\s+(.+?)[.!?;。！？；]?$/iu;
  const chinese = /(始终|总是|必须|不得|不要|不应|禁止|不能)(.{2,}?)[。！？；]?$/u;

  for (let index = 0; index < lines.length; index++) {
    const text = lines[index]!.trim().replace(/^[-*+]\s+/u, "");
    if (!text) continue;
    const englishMatch = english.exec(text);
    const chineseMatch = englishMatch ? null : chinese.exec(text);
    if (!englishMatch && !chineseMatch) continue;
    const marker = (englishMatch?.[1] ?? chineseMatch?.[1] ?? "").toLowerCase();
    const action = (englishMatch?.[2] ?? chineseMatch?.[2] ?? "").trim().toLocaleLowerCase().replace(/[\s\p{P}]+/gu, " ");
    const negative = /^(never|must\s+not|should\s+not|do\s+not|don't|不得|不要|不应|禁止|不能)$/iu.test(marker);
    const key = `${negative ? "positive" : "negative"}:${action}`;
    const opposite = `${negative ? "negative" : "positive"}:${action}`;
    const prior = directives.get(opposite);
    if (prior) {
      findings.push({
        ruleId: "conflicting_directive",
        severity: "warning",
        line: index + 1,
        message: "A directive appears to conflict with another directive; review both statements in context.",
        evidence: `${prior.line}: ${prior.text}\n${index + 1}: ${text}`,
      });
    }
    if (!directives.has(key)) directives.set(key, { polarity: negative ? "negative" : "positive", line: index + 1, text });
  }
  return findings;
}

export function evaluateSkillStatic(suite: SkillEvaluationSuite, frozen: FrozenSkill): StaticFinding[] {
  const findings: StaticFinding[] = [];
  const parsed = parseSkillMarkdown(frozen.content);
  if (!parsed.ok) {
    for (const issue of parsed.issues) {
      findings.push({
        ruleId: `skill_${issue.code}`,
        severity: "error",
        line: issue.code === "empty_body" ? frozen.content.split("\n").length : 1,
        message: issue.message,
        evidence: null,
      });
    }
  } else if (suite.skill.slug && parsed.definition.slug !== suite.skill.slug) {
    findings.push({
      ruleId: "skill_id_mismatch",
      severity: "error",
      line: 2,
      message: `Frontmatter name '${parsed.definition.slug}' does not match suite slug '${suite.skill.slug}'.`,
      evidence: null,
    });
  }

  for (const match of frozen.content.matchAll(/!?\[[^\]]*\]\(([^)]+)\)/gu)) {
    const path = referencePath(match[1] ?? "");
    if (!path || frozen.resources.has(path)) continue;
    findings.push({
      ruleId: "unfrozen_resource_reference",
      severity: "error",
      line: lineAt(frozen.content, match.index ?? 0),
      message: `Referenced resource '${path}' is not listed in the suite snapshot.`,
      evidence: match[0],
    });
  }

  const headingLines = new Map<string, number>();
  for (const [index, line] of frozen.content.split("\n").entries()) {
    const heading = /^#{1,6}\s+(.+?)\s*#*$/u.exec(line)?.[1]?.trim().toLocaleLowerCase();
    if (!heading) continue;
    const priorLine = headingLines.get(heading);
    if (priorLine !== undefined)
      findings.push({
        ruleId: "duplicate_heading",
        severity: "warning",
        line: index + 1,
        message: `Heading '${heading}' is repeated (first seen on line ${priorLine}).`,
        evidence: line.trim(),
      });
    else headingLines.set(heading, index + 1);
  }

  findings.push(...contradictionFindings(frozen.content));
  return findings;
}

export function evaluateResponseChecks(text: string, checks: readonly SkillEvaluationCheck[]) {
  return checks.map((check) => {
    let matched: boolean;
    if (check.type === "contains" || check.type === "not_contains")
      matched = text.toLocaleLowerCase().includes(check.value.toLocaleLowerCase());
    else matched = new RegExp(check.value, "iu").test(text);
    const passed = check.type === "not_contains" || check.type === "not_matches" ? !matched : matched;
    return { id: check.id, type: check.type, passed, required: check.required, evidence: passed ? null : check.value };
  });
}

