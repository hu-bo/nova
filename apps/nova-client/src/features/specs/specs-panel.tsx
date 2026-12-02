import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { isActiveRun } from '@nova/agent-ui-contracts';
import {
  parseAcceptanceCriteria,
  parseTaskPlanMarkdown,
  specAcceptanceCriteria,
  specDesignSections,
  taskPlanToMarkdown,
} from '@nova/agent-ui-contracts/spec';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  Check,
  ChevronRight,
  FileText,
  Layers3,
  ListChecks,
  RotateCcw,
  Save,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import {
  acceptSpec,
  generateSpecDraft,
  recordSpecEvidence,
  reviewSpecStage,
  saveSpecDraft,
  startSpecTaskAttempt,
} from '@/api/generated/specs';
import type { GetSpec200 } from '@/api/generated/projectsAPI.schemas';
import { ApiError } from '@/api/api-error';
import { CommandIntent } from '@/api/command-intent';
import { queryKeys } from '@/api/query-keys';
import { Button } from '@/components/ui/button';
import { SettingsDialog } from '@/components/ui/dialog';
import { useIdentity } from '@/features/auth';
import { useConversationSnapshot } from '@/features/conversations';
import { useConversationStream } from '@/features/runs';
import { MarkdownEditor } from './markdown-editor';
import { TaskPlanPreview } from './task-plan-preview';
import { useSpecQuery } from './spec.queries';
import { SpecAcceptance } from './spec-acceptance';
import {
  generationBlockReason,
  firstRunnableTask,
  specGenerationError,
  specReviewError,
  taskDependencyError,
  taskDesignRefError,
} from './spec-workbench-model';

// 三阶段流程：验收并入任务页（逐条验收、全部通过后冻结），不再单列阶段。
const stageList = [
  { id: 'requirements', label: '需求', icon: FileText },
  { id: 'design', label: '设计', icon: Layers3 },
  { id: 'tasks', label: '任务', icon: ListChecks },
] as const;
type Tab = (typeof stageList)[number]['id'];
type Stage = Tab;
type StepState = 'active' | 'complete' | 'pending';
const stepStates = {
  active: {
    label: '当前阶段',
    className: 'border-accent/30 bg-accent/5 text-accent',
    iconClass: 'bg-accent text-accent-foreground',
  },
  complete: {
    label: '已确认',
    className: 'border-emerald-200 bg-emerald-50/50 text-emerald-800',
    iconClass: 'bg-emerald-100 text-emerald-700',
  },
  pending: {
    label: '待审阅',
    className: 'border-transparent text-muted-foreground hover:bg-muted/30',
    iconClass: 'bg-surface text-muted-foreground ring-1 ring-border',
  },
} satisfies Record<StepState, { label: string; className: string; iconClass: string }>;
const taskStates = {
  not_started: { label: '未开始', className: 'text-muted-foreground' },
  queued: { label: '排队中', className: 'text-accent' },
  running: { label: '运行中', className: 'text-accent' },
  waiting: { label: '等待审批', className: 'text-amber-700' },
  passed: { label: '已通过', className: 'text-emerald-700' },
  needs_verification: { label: '待验证', className: 'text-amber-700' },
  failed: { label: '失败', className: 'text-danger' },
  cancelled: { label: '已取消', className: 'text-muted-foreground' },
  timed_out: { label: '已超时', className: 'text-danger' },
} satisfies Record<GetSpec200['tasks'][number]['status'], { label: string; className: string }>;
function draftForStage(spec: GetSpec200, stage: Stage): string {
  if (stage === 'requirements') return spec.requirementsMd;
  if (stage === 'design') return spec.designMd ?? '';
  return taskPlanToMarkdown(spec.taskPlan);
}
function stageHasDraft(spec: GetSpec200, stage: Stage) {
  if (stage === 'requirements') return spec.requirementsMd.trim().length > 0;
  if (stage === 'design') return Boolean(spec.designMd?.trim());
  return spec.taskPlan.length > 0;
}
/** 替代 window.prompt（部分环境不可用且无法测试）。 */
type EvidenceDialog = {
  kind: 'manual';
  taskKey: string;
  checkKey: string;
  attemptId: string;
  passed: boolean;
};
const evidenceDialogCopy = {
  manualPassed: { title: '记录人工复核', hint: '通过说明（可留空）', required: false },
  manualFailed: { title: '记录人工复核', hint: '未通过原因（必填）', required: true },
} satisfies Record<string, { title: string; hint: string; required: boolean }>;
function evidenceDialogKey(dialog: EvidenceDialog): keyof typeof evidenceDialogCopy {
  return dialog.passed ? 'manualPassed' : 'manualFailed';
}
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : '操作失败，请重试。';

