import assert from "node:assert/strict";
import test from "node:test";
import { parseTaskPlanMarkdown, taskPlanToMarkdown, type SpecTask } from "../src/spec.js";

const tasks: SpecTask[] = [
  {
    key: "T-01",
    title: "编辑资料",
    objective: "保存后能读取新昵称。\n\n- 失败时保留输入。",
    designRef: "实现方案 / 资料编辑",
    dependsOn: [],
    checks: [
      {
        key: "C-01",
        label: "保存结果可读取",
        criterionIds: ["AC-01"],
        method: {
          kind: "command",
          command: "pnpm",
          args: ["--filter", "package with spaces", "", "a\\b", 'say "hello"'],
          cwd: "apps/server with spaces",
        },
      },
      { key: "C-02", label: "错误反馈清楚", criterionIds: ["AC-02"], method: { kind: "manual" } },
    ],
  },
  {
    key: "T-02",
    title: "验证结果",
    objective: "打开页面检查。",
    dependsOn: ["T-01"],
    checks: [{ key: "C-01", label: "人工检查", criterionIds: [], method: { kind: "manual" } }],
  },
];

test("task Markdown round trips command arguments, optional fields, objectives and dependencies", () => {
  const markdown = taskPlanToMarkdown(tasks);
  assert.deepEqual(parseTaskPlanMarkdown(markdown), { tasks, issues: [] });
  assert.deepEqual(parseTaskPlanMarkdown(markdown.replaceAll("\n", "\r\n")), { tasks, issues: [] });
  assert.deepEqual(parseTaskPlanMarkdown("# Tasks\n"), { tasks: [], issues: [] });
  assert.deepEqual(parseTaskPlanMarkdown(""), { tasks: [], issues: [] });
  assert.deepEqual(parseTaskPlanMarkdown(taskPlanToMarkdown([])), { tasks: [], issues: [] });
});

test("reserved headings and quoted multiline fields are preserved inside objectives and fields", () => {
  for (const objective of [
    "## T-99 示例\n\n### Checks\n\n```js\nhello\n```",
    "~~~objective\n原样代码\n~~~",
    "# 标题\n\n#### C-99 不属于检查",
    "```js\nunclosed code",
    "<script>unclosed html",
  ]) {
    const plan = [
      {
        ...tasks[0]!,
        objective,
        title: "多行\n标题",
        designRef: '"引用"',
        checks: [{ key: "C-01", label: "说明 ###", criterionIds: [], method: { kind: "manual" as const } }],
      },
    ];
    assert.deepEqual(parseTaskPlanMarkdown(taskPlanToMarkdown(plan)), { tasks: plan, issues: [] });
  }
});

test("Markdown AST keeps fenced task examples inside the objective instead of creating tasks", () => {
  const markdown = taskPlanToMarkdown(tasks).replace(
    "保存后能读取新昵称。",
    "示例：\n\n~~~md\n## T-99 示例\n### Checks\n~~~",
  );
  const parsed = parseTaskPlanMarkdown(markdown);
  assert.equal(parsed.issues.length, 0);
  assert.equal(parsed.tasks.length, 2);
  assert.match(parsed.tasks[0]!.objective, /## T-99/);
});

test("invalid fields and duplicate identifiers report source lines and never silently discard content", () => {
  const markdown = taskPlanToMarkdown(tasks);
  const badLine = markdown.split("\n").findIndex((line) => line.startsWith("- Args:")) + 1;
  for (const args of ["not json", "[1]", "{}"]) {
    const parsed = parseTaskPlanMarkdown(markdown.replace(/- Args:.*/, "- Args: " + args));
    assert.ok(parsed.issues.length);
    assert.ok(parsed.issues.some((issue) => issue.line === badLine || issue.message.startsWith("参数")));
  }
  for (const invalid of [
    markdown.replace("- Method: manual", "- Method: magic"),
    markdown.replace("- Method: manual", "- Method: manual\n- Command: pnpm"),
    markdown.replace("- Depends on: None", "- Status: passed"),
    markdown.replace("- Depends on: None", "- Depends on: None\n- Depends on: T-02"),
    markdown.replace("#### C-02", "#### C-01"),
    markdown.replace("## T-02", "## T-01"),
    markdown.replace("### Checks", "### Checks\n\nmalformed content"),
    markdown.replace("### Checks", "### Checks\n\n### Checks"),
    markdown.replace("- Design ref: 实现方案 / 资料编辑", "- Design ref: 实现方案\n  unrecognized continuation"),
  ])
    assert.ok(parseTaskPlanMarkdown(invalid).issues.length, invalid);
});
