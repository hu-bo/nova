import { PassThrough } from "node:stream";
import type { ReactNode } from "react";
import { renderToPipeableStream, renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  ComposerSkillMenu,
  SKILL_APPLICABILITY_LABELS,
  SKILL_SOURCE_LABELS,
  describeAgentEntry,
  describeProductSkill,
} from "./composer-skill-menu.js";
import {
  BlockView,
  Chat,
  Composer,
  DecisionPrompt,
  MessageList,
  RemoteExplorer,
  TodoPanel,
  UploadCover,
  collectClipboardImages,
  contextUsagePercent,
  matchComposerSkills,
  readClipboardImages,
} from "./index.js";
import type { ChatMessage } from "./types.js";

// Wait for lazy code/Diff viewers; static rendering intentionally only emits their fallback.
function renderLoaded(element: ReactNode): Promise<string> {
  return new Promise((resolve, reject) => {
    const output = new PassThrough();
    let html = "";
    output.on("data", (chunk: Buffer) => {
      html += chunk.toString();
    });
    output.on("end", () => resolve(html.replace(/<!--.*?-->/gs, "")));
    output.on("error", reject);
    const stream = renderToPipeableStream(element, {
      onAllReady() {
        stream.pipe(output);
      },
      onError: reject,
    });
  });
}

