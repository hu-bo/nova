import { parser } from "@lezer/markdown";
import { taskPlanSchema, type SpecTask } from "./spec-task-plan.js";

type MarkdownNode = ReturnType<typeof parser.parse>["topNode"];
export type TaskMarkdownIssue = { line: number; message: string };
type CheckDraft = {
  value: Record<string, unknown>;
  method: Record<string, unknown>;
  from: number;
  fields: Map<string, number>;
};
type TaskDraft = {
  value: Record<string, unknown>;
  checks: CheckDraft[];
  from: number;
  fields: Map<string, number>;
  sections: Set<string>;
};

// JSON quoting is only needed for values that cannot occupy one Markdown line.
function inline(value: string) {
  return /[\r\n]|[ \t]+#+[ \t]*$/.test(value) || value.startsWith('"') ? JSON.stringify(value) : value;
}

export function taskPlanToMarkdown(tasks: readonly SpecTask[]): string {
  return [
    "# Tasks",
    "",
    ...tasks.flatMap((task) => {
      let objective = task.objective;
      // Reserved headings inside an existing objective must never create another task.
      const end = parser.parse(objective + "\n\n### Checks").topNode.lastChild;
      if (
        /^ {0,3}#{1,3}(?:\s|$)/m.test(objective) ||
        /^ {0,3}(?:`{3,}|~{3,})objective[ \t]*$/m.test(objective) ||
        end?.name !== "ATXHeading3" ||
        end.from !== objective.length + 2
      ) {
        const runs = objective.match(/`+/g) ?? [];
        const fence = "`".repeat(Math.max(3, ...runs.map((run) => run.length + 1)));
        objective = `${fence}objective\n${objective}\n${fence}`;
      }
      return [
        `## ${task.key} ${inline(task.title)}`,
        "",
        ...(task.designRef === undefined ? [] : [`- Design ref: ${inline(task.designRef)}`]),
        `- Depends on: ${task.dependsOn.join(", ") || "None"}`,
        "",
        "### Objective",
        "",
        objective,
        "",
        "### Checks",
        "",
        ...task.checks.flatMap((check) => [
          `#### ${check.key} ${inline(check.label)}`,
          `- Covers: ${check.criterionIds.join(", ") || "None"}`,
          `- Method: ${check.method.kind}`,
          ...(check.method.kind === "command"
            ? [
                `- Command: ${inline(check.method.command)}`,
                `- Args: ${JSON.stringify(check.method.args)}`,
                ...(check.method.cwd === undefined ? [] : [`- Cwd: ${inline(check.method.cwd)}`]),
              ]
            : []),
          "",
        ]),
      ];
    }),
  ].join("\n");
}