export function SpecWorkbench({ projectId, specId }: { projectId: string; specId: string }) {
  const current = useSpecQuery(projectId, specId);
  const spec = current.data;
  const conversation = useConversationSnapshot(spec?.conversationId ?? null);
  const stream = useConversationStream(spec?.conversationId ?? null, conversation.data);
  const live = stream.projection?.data;
  let activity = live ?? conversation.data;
  if (conversation.data && live && BigInt(conversation.data.cursor) > BigInt(live.cursor))
    activity = conversation.data;
  const sessionBusy =
    !activity ||
    isActiveRun(activity.run?.state) ||
    activity.pendingInputs.some((input) => input.state === 'queued');
  const [tab, setTab] = useState<Tab>('requirements');
  const stage: Stage = tab;
  const [preview, setPreview] = useState(true);
  const [draft, setDraft] = useState('');
  const [revealLine, setRevealLine] = useState<{ line: number }>();
  const [baseRevision, setBaseRevision] = useState(0);
  const [dirty, setDirty] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const mutationInFlight = useRef(false);
  const [generationNotice, setGenerationNotice] = useState('');
  const [evidenceDialog, setEvidenceDialog] = useState<EvidenceDialog | null>(null);
  const [evidenceNote, setEvidenceNote] = useState('');
  const attemptIntents = useRef(new Map<string, CommandIntent>());
  const generationIntents = useRef(new Map<Stage, CommandIntent>());
  const client = useQueryClient();
  const { identity } = useIdentity();
  const serverDraft = useMemo(() => (spec ? draftForStage(spec, stage) : ''), [spec, stage]);
  const taskDraft = useMemo(
    () => (stage === 'tasks' ? parseTaskPlanMarkdown(draft) : null),
    [draft, stage],
  );
  let taskValidationError: string | null = null;
  if (taskDraft && !taskDraft.issues.length) {
    taskValidationError =
      taskDesignRefError(taskDraft.tasks) ?? taskDependencyError(taskDraft.tasks);
    const criteria = new Set(spec ? specAcceptanceCriteria(spec).map(({ id }) => id) : []);
    const unknown = taskDraft.tasks
      .flatMap((task) => task.checks.flatMap((check) => check.criterionIds))
      .find((id) => !criteria.has(id));
    if (unknown && !taskValidationError)
      taskValidationError = `验收编号 ${unknown} 不在当前设计验收标准中。`;
  }
  const taskDraftInvalid = Boolean(taskDraft?.issues.length || taskValidationError);
  useEffect(() => {
    if (!spec || dirty) return;
    setDraft(serverDraft);
    setBaseRevision(spec.revision);
    setConflict(false);
  }, [spec, serverDraft, dirty]);
  useEffect(() => {
    setGenerationNotice('');
  }, [spec?.revision]);
  const updateDraft = (value: string) => {
    setDraft(value);
    setDirty(value !== serverDraft);
    setError('');
  };
  async function mutate(action: () => Promise<unknown>, formatError = errorText) {
    if (mutationInFlight.current || sessionBusy) return;
    mutationInFlight.current = true;
    setPending(true);
    setError('');
    try {
      await action();
    } catch (cause) {
      setError(formatError(cause));
      if (cause instanceof ApiError && cause.details?.reason === 'SPEC_REVISION_STALE') {
        setConflict(true);
        void current.refetch();
      }
    } finally {
      await Promise.all([
        client.invalidateQueries({
          queryKey: queryKeys.specs.detailRoot(identity!.identityId, specId),
        }),
        client.invalidateQueries({
          queryKey: queryKeys.specs.list(identity!.identityId, projectId),
        }),
        client.invalidateQueries({
          queryKey: queryKeys.conversations.snapshot(identity!.identityId, spec!.conversationId),
        }),
      ]);
      mutationInFlight.current = false;
      setPending(false);
    }
  }
  const save = () => {
    if (taskDraftInvalid) return;
    void mutate(async () => {
      // API optional fields must be omitted, rather than explicitly sent as undefined.
      const tasks = taskDraft?.tasks.map(({ designRef, checks, ...task }) => ({
        ...task,
        ...(designRef === undefined ? {} : { designRef }),
        checks: checks.map((check) => {
          if (check.method.kind === 'manual') return { ...check, method: check.method };
          const { cwd, ...method } = check.method;
          return { ...check, method: { ...method, ...(cwd === undefined ? {} : { cwd }) } };
        }),
      }));
      const result = await saveSpecDraft(projectId, specId, {
        expectedRevision: baseRevision,
        stage,
        content: tasks ?? draft,
      });
      client.setQueryData(queryKeys.specs.detail(identity!.identityId, specId), result);
      setDraft(draftForStage(result, stage));
      setBaseRevision(result.revision);
      setDirty(false);
      setConflict(false);
    });
  };
  const submitTask = async (taskKey: string, revision: number) => {
    const intent = attemptIntents.current.get(taskKey) ?? new CommandIntent();
    attemptIntents.current.set(taskKey, intent);
    const body = { expectedRevision: revision };
    await startSpecTaskAttempt(projectId, specId, taskKey, body, {
      headers: { 'Idempotency-Key': intent.prepare({ specId, taskKey, ...body }) },
    });
    intent.accepted();
  };
  const runTask = (taskKey: string) => mutate(() => submitTask(taskKey, spec!.revision));
  const submitGeneration = async (target: Stage, revision: number) => {
    const intent = generationIntents.current.get(target) ?? new CommandIntent();
    generationIntents.current.set(target, intent);
    const body = { expectedRevision: revision, stage: target };
    await generateSpecDraft(projectId, specId, body, {
      headers: { 'Idempotency-Key': intent.prepare({ specId, ...body }) },
    });
    intent.accepted();
    setGenerationNotice('已启动生成：进度见专用会话，草稿落定后本页自动更新。');
  };
  const generateDraft = () =>
    mutate(() => submitGeneration(stage, spec!.revision), specGenerationError);
  const confirmStage = () => {
    if (!spec || dirty || taskDraftInvalid) return;
    let formatFailure = specReviewError;
    void mutate(
      async () => {
        const reviewedSpec = await reviewSpecStage(
          projectId,
          specId,
          stage,
          { expectedRevision: spec.revision },
          { silent: true },
        );
        client.setQueryData(queryKeys.specs.detail(identity!.identityId, specId), reviewedSpec);
        const next = stageList[stageList.findIndex((item) => item.id === stage) + 1];
        if (next) {
          setTab(next.id);
          setPreview(next.id !== 'tasks');
          setRevealLine(undefined);
          formatFailure = (cause) =>
            `本阶段已确认，但${next.label}生成启动结果尚未确认。可使用生成按钮重试。${specGenerationError(cause)}`;
          await submitGeneration(next.id, reviewedSpec.revision);
          return;
        }
        const task = firstRunnableTask(reviewedSpec);
        if (!task) {
          setGenerationNotice('任务计划已确认。当前没有可自动启动的新任务，请查看依赖和验收状态。');
          return;
        }
        formatFailure = (cause) =>
          `任务计划已确认，但 ${task.key} 启动结果尚未确认。可使用任务运行按钮重试。${specGenerationError(cause)}`;
        await submitTask(task.key, reviewedSpec.revision);
        setGenerationNotice(`任务计划已确认，已启动 ${task.key}。执行进度见专用会话。`);
      },
      (cause) => formatFailure(cause),
    );
  };
  const openManualDialog = (
    taskKey: string,
    checkKey: string,
    attemptId: string,
    passed: boolean,
  ) => {
    setEvidenceNote('');
    setEvidenceDialog({ kind: 'manual', taskKey, checkKey, attemptId, passed });
  };
  const submitEvidenceDialog = () => {
    if (!spec || !evidenceDialog) return;
    const note = evidenceNote.trim();
    if (evidenceDialogCopy[evidenceDialogKey(evidenceDialog)].required && !note) return;
    const dialog = evidenceDialog;
    setEvidenceDialog(null);
    void mutate(() =>
      recordSpecEvidence(projectId, specId, {
        expectedRevision: spec.revision,
        evidenceId: crypto.randomUUID(),
        taskKey: dialog.taskKey,
        checkKey: dialog.checkKey,
        source: { kind: 'manual', attemptId: dialog.attemptId, passed: dialog.passed, note },
      }),
    );
  };
  if (current.error)
    return (
      <p role="alert" className="text-sm text-danger">
        {errorText(current.error)}
      </p>
    );
  if (!spec)
    return (
      <p role="status" className="text-sm text-muted-foreground">
        正在加载规格…
      </p>
    );
  const executionBusy = spec.tasks.some((task) =>
    ['queued', 'running', 'waiting'].includes(task.status),
  );
  const readonly = Boolean(spec.acceptance) || executionBusy || sessionBusy;
  const reviewed = spec.reviews[stage]?.revision === spec.revision;
  const generationBlock = generationBlockReason(spec, stage);
  const designCriteria = stage === 'design' ? parseAcceptanceCriteria(draft) : [];
  const emptyDraftHint =
    stage === 'design'
      ? `设计文档包含${specDesignSections.join('、')}。可在会话中生成设计，也可直接编辑 Markdown。`
      : '在右侧会话中与 Agent 讨论并生成需求，也可以直接编辑 Markdown。';
  const dialogCopy = evidenceDialog ? evidenceDialogCopy[evidenceDialogKey(evidenceDialog)] : null;
  let content: ReactNode;
  if (stage === 'tasks' && preview)
    content = taskDraftInvalid ? (
      <p className="rounded-xl border border-dashed p-5 text-sm text-muted-foreground">
        修正草稿中的问题后，这里会显示解析后的任务。当前输入已保留。
      </p>
    ) : (
      <TaskPlanPreview tasks={taskDraft?.tasks ?? []} />
    );
  else if (!preview)
    content = (
      <MarkdownEditor
        resetKey={specId + ':' + stage + ':' + spec.revision}
        label={stage + ' Markdown 编辑器'}
        value={draft}
        readonly={readonly || pending}
        revealLine={revealLine}
        highlightAcceptance={stage === 'design'}
        onChange={updateDraft}
      />
    );
  else
    content = (
      <article className="min-h-64 rounded-xl border bg-surface p-5 text-sm leading-7 [&_h1]:my-4 [&_h1]:text-2xl [&_h2]:my-4 [&_h2]:text-xl [&_h3]:my-3 [&_h3]:font-semibold [&_pre]:overflow-auto [&_pre]:rounded-lg [&_pre]:bg-slate-950 [&_pre]:p-4 [&_pre]:text-slate-100 [&_table]:w-full [&_td]:border [&_td]:p-2 [&_th]:border [&_th]:p-2 [&_ul]:list-disc [&_ul]:pl-6">
        <ReactMarkdown
          remarkPlugins={[remarkGfm]}
          components={{
            h3: ({ children, node }) => (
              <h3
                className={
                  designCriteria.some(({ from }) => from === node?.position?.start.offset)
                    ? 'rounded-lg border-l-4 border-accent bg-accent/5 px-3 py-2 text-accent'
                    : undefined
                }
              >
                {children}
              </h3>
            ),
          }}
        >
          {draft.trim() ? draft : emptyDraftHint}
        </ReactMarkdown>
      </article>
    );
  return (
    <div
      className="min-w-0 space-y-5"
      onKeyDown={(event) => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
          event.preventDefault();
          if (dirty && !readonly && !pending && !taskDraftInvalid) save();
        }
      }}
    >
      <ol
        role="tablist"
        aria-label="需求到验收流程"
        className="flex items-center rounded-xl border bg-surface p-2"
      >
        {stageList.map((item, index) => {
          const confirmed = spec.reviews[item.id]?.revision === spec.revision;
          let state: StepState = 'pending';
          if (tab === item.id) state = 'active';
          else if (confirmed) state = 'complete';
          const display = stepStates[state];
          const Icon = confirmed ? Check : item.icon;
          return (
            <li key={item.id} role="presentation" className="flex min-w-0 flex-1 items-center">
              <button
                type="button"
                role="tab"
                aria-label={item.label}
                aria-selected={tab === item.id}
                disabled={pending}
                onClick={() => {
                  if (dirty) {
                    setError('请先保存当前编辑，再切换阶段。');
                    return;
                  }
                  setTab(item.id);
                  setPreview(item.id !== 'tasks');
                  setRevealLine(undefined);
                  setError('');
                  setGenerationNotice('');
                }}
                className={
                  'flex min-w-0 flex-1 flex-col items-center gap-1.5 rounded-lg border px-1 py-3 text-xs transition-colors sm:flex-row sm:justify-center sm:gap-2 ' +
                  display.className
                }
              >
                <span
                  className={
                    'grid size-7 shrink-0 place-items-center rounded-full ' + display.iconClass
                  }
                >
                  <Icon size={15} />
                </span>
                <span className="text-left">
                  <span className="block font-semibold">
                    {index + 1}. {item.label}
                  </span>
                  <span className="mt-0.5 hidden text-[10px] sm:block">
                    {confirmed ? '已确认' : display.label}
                  </span>
                </span>
              </button>
              {index < stageList.length - 1 && (
                <ChevronRight
                  aria-hidden="true"
                  size={18}
                  className={
                    'mx-0.5 shrink-0 ' + (confirmed ? 'text-accent' : 'text-muted-foreground/40')
                  }
                />
              )}
            </li>
          );
        })}
      </ol>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          {stage === 'tasks' ? (
            <div
              role="group"
              aria-label="任务编辑方式"
              className="flex gap-1 rounded-lg bg-surface-tertiary p-1"
            >
              <Button
                variant={preview ? 'ghost' : 'secondary'}
                size="sm"
                aria-pressed={!preview}
                onPress={() => setPreview(false)}
              >
                编辑 Markdown
              </Button>
              <Button
                variant={preview ? 'secondary' : 'ghost'}
                size="sm"
                aria-pressed={preview}
                onPress={() => setPreview(true)}
              >
                解析预览
              </Button>
            </div>
          ) : (
            <Button variant="ghost" size="sm" onPress={() => setPreview(!preview)}>
              {preview ? '编辑 Markdown' : '预览'}
            </Button>
          )}
        </div>
        {!spec.acceptance && (
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              disabled={pending || readonly || Boolean(generationBlock)}
              {...(generationBlock ? { title: generationBlock } : {})}
              onPress={() => void generateDraft()}
            >
              <Sparkles size={14} />
              {(stageHasDraft(spec, stage) ? '重新生成' : '生成') +
                stageList.find((item) => item.id === stage)?.label}
            </Button>
            <Button
              size="sm"
              variant="outline"
              disabled={pending || readonly || !dirty || taskDraftInvalid}
              onPress={() => void save()}
            >
              <Save size={14} />
              保存
            </Button>
            <Button
              size="sm"
              disabled={pending || readonly || dirty || reviewed || taskDraftInvalid}
              onPress={confirmStage}
            >
              <Check size={14} />
              {reviewed ? '已确认' : '确认' + stageList.find((item) => item.id === stage)?.label}
            </Button>
          </div>
        )}
      </div>
      {generationNotice && (
        <p role="status" className="text-xs text-muted-foreground">
          {generationNotice}
        </p>
      )}
      {!spec.acceptance && sessionBusy && (
        <p role="status" className="text-xs text-muted-foreground">
          {activity
            ? '会话正在排队或执行，操作按钮暂时禁用。完成或停止后自动恢复。'
            : '正在读取会话状态…'}
        </p>
      )}
      {stage === 'tasks' && (
        <>
          {readonly && (
            <p
              role="status"
              className="rounded-lg border bg-surface-secondary px-3 py-2 text-xs text-muted-foreground"
            >
              {spec.acceptance ? '规格已验收，任务计划已冻结。' : '会话处理中，当前任务计划只读。'}
            </p>
          )}
          <p role="status" className="text-xs text-muted-foreground">
            {taskDraftInvalid
              ? '草稿需要修正，输入已保留。'
              : `解析成功 · ${taskDraft?.tasks.length ?? 0} 个任务 · ${taskDraft?.tasks.reduce((count, task) => count + task.checks.length, 0) ?? 0} 项检查`}
            {dirty ? ' · 有未保存的修改' : ' · 已保存'}
          </p>
          {taskDraftInvalid && (
            <div
              role="alert"
              className="rounded-lg border border-danger/30 p-3 text-xs text-danger"
            >
              {taskValidationError && <p>{taskValidationError}</p>}
              <ul className="space-y-1">
                {taskDraft?.issues.map((issue, index) => (
                  <li key={index}>
                    <button
                      type="button"
                      className="text-left underline underline-offset-2"
                      onClick={() => {
                        setPreview(false);
                        setRevealLine({ line: issue.line });
                      }}
                    >
                      第 {issue.line} 行：{issue.message}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
      {content}
      {stage === 'tasks' && !preview && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer text-foreground">Markdown 格式说明</summary>
          <p className="mt-2">
            <code>## T-01 任务标题</code> 定义任务；<code>Design ref</code> 写设计引用，
            <code>Depends on</code> 写依赖（无依赖用 None）。<code>### Objective</code> 下写目标，
            <code>### Checks</code> 下用 <code>#### C-01 检查说明</code> 定义检查。
          </p>
          <p className="mt-2">
            <code>Covers</code> 写 AC-01 形式的验收编号，<code>Method</code> 支持 manual /
            command。命令检查用 <code>Command</code>、<code>Args</code> 和可选的 <code>Cwd</code>
            ；Args 使用字符串数组，保留含空格参数的边界。执行结果由验收证据决定。
          </p>
          {!readonly && !taskDraftInvalid && !taskDraft?.tasks.length && (
            <Button
              className="mt-2"
              size="sm"
              variant="outline"
              onPress={() =>
                updateDraft(
                  taskPlanToMarkdown([
                    {
                      key: 'T-01',
                      title: '任务标题',
                      objective: '描述本任务的预期结果。',
                      dependsOn: [],
                      designRef: '设计文档 / 对应章节',
                      checks: [
                        {
                          key: 'C-01',
                          criterionIds: [],
                          label: '描述可验证的预期结果',
                          method: { kind: 'manual' },
                        },
                      ],
                    },
                  ]),
                )
              }
            >
              插入任务模板
            </Button>
          )}
        </details>
      )}
      {designCriteria.length > 0 && (
        <div className="flex flex-wrap gap-2" aria-label="设计验收标准">
          {designCriteria.map((criterion) => (
            <span
              key={criterion.id + criterion.from}
              className="rounded-md bg-accent/10 px-2 py-1 font-mono text-xs text-accent"
            >
              {criterion.id}
            </span>
          ))}
        </div>
      )}
      {stage === 'tasks' && (
        <TaskExecutionList
          spec={spec}
          canRun={!readonly && !dirty && reviewed}
          canRecordEvidence={!spec.acceptance && !sessionBusy}
          busy={pending || sessionBusy}
          onRun={(key) => void runTask(key)}
          onManual={openManualDialog}
        />
      )}
      {stage === 'tasks' && <SpecAcceptance spec={spec} />}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
      {conflict && (
        <div
          role="status"
          className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950"
        >
          <p>服务端内容已更新，你的本地编辑仍保留。合并后再保存，或载入服务端内容。</p>
          <Button
            className="mt-2"
            size="sm"
            variant="outline"
            onPress={() => {
              setDraft(serverDraft);
              setBaseRevision(spec.revision);
              setDirty(false);
              setConflict(false);
              setError('');
            }}
          >
            <RotateCcw size={13} />
            载入服务端内容
          </Button>
        </div>
      )}
      {stage === 'tasks' && !readonly && (
        <div className="flex justify-end">
          <Button
            disabled={
              pending ||
              dirty ||
              !spec.tasks.length ||
              spec.tasks.some((task) => task.status !== 'passed')
            }
            onPress={() =>
              void mutate(() => acceptSpec(projectId, specId, { expectedRevision: spec.revision }))
            }
          >
            <ShieldCheck size={15} />
            验收并冻结
          </Button>
        </div>
      )}
      {evidenceDialog && dialogCopy && (
        <SettingsDialog
          open
          onClose={() => setEvidenceDialog(null)}
          title={dialogCopy.title}
          description={`${evidenceDialog.taskKey} / ${evidenceDialog.checkKey} · ${
            evidenceDialog.passed ? '记录通过' : '记录未通过'
          }`}
          icon={<Check size={18} />}
          onSubmit={(event) => {
            event.preventDefault();
            submitEvidenceDialog();
          }}
          footer={
            <>
              <Button variant="ghost" onPress={() => setEvidenceDialog(null)}>
                取消
              </Button>
              <Button
                type="submit"
                disabled={pending || (dialogCopy.required && !evidenceNote.trim())}
              >
                记录结果
              </Button>
            </>
          }
        >
          <label className="text-xs text-muted-foreground">
            {dialogCopy.hint}
            <textarea
              className="mt-1 min-h-20 w-full rounded-lg border bg-surface px-3 py-2 text-sm text-foreground"
              value={evidenceNote}
              onChange={(event) => setEvidenceNote(event.target.value)}
            />
          </label>
        </SettingsDialog>
      )}
    </div>
  );
}

function TaskExecutionList({
  spec,
  canRun,
  canRecordEvidence,
  busy,
  onRun,
  onManual,
}: {
  spec: GetSpec200;

  canRun: boolean;
  canRecordEvidence: boolean;
  busy: boolean;
  onRun: (taskKey: string) => void;
  onManual: (taskKey: string, checkKey: string, attemptId: string, passed: boolean) => void;
}) {
  return (
    <div className="mt-5 space-y-3 border-t pt-4">
      {spec.taskPlan.map((task) => {
        const status = spec.tasks.find((item) => item.key === task.key);
        const active = ['queued', 'running', 'waiting'].includes(status?.status ?? '');
        const unmet = task.dependsOn.filter(
          (key) => spec.tasks.find((item) => item.key === key)?.status !== 'passed',
        );
        const display = taskStates[status?.status ?? 'not_started'];
        return (
          <article key={task.key} className="rounded-xl border p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h5 className="text-sm font-medium">
                  {task.key} · {task.title || '未命名任务'}
                </h5>
                <p className={'mt-1 text-xs ' + display.className}>
                  {display.label}
                  {status?.runId ? ` · Run ${status.runId.slice(0, 8)} · 回执见右侧会话` : ''}
                </p>
              </div>
              <Button
                size="sm"
                variant="outline"
                disabled={
                  !canRun ||
                  busy ||
                  active ||
                  unmet.length > 0 ||
                  status?.status === 'passed' ||
                  !task.title ||
                  !task.objective
                }
                onPress={() => onRun(task.key)}
              >
                <Sparkles size={13} />
                {status?.status === 'not_started' ? '运行任务' : '重试任务'}
              </Button>
            </div>
            {!!task.dependsOn.length && (
              <p
                className={
                  'mt-2 text-xs ' + (unmet.length ? 'text-amber-700' : 'text-muted-foreground')
                }
              >
                依赖 {task.dependsOn.join(' → ')}
                {unmet.length ? ' · 等待 ' + unmet.join('、') + ' 通过' : ' · 均已满足'}
              </p>
            )}
            <ul className="mt-3 space-y-2">
              {task.checks.map((check) => {
                const passed = spec.evidence.some(
                  (item) =>
                    item.taskKey === task.key &&
                    item.checkKey === check.key &&
                    item.passed &&
                    (status?.attemptId
                      ? item.attemptId === status.attemptId
                      : item.source === 'carried'),
                );

                return (
                  <li
                    key={`${task.key}/${check.key}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/20 px-3 py-2 text-xs"
                  >
                    <span className="min-w-0">
                      <span className="font-medium">{check.key}</span> · {check.label}
                      <span className="ml-2 text-muted-foreground">
                        {check.method.kind === 'manual'
                          ? '人工'
                          : [check.method.command, ...check.method.args].join(' ')}
                      </span>
                    </span>
                    <span className={passed ? 'text-emerald-700' : 'text-amber-700'}>
                      {passed ? '已通过' : '待验证'}
                    </span>
                    {!passed && canRecordEvidence && status?.attemptId && !active && (
                      <span className="flex gap-1">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onPress={() => onManual(task.key, check.key, status.attemptId!, true)}
                        >
                          人工通过
                        </Button>
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy}
                          onPress={() => onManual(task.key, check.key, status.attemptId!, false)}
                        >
                          未通过
                        </Button>
                      </span>
                    )}
                  </li>
                );
              })}
            </ul>
          </article>
        );
      })}
    </div>
  );
}