describe("chat-ui", () => {
  it("renders product skill selection separately from commands and records the applied version", () => {
    const skill = {
      id: "nova.career-coach",
      version: "1.0.0",
      name: "求职教练",
      description: "简历和面试",
      source: "builtin" as const,
    };
    const composer = renderToStaticMarkup(
      <Composer
        productSkills={[skill]}
        selectedProductSkill={skill}
        skills={[{ id: "clear", command: "clear", label: "清除上下文" }]}
        onProductSkillChange={() => undefined}
        onSubmit={() => undefined}
      />,
    );
    expect(composer).toContain('aria-label="选择技能"');
    expect(composer).toContain('aria-label="移除技能"');
    expect(composer).toContain("求职教练");
    expect(composer).not.toContain("<select");
    const messages = renderToStaticMarkup(
      <MessageList
        messages={[
          {
            id: "m",
            conversationId: "c",
            role: "user",
            blocks: [{ type: "text", text: "我的简历" }],
            status: "done",
            createdAt: 1,
            skill,
          },
        ]}
      />,
    );
    expect(messages).toContain("求职教练 · 1.0.0");
  });

  it("describes catalog entries from server status without inventing reasons", () => {
    const blocked = {
      id: "00000000-0000-4000-8000-0000000000a2",
      version: "0.0.1",
      name: "仓库巡检",
      description: "需要工作区",
      source: "runner-global" as const,
      applicability: {
        status: "unavailable" as const,
        reasons: [{ code: "workspace_required" as const, message: "技能需要绑定工作区" }],
      },
    };
    const unverified = {
      ...blocked,
      source: "platform" as const,
      applicability: {
        status: "unverified" as const,
        reasons: [{ code: "catalog_incomplete" as const, message: "本地技能尚未完成快照登记" }],
      },
    };
    expect(describeProductSkill(blocked).selectable).toBe(false);
    expect(describeProductSkill(blocked).notes).toEqual(["技能需要绑定工作区"]);
    expect(describeProductSkill(unverified).selectable).toBe(true);
    expect(describeProductSkill(unverified).statusLabel).toBe(SKILL_APPLICABILITY_LABELS.unverified);
    expect(SKILL_SOURCE_LABELS["runner-global"]).toBe("本机全局");
    const incompatibleAgent = {
      refId: "agent-2",
      name: "旧版助手",
      description: "含未支持字段",
      source: "runner-project" as const,
      version: "0.0.2",
      incompatibilities: [
        { code: "mode_not_allowed" as const, message: "包含未支持字段 mode: subagent" },
      ],
    };
    expect(describeAgentEntry(incompatibleAgent).selectable).toBe(false);
    expect(describeAgentEntry(incompatibleAgent).notes).toEqual(["包含未支持字段 mode: subagent"]);
  });

  it("renders catalog menu lines with source badge and server reason text", () => {
    const entry = {
      id: "repo-scan@0.0.1",
      command: "repo-scan",
      label: "仓库巡检",
      description: "需要工作区",
      meta: SKILL_SOURCE_LABELS["runner-project"],
      notes: [SKILL_APPLICABILITY_LABELS.unavailable, "技能需要绑定工作区"],
      disabled: true,
    };
    const html = renderToStaticMarkup(
      <ComposerSkillMenu
        listId="skills"
        skills={[entry]}
        selected={undefined}
        trigger="@"
        ariaLabel="选择 Agent"
        onSelect={() => undefined}
      />,
    );
    expect(html).toContain('aria-label="选择 Agent"');
    expect(html).toContain("项目");
    expect(html).toContain("技能需要绑定工作区");
    expect(html).toContain("disabled");
  });

  it("keeps the agent picker surface separate from the skill tag", () => {
    const composerWithAgents = renderToStaticMarkup(
      <Composer
        agents={[
          {
            refId: "agent-1",
            name: "代码评审员",
            description: "本地评审 Agent",
            source: "runner-project",
            version: "0.0.1",
            incompatibilities: [],
          },
        ]}
        selectedAgent={{ source: "runner-project", refId: "agent-1", version: "0.0.1" }}
        onAgentChange={() => undefined}
        onSubmit={() => undefined}
      />,
    );
    expect(composerWithAgents).toContain('aria-label="选择 Agent"');
    expect(composerWithAgents).toContain('aria-label="移除 Agent"');
    expect(composerWithAgents).toContain("代码评审员");
    expect(composerWithAgents).not.toContain('aria-label="选择技能"');
  });
  it("renders image attachments with an accessible preview and an unavailable fallback", () => {
    const block = { type: "image" as const, key: "upload", name: "截图.png", mimeType: "image/png" };
    const html = renderToStaticMarkup(<BlockView block={{ ...block, url: "https://storage.example/image.png" }} />);
    expect(html).toContain('alt="截图.png"');
    expect(html).toContain('src="https://storage.example/image.png"');
    expect(renderToStaticMarkup(<BlockView block={block} />)).toContain("图片暂不可用");
    expect(renderToStaticMarkup(<BlockView block={{ ...block, url: "javascript:alert(1)" }} />)).not.toContain(
      "javascript:",
    );
  });
  it("composes the controlled chat surface on shared content and dock rails", () => {
    const html = renderToStaticMarkup(
      <Chat
        state={{
          messages: [
            {
              id: "message-1",
              conversationId: "conversation-1",
              role: "assistant",
              status: "done",
              createdAt: 1,
              blocks: [{ type: "text", text: "已完成" }],
            },
          ],
          todos: [{ id: "todo-1", text: "验证结果", status: "in_progress" }],
          queuedMessages: [{ id: "queued-1", text: "继续处理", isSteering: true }],
          pendingDecision: {
            kind: "approval",
            decisionId: "decision-1",
            toolName: "write_file",
            args: { path: "src/a.ts" },
            risk: "write",
          },
          connection: "reconnecting",
          isRunning: true,
          feedback: [{ id: "notice-1", message: "上下文已压缩", tone: "info", dismissible: true }],
        }}
        composer={{ placeholder: "继续对话" }}
        actions={{
          onSubmit: () => undefined,
          onAbort: () => undefined,
          onResolveDecision: () => undefined,
          onRemoveQueuedMessage: () => undefined,
          onSteerQueuedMessage: () => undefined,
          onDismissFeedback: () => undefined,
        }}
      />,
    );

    expect(html).toContain("nova-chat-view");
    expect(html).toContain("nova-chat-content");
    // The composer and the decision prompts are interaction controls, not conversation content:
    // they ride the fixed-width dock rail so widening the content rail leaves them untouched.
    expect(html).toContain("nova-chat-dock");
    expect(html).toContain("已完成");
    expect(html).toContain("正在调整");
    expect(html).toContain("验证结果");
    expect(html).toContain("实时消息流已断开，正在重连");
    expect(html).toContain("上下文已压缩");
    expect(html).toContain("继续对话");

    // The pending decision floats over the message stream: it must not stack below the TODO panel
    // or the composer, which on a short screen pushed its action row out of view.
    const messageList = html.indexOf("nova-message-list");
    const decisionLayer = html.indexOf("nova-decision-layer");
    const approvalCard = html.indexOf("需要授权");
    const mobileTodo = html.indexOf("当前计划");
    const composer = html.indexOf("nova-composer");
    expect(messageList).toBeGreaterThanOrEqual(0);
    expect(decisionLayer).toBeGreaterThan(messageList);
    expect(html).toContain("pointer-events-none absolute inset-x-0 top-0");
    expect(approvalCard).toBeGreaterThan(decisionLayer);
    expect(approvalCard).toBeLessThan(mobileTodo);
    expect(composer).toBeGreaterThan(approvalCard);
  });

  it.each([
    { isRunning: false, canSteer: true },
    { isRunning: true, canSteer: false },
  ])("hides steering for an ineligible queued input: %j", ({ isRunning, canSteer }) => {
    const html = renderToStaticMarkup(
      <Chat
        state={{
          messages: [],
          todos: [],
          queuedMessages: [{ id: "queued", text: "待处理消息", canSteer }],
          connection: "open",
          isRunning,
        }}
        composer={{}}
        actions={{
          onSubmit: () => undefined,
          onResolveDecision: () => undefined,
          onSteerQueuedMessage: () => undefined,
          onRemoveQueuedMessage: () => undefined,
        }}
      />,
    );
    expect(html).toContain("待处理消息");
    expect(html).toContain("删除待处理消息");
    expect(html).not.toContain("调整方向");
  });

  it("renders markdown and structured code", async () => {
    const markdown = renderToStaticMarkup(<BlockView block={{ type: "text", text: "**完成**" }} />);
    const fencedCode = renderToStaticMarkup(<BlockView block={{ type: "text", text: "```text\n.\n└── src/\n```" }} />);
    const code = await renderLoaded(
      <BlockView block={{ type: "code", language: "ts", code: "const done = true", path: "src/a.ts", startLine: 4 }} />,
    );
    expect(markdown).toContain("<strong>完成</strong>");
    expect(fencedCode).toContain("[&amp;_pre_code]:text-slate-200");
    expect(fencedCode).toContain('class="language-text"');
    expect(fencedCode).toContain(".\n└── src/");
    expect(code).toContain("src/a.ts:4");
    expect(code).toContain("const");
    expect(code).toContain('aria-label="复制代码"');
    expect(fencedCode).toContain('aria-label="复制代码"');
  });

  it("offers message reuse only for user text", () => {
    const html = renderToStaticMarkup(
      <MessageList
        messages={[
          {
            id: "user-message",
            conversationId: "conversation-1",
            role: "user",
            status: "done",
            createdAt: 1,
            blocks: [{ type: "text", text: "复用这条消息" }],
          },
          {
            id: "assistant-message",
            conversationId: "conversation-1",
            role: "assistant",
            status: "done",
            createdAt: 2,
            blocks: [{ type: "text", text: "回答" }],
          },
        ]}
      />,
    );
    expect(html.match(/aria-label="复制消息"/g)).toHaveLength(1);
  });

  it("renders diff blocks through git-diff-view", async () => {
    const html = await renderLoaded(
      <BlockView
        block={{
          type: "diff",
          path: "src/auth/provider.tsx",
          added: 2,
          removed: 1,
          diff: "@@ -18,1 +18,2 @@\n-const oldValue = true\n+const newValue = true\n+return newValue",
        }}
        onOpenPath={() => undefined}
      />,
    );
    expect(html).toContain("src/auth/provider.tsx");
    expect(html).toContain('data-component="git-diff-view"');
    expect(html).toContain("+2");
    expect(html).toContain("-1");
    const text = html.replace(/<[^>]*>/g, "");
    expect(text).toContain("const oldValue = true");
    expect(text).toContain("const newValue = true");
    expect(text).toContain("return newValue");
    expect(html).toContain('data-line-new-num="19"');
  });

  it.each([
    { oldText: "", newText: "first\nsecond\nthird\nfourth\n", added: 4, removed: 0 },
    { oldText: "first\nsecond\n", newText: "", added: 0, removed: 2 },
    { oldText: "before", newText: "after", added: 1, removed: 1 },
  ])("renders approval code lines for +$added/-$removed", async ({ oldText, newText, added, removed }) => {
    const html = await renderLoaded(
      <DecisionPrompt
        request={{
          kind: "approval",
          decisionId: "edit-approval",
          toolName: "edit_file",
          risk: "write",
          args: { path: "src/repository.ts", oldText, newText },
          codeChanges: [{ path: "src/repository.ts", oldText, newText }],
        }}
        onResolve={() => undefined}
      />,
    );
    const text = html.replace(/<[^>]*>/g, "");
    for (const line of `${oldText}\n${newText}`.split("\n").filter(Boolean)) {
      expect(text).toContain(line);
    }
    expect(html).toContain(`+${added}`);
    expect(html).toContain(`-${removed}`);
    expect(text).toContain("允许执行");
  });

  it("renders complete patches with separate hunks and original line numbers", async () => {
    const html = await renderLoaded(
      <BlockView
        block={{
          type: "diff",
          path: "src/a.ts",
          added: 2,
          removed: 2,
          diff: [
            "diff --git a/src/a.ts b/src/a.ts",
            "--- a/src/a.ts",
            "+++ b/src/a.ts",
            "@@ -2,2 +2,2 @@",
            " context",
            "-beforeFirst",
            "+afterFirst",
            "@@ -20,1 +20,1 @@",
            "-beforeLast",
            "+afterLast",
            "",
          ].join("\n"),
        }}
      />,
    );
    const text = html.replace(/<[^>]*>/g, "");
    for (const line of ["context", "beforeFirst", "afterFirst", "beforeLast", "afterLast"]) {
      expect(text).toContain(line);
    }
    expect(html).toContain('data-line-new-num="20"');
    expect(html).not.toContain('data-line-new-num="10"');
  });

  it("renders persisted file edits as diff components inside the paired tool call", async () => {
    const messages: ChatMessage[] = [
      {
        id: "call",
        conversationId: "conversation-1",
        role: "assistant",
        status: "done",
        createdAt: 1,
        blocks: [{ type: "tool_call", callId: "edit", name: "edit_file", args: { path: "src/a.ts" }, status: "ok" }],
      },
      {
        id: "result",
        conversationId: "conversation-1",
        role: "tool",
        status: "done",
        createdAt: 2,
        blocks: [
          {
            type: "tool_result",
            callId: "edit",
            status: "ok",
            blocks: [
              {
                type: "diff",
                path: "src/a.ts",
                diff: "Index: src/a.ts\n===================================================================\n--- src/a.ts\n+++ src/a.ts\n@@ -18,1 +18,1 @@\n-before\n+after\n",
                added: 1,
                removed: 1,
              },
              { type: "text", text: "Tool output alongside the diff" },
            ],
          },
        ],
      },
    ];
    const html = await renderLoaded(<MessageList messages={messages} />);
    expect(html).toMatch(/nova-tool-block.*data-component="git-diff-view"/s);
    expect(html).toContain('data-line-new-num="18"');
    expect(html).toContain("Tool output alongside the diff");
    expect(html).not.toContain("@@ -18");
    expect(await renderLoaded(<MessageList messages={messages} showToolCalls={false} />)).not.toContain(
      'data-component="git-diff-view"',
    );
  });

  it("pairs tool calls and results independent of tool names", () => {
    const messages: ChatMessage[] = [
      {
        id: "message-1",
        conversationId: "conversation-1",
        role: "assistant",
        status: "done",
        createdAt: 1,
        blocks: [
          { type: "tool_call", callId: "call-1", name: "read_file", args: { path: "a.ts" }, status: "ok" },
          { type: "tool_result", callId: "call-1", status: "ok", blocks: [{ type: "text", text: "content" }] },
          { type: "tool_call", callId: "call-2", name: "todo_write", args: {}, status: "ok" },
          {
            type: "tool_result",
            callId: "call-2",
            status: "ok",
            blocks: [{ type: "todo", items: [{ id: "1", text: "ship", status: "pending" }] }],
          },
        ],
      },
    ];
    const html = renderToStaticMarkup(<MessageList messages={messages} />);
    expect(html.match(/read_file/g)).toHaveLength(1);
    expect(html).toContain('title="a.ts">a.ts</span>');
    expect(html).toContain("todo_write");
    expect(html).toContain("ship");
  });

  it.each([
    { status: "ok", label: "已完成" },
    { status: "error", label: "失败" },
    { status: "cancelled", label: "已取消" },
  ] as const)("merges a $status tool result from its own message into the matching tool block", ({ status, label }) => {
    const messages: ChatMessage[] = [
      {
        id: "assistant-1",
        conversationId: "conversation-1",
        role: "assistant",
        status: "done",
        createdAt: 1,
        blocks: [
          { type: "text", text: "搜索完成" },
          {
            type: "tool_call",
            callId: "call-1",
            name: "grep",
            args: { pattern: "^name", path: "." },
            status: "queued",
          },
        ],
      },
      {
        id: "tool-1",
        conversationId: "conversation-1",
        role: "tool",
        status: "done",
        createdAt: 2,
        blocks: [{ type: "tool_result", callId: "call-1", status, blocks: [{ type: "text", text: "Cargo.toml" }] }],
      },
    ];
    const html = renderToStaticMarkup(<MessageList messages={messages} />);
    expect(html).toContain(label);
    expect(html).toContain(`aria-label="状态：${status}"`);
    expect(html).not.toContain("等待执行");
    expect(html).toContain('title="^name"');
    expect(html).toContain("Cargo.toml");
    // The result renders inside the tool block's output section, not as a standalone tool message.
    expect(html).not.toContain("data-tool-result");
    expect(html).not.toContain("工具");
    const hidden = renderToStaticMarkup(<MessageList messages={messages} showToolCalls={false} />);
    expect(hidden).toContain("搜索完成");
    expect(hidden).not.toContain("Cargo.toml");
    expect(hidden).not.toContain("nova-tool-block");
    expect(hidden).not.toContain('data-message-id="tool-1"');
  });

  it("shows the command and arguments in a bash tool summary", () => {
    const html = renderToStaticMarkup(
      <BlockView
        block={{
          type: "tool_call",
          callId: "call-1",
          name: "bash",
          args: { command: "pnpm", args: ["test", "--runInBand"] },
          status: "ok",
        }}
      />,
    );

    expect(html).toContain('title="pnpm test --runInBand">pnpm test --runInBand</span>');
  });

  it("renders tool output as plain preformatted text instead of file controls", () => {
    const html = renderToStaticMarkup(
      <MessageList
        messages={[
          {
            id: "message-1",
            conversationId: "conversation-1",
            role: "assistant",
            status: "done",
            createdAt: 1,
            blocks: [
              { type: "tool_call", callId: "call-1", name: "list_dir", args: { path: "." }, status: "ok" },
              {
                type: "tool_result",
                callId: "call-1",
                status: "ok",
                blocks: [{ type: "text", text: '{\n  "entries": ["build.rs", "src"]\n}' }],
              },
            ],
          },
        ]}
      />,
    );
    expect(html).toContain('<pre class="nova-scrollbar m-0 max-h-80');
    expect(html).toContain("&quot;build.rs&quot;");
    expect(html).not.toContain("nova-file-block");
  });

  it("truncates long tool output in the preformatted view", () => {
    const html = renderToStaticMarkup(
      <MessageList
        messages={[
          {
            id: "message-1",
            conversationId: "conversation-1",
            role: "assistant",
            status: "done",
            createdAt: 1,
            blocks: [
              { type: "tool_call", callId: "call-1", name: "bash", args: {}, status: "ok" },
              {
                type: "tool_result",
                callId: "call-1",
                status: "ok",
                blocks: [{ type: "text", text: `${"a".repeat(12_000)}END_ONLY` }],
              },
            ],
          },
        ]}
      />,
    );
    expect(html).toContain("已省略 8 个字符");
    expect(html).not.toContain("END_ONLY");
  });

  it("renders accessible decisions and read-only todos", () => {
    const decision = renderToStaticMarkup(
      <DecisionPrompt
        request={{
          kind: "approval",
          decisionId: "d1",
          toolName: "bash",
          args: { command: "git", args: ["reset", "--hard", "HEAD~1"] },
          risk: "exec",
          message: "同一条助手消息中包含 3 次相同调用，请确认后继续。",
        }}
        onResolve={() => undefined}
        onAbort={() => undefined}
      />,
    );
    const todo = renderToStaticMarkup(<TodoPanel items={[{ id: "1", text: "verify", status: "in_progress" }]} />);
    expect(decision).toContain("git reset --hard HEAD~1");
    expect(decision).toContain("需要授权");
    expect(decision).toContain("同一条助手消息中包含 3 次相同调用，请确认后继续。");
    expect(decision).toContain("允许执行");
    expect(decision).toContain('data-slot="card"');
    expect(decision).toContain("总是允许");
    expect(decision).toContain("取消流程");
    expect(todo).not.toContain("checkbox");
    expect(todo).toContain("verify");
    expect(todo).toContain('data-slot="card"');
  });

  it("supports instance renderer overrides", () => {
    const html = renderToStaticMarkup(
      <BlockView
        block={{ type: "text", text: "raw" }}
        renderers={{ text: ({ block }) => <mark>{block.type}</mark> }}
      />,
    );
    expect(html).toContain("<mark>text</mark>");
    expect(html).not.toContain("raw");
  });

  it("renders file, model, and reasoning controls in the composer", () => {
    const html = renderToStaticMarkup(
      <Composer
        models={[{ value: "gpt-5", label: "GPT-5" }]}
        model="gpt-5"
        onModelChange={() => undefined}
        reasoningEfforts={[
          { value: "low", label: "低" },
          { value: "high", label: "高" },
        ]}
        reasoningEffort="high"
        onReasoningEffortChange={() => undefined}
        onSubmit={() => undefined}
      />,
    );
    expect(html).toContain('type="file"');
    expect(html).toContain("multiple");
    expect(html).toContain("粘贴截图");
    expect(html).toContain("GPT-5");
    expect(html).toContain("推理强度");
    expect(html).toContain('data-slot="textarea"');
    expect(html).toContain('data-slot="button"');
    expect(html).not.toContain("<select");
  });

  it("matches skills only when slash is the first draft character", () => {
    const skills = [
      { id: "compact", command: "compact", label: "压缩上下文" },
      { id: "review", command: "review", label: "检查变更" },
    ];
    expect(matchComposerSkills("/", skills)).toEqual(skills);
    expect(matchComposerSkills("/comp", skills)).toEqual([skills[0]]);
    expect(matchComposerSkills("请查看 /compact", skills)).toEqual([]);
    expect(matchComposerSkills(" /compact", skills)).toEqual([]);
    expect(matchComposerSkills("/compact now", skills)).toEqual([]);
  });

  it("renders the extracted skill list as an accessible selection surface", () => {
    const skill = { id: "compact", command: "compact", label: "压缩上下文", description: "释放上下文空间" };
    const html = renderToStaticMarkup(
      <ComposerSkillMenu listId="skills" skills={[skill]} selected={skill} onSelect={() => undefined} />,
    );
    expect(html).toContain('role="listbox"');
    expect(html).toContain('role="option"');
    expect(html).toContain('aria-selected="true"');
    expect(html).toContain("/compact");
  });

  it("renders measured context usage next to the composer actions", () => {
    const html = renderToStaticMarkup(
      <Composer contextUsage={{ estimatedInputTokens: 72_000, maxInputTokens: 128_000 }} onSubmit={() => undefined} />,
    );
    expect(contextUsagePercent({ estimatedInputTokens: 72_000, maxInputTokens: 128_000 })).toBe(57);
    expect(html).toContain("上下文 ≈57%");
    expect(html).toContain("≈72,000 / 128,000 tokens");
    expect(html).toContain("hidden");
    expect(html).toContain("sm:inline-flex");
  });

  it("does not display non-zero context usage as 0%", () => {
    expect(contextUsagePercent({ estimatedInputTokens: 1, maxInputTokens: 128_000 })).toBe(1);
    expect(contextUsagePercent({ estimatedInputTokens: 128_000, maxInputTokens: 128_000 })).toBe(100);
    expect(contextUsagePercent({ estimatedInputTokens: 256_000, maxInputTokens: 128_000 })).toBe(100);
  });

  it("replaces the send button with an abort action while a run is active", () => {
    const html = renderToStaticMarkup(<Composer isRunning onAbort={() => undefined} onSubmit={() => undefined} />);
    expect(html).toContain('aria-label="中断当前运行"');
    expect(html).not.toContain('aria-label="发送消息"');
    expect(html).not.toContain("立即调整");
  });

  it("restores the send action when a running composer has a draft", () => {
    const html = renderToStaticMarkup(
      <Composer
        isRunning
        onAbort={() => undefined}
        attachments={[{ id: "draft-1", name: "context.txt", metadata: {} }]}
        onSubmit={() => undefined}
      />,
    );
    expect(html).toContain('aria-label="发送消息"');
    expect(html).not.toContain('aria-label="中断当前运行"');
  });

  it("renders controlled host attachments without replacing the native file fallback", () => {
    const html = renderToStaticMarkup(
      <Composer
        attachments={[{ id: "remote-1", name: "runner.log", metadata: { path: "/tmp/runner.log" } }]}
        onAttachmentsChange={() => undefined}
        onAttachmentButtonClick={() => undefined}
        onSubmit={() => undefined}
      />,
    );
    expect(html).toContain("runner.log");
    expect(html).toContain('aria-label="移除 runner.log"');
    expect(html).toContain('type="file"');
  });

  it("exposes upload interactions through the standalone cover", () => {
    const html = renderToStaticMarkup(
      <UploadCover files={[]} onFilesChange={() => undefined}>
        {({ trigger }) => <div>{trigger}</div>}
      </UploadCover>,
    );
    expect(html).toContain('type="file"');
    expect(html).toContain('aria-label="添加文件"');
  });

  it("collects pasted clipboard images from items with a files fallback", () => {
    const shot = new File([new Uint8Array([0x89])], "image.png", { type: "image/png" });
    const notes = new File([new Uint8Array([0x01])], "note.txt", { type: "text/plain" });
    expect(
      collectClipboardImages({
        items: [
          { kind: "file", type: "image/png", getAsFile: () => shot },
          { kind: "string", type: "text/html", getAsFile: () => null },
        ],
        files: [],
      }),
    ).toEqual([shot]);
    expect(collectClipboardImages({ items: [], files: [notes, shot] })).toEqual([shot]);
    expect(
      collectClipboardImages({
        items: [{ kind: "file", type: "application/pdf", getAsFile: () => null }],
        files: [notes],
      }),
    ).toEqual([]);
  });

  it("reads clipboard images through the async fallback and tolerates a missing or denied clipboard", async () => {
    const png = new Blob([new Uint8Array([0x89])], { type: "image/png" });
    const files = await readClipboardImages({
      read: async () => [
        { types: ["text/plain"], getType: async () => new Blob(["x"]) },
        { types: ["image/png"], getType: async () => png },
      ],
    });
    expect(files).toHaveLength(1);
    expect(files[0]?.type).toBe("image/png");
    expect(files[0]?.name).toMatch(/^pasted-\d+\.png$/);
    await expect(readClipboardImages(undefined)).resolves.toEqual([]);
    await expect(readClipboardImages({ read: () => Promise.reject(new Error("NotAllowedError")) })).resolves.toEqual(
      [],
    );
  });

  it("exports the remote explorer dialog contract", () => {
    const html = renderToStaticMarkup(
      <RemoteExplorer
        open={false}
        mode="directory"
        onClose={() => undefined}
        loadDirectory={async () => ({ root: "/", path: "/", parent: null, entries: [] })}
        onConfirm={() => undefined}
      />,
    );
    expect(html).toBe("");
  });
});