export function parseTaskPlanMarkdown(source: string): { tasks: SpecTask[]; issues: TaskMarkdownIssue[] } {
  const markdown = source.replace(/\r\n?/g, "\n");
  const tasks: TaskDraft[] = [];
  const issues: TaskMarkdownIssue[] = [];
  const lineStarts = [0];
  for (let i = 0; i < markdown.length; i++) if (markdown[i] === "\n") lineStarts.push(i + 1);
  function issue(from: number, message: string) {
    let low = 0,
      high = lineStarts.length;
    while (low + 1 < high) {
      const middle = Math.floor((low + high) / 2);
      if (lineStarts[middle]! <= from) low = middle;
      else high = middle;
    }
    issues.push({ line: low + 1, message });
  }
  function text(value: string, from: number): string {
    if (!value.startsWith('"')) return value;
    try {
      const decoded: unknown = JSON.parse(value);
      if (typeof decoded === "string") return decoded;
    } catch {
      /* Report malformed quoted fields alongside the other parse errors. */
    }
    issue(from, "带引号的字段必须是有效的 JSON 字符串。");
    return value;
  }
  const ids = (value: string) => (value === "None" || !value ? [] : value.split(",").map((item) => item.trim()));
  let task: TaskDraft | undefined;
  let check: CheckDraft | undefined;
  let section: "meta" | "objective" | "checks" = "meta";
  let objectiveFrom: number | undefined;
  let objectiveNodes: MarkdownNode[] = [];
  function finishObjective(to: number) {
    if (!task || objectiveFrom === undefined) return;
    let value = markdown.slice(objectiveFrom, to).trim();
    const node = objectiveNodes[0];
    const info = node?.getChild("CodeInfo");
    if (
      objectiveNodes.length === 1 &&
      node?.name === "FencedCode" &&
      info &&
      markdown.slice(info.from, info.to) === "objective"
    ) {
      const code = node.getChild("CodeText");
      value = code ? markdown.slice(code.from, code.to) : "";
    }
    task.value.objective = value;
    objectiveFrom = undefined;
    objectiveNodes = [];
  }
  function field(node: MarkdownNode) {
    const raw = markdown.slice(node.from, node.to);
    const match = /^- (Design ref|Depends on|Covers|Method|Command|Args|Cwd):[ \t]*(.*)$/.exec(raw);
    if (!match || !task) {
      issue(node.from, "无法识别此行，请使用格式说明中的字段。");
      return;
    }
    const name = match[1]!,
      value = match[2]!;
    const target = section === "checks" ? check : task;
    if (!target) {
      issue(node.from, "请先添加 #### C-01 检查说明。");
      return;
    }
    if (target.fields.has(name)) issue(node.from, `${name} 字段重复。`);
    target.fields.set(name, node.from);
    if (section === "meta" && name === "Design ref") {
      task.value.designRef = text(value, node.from);
      return;
    }
    if (section === "meta" && name === "Depends on") {
      task.value.dependsOn = ids(value);
      return;
    }
    if (section === "checks" && check) {
      if (name === "Covers") {
        check.value.criterionIds = ids(value);
        return;
      }
      if (name === "Method") {
        check.method.kind = value;
        return;
      }
      if (name === "Command") {
        check.method.command = text(value, node.from);
        return;
      }
      if (name === "Cwd") {
        check.method.cwd = text(value, node.from);
        return;
      }
      if (name === "Args") {
        try {
          check.method.args = JSON.parse(value);
        } catch {
          issue(node.from, 'Args 需要字符串数组，例如 ["--filter", "my package"]。');
        }
        return;
      }
    }
    issue(node.from, `${name} 出现在错误的位置。`);
  }
  const document = parser.parse(markdown).topNode;
  for (let node = document.firstChild; node; node = node.nextSibling) {
    const heading = /^ATXHeading([1-4])$/.exec(node.name);
    const title = markdown
      .slice(node.from, node.to)
      .replace(/^#+[ \t]*/, "")
      .replace(/[ \t]+#+[ \t]*$/, "")
      .trim();
    if (heading?.[1] === "2") {
      finishObjective(node.from);
      const match = /^(T-\d{2,})\s+(.+)$/.exec(title);
      if (!match) {
        issue(node.from, "任务标题应为 ## T-01 任务名称。");
        task = undefined;
        continue;
      }
      task = {
        value: { key: match[1], title: text(match[2]!, node.from), dependsOn: [], checks: [] },
        checks: [],
        from: node.from,
        fields: new Map(),
        sections: new Set(),
      };
      tasks.push(task);
      check = undefined;
      section = "meta";
      continue;
    }
    if (heading?.[1] === "3" && task && (title === "Objective" || title === "Checks")) {
      finishObjective(node.from);
      if (task.sections.has(title)) issue(node.from, `${title} 章节重复。`);
      task.sections.add(title);
      section = title === "Objective" ? "objective" : "checks";
      check = undefined;
      if (section === "objective") objectiveFrom = node.to;
      continue;
    }
    if (section === "objective" && task) {
      objectiveNodes.push(node);
      continue;
    }
    if (heading?.[1] === "1" && title === "Tasks" && !tasks.length) continue;
    if (!task) {
      issue(node.from, "请以 ## T-01 任务名称开始任务。");
      continue;
    }
    if (heading?.[1] === "4" && section === "checks") {
      const match = /^([A-Z][A-Z0-9_-]{0,31})\s+(.+)$/.exec(title);
      if (!match) {
        issue(node.from, "检查标题应为 #### C-01 检查说明。");
        check = undefined;
        continue;
      }
      check = {
        value: { key: match[1], label: text(match[2]!, node.from), criterionIds: [] },
        method: {},
        from: node.from,
        fields: new Map(),
      };
      task.checks.push(check);
      continue;
    }
    if (node.name === "BulletList") {
      for (let item = node.firstChild; item; item = item.nextSibling) if (item.name === "ListItem") field(item);
    } else issue(node.from, "无法识别此内容，请参考 Markdown 格式说明。");
  }
  finishObjective(markdown.length);
  const result = taskPlanSchema.safeParse(
    tasks.map((item) => ({
      ...item.value,
      checks: item.checks.map((entry) => ({ ...entry.value, method: entry.method })),
    })),
  );
  if (!result.success) {
    for (const error of result.error.issues) {
      const taskIndex = error.path[0],
        checkIndex = error.path[2];
      const item = typeof taskIndex === "number" ? tasks[taskIndex] : undefined;
      const entry = error.path[1] === "checks" && typeof checkIndex === "number" ? item?.checks[checkIndex] : undefined;
      const names: Record<string, string> = {
        key: "编号",
        title: "任务标题",
        objective: "任务目标",
        designRef: "设计引用",
        dependsOn: "依赖任务",
        checks: "验收检查",
        criterionIds: "验收编号",
        label: "检查说明",
        method: "验证方式",
        kind: "验证方式",
        command: "命令",
        args: "参数",
        cwd: "工作目录",
      };
      const path = error.path.filter((part): part is string => typeof part === "string");
      const name = names[path.at(-1) ?? ""] ?? "任务计划";
      let reason = "格式或类型不正确，请参考格式说明。";
      if (error.code === "too_small") reason = "不能为空，或检查数量不足。";
      if (error.code === "too_big") reason = `超过上限 ${error.maximum}。`;
      const fieldNames: Record<string, string> = {
        designRef: "Design ref",
        dependsOn: "Depends on",
        criterionIds: "Covers",
        kind: "Method",
        command: "Command",
        args: "Args",
        cwd: "Cwd",
      };
      const fieldName = fieldNames[path.at(-1) ?? ""];
      const from = fieldName ? (entry ?? item)?.fields.get(fieldName) : undefined;
      issue(from ?? entry?.from ?? item?.from ?? 0, `${name}${reason}`);
    }
    return { tasks: [], issues };
  }
  const seen = new Set<string>();
  for (const [index, item] of result.data.entries()) {
    if (seen.has(item.key)) issue(tasks[index]!.from, `${item.key} 任务编号重复。`);
    seen.add(item.key);
    const checks = new Set<string>();
    for (const [checkIndex, entry] of item.checks.entries()) {
      if (checks.has(entry.key))
        issue(tasks[index]!.checks[checkIndex]!.from, `${item.key}/${entry.key} 检查编号重复。`);
      checks.add(entry.key);
    }
  }
  return { tasks: result.data, issues };
}
