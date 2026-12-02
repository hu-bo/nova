import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { parseAcceptanceCriteria, taskPlanToMarkdown } from '@nova/agent-ui-contracts/spec';
import { afterEach, expect, it, vi } from 'vitest';
import type { GetSpec200 } from '@/api/generated/projectsAPI.schemas';
import { ApiError } from '@/api/api-error';
import { SpecAcceptance } from '@/features/specs/spec-acceptance';
import { SpecWorkbench } from '@/features/specs/specs-panel';
import {
  generationBlockReason,
  firstRunnableTask,
  specGenerationError,
  specReviewError,
  taskDependencyError,
} from '@/features/specs/spec-workbench-model';

const api = vi.hoisted(() => ({
  getSpec: vi.fn(),
  saveSpecDraft: vi.fn(),
  reviewSpecStage: vi.fn(),
  acceptSpec: vi.fn(),
  generateSpecDraft: vi.fn(),
  recordSpecEvidence: vi.fn(),
  startSpecTaskAttempt: vi.fn(),
}));
const activity = vi.hoisted(() => ({ runState: '', queued: false, available: true }));
vi.mock('@/api/generated/specs', () => api);
vi.mock('@/features/conversations', () => ({
  useConversationSnapshot: () => ({
    data: activity.available
      ? {
          cursor: '0',
          run: activity.runState ? { state: activity.runState } : null,
          pendingInputs: activity.queued ? [{ state: 'queued' }] : [],
        }
      : undefined,
  }),
}));
vi.mock('@/features/runs', () => ({ useConversationStream: () => ({ projection: null }) }));
vi.mock('@/features/auth', () => ({
  useIdentity: () => ({ identity: { identityId: 'identity' } }),
}));
vi.mock('@/features/specs/markdown-editor', () => ({
  MarkdownEditor: ({
    label,
    value,
    readonly,
    onChange,
    revealLine,
  }: {
    label: string;
    value: string;
    readonly: boolean;
    onChange: (value: string) => void;
    revealLine?: { line: number };
  }) => (
    <textarea
      aria-label={label}
      value={value}
      readOnly={readonly}
      data-reveal-line={revealLine?.line}
      onChange={(event) => onChange(event.target.value)}
    />
  ),
}));

afterEach(cleanup);
const spec: GetSpec200 = {
  id: 'spec',
  projectId: 'project',
  conversationId: 'conversation',
  title: 'Export',
  revision: 2,
  currentRevision: 2,
  requirementsMd: '## 验收条件\n### AC-99 原始草稿',
  designMd: '## 验收标准\n### AC-01 导出\n### AC-02 下载',
  taskPlan: [
    {
      key: 'T-01',
      title: 'Export',
      objective: 'Export all',
      dependsOn: [],
      checks: [
        { key: 'C-01', criterionIds: ['AC-01'], label: 'Readable', method: { kind: 'manual' } },
      ],
    },
  ],
  tasks: [{ key: 'T-01', status: 'needs_verification', attemptId: 'new-attempt', runId: 'run' }],
  reviews: {
    design: { revision: 2, reviewerId: 'user', reviewedAt: 'now', criteriaSource: 'design' },
  },
  acceptance: null,
  history: [],
  createdAt: '2026-11-07T00:00:00Z',
  updatedAt: '2026-11-07T00:00:00Z',
  evidence: [
    {
      id: 'old',
      taskKey: 'T-01',
      checkKey: 'C-01',
      passed: true,
      source: 'automatic',
      attemptId: 'old-attempt',
      createdBy: 'user',
      createdAt: '2026-11-07T00:00:00Z',
    },
  ],
};

it('parses AC headings only within the acceptance section, excluding fenced code', () => {
  const markdown =
    '### AC-99 outside\n## 验收标准\n### AC-01 导出\n\n~~~md\n### AC-02 code\n~~~\n\n## 范围\n### AC-03 outside';
  expect(parseAcceptanceCriteria(markdown).map((item) => item.id)).toEqual(['AC-01']);
  expect(
    parseAcceptanceCriteria('## 验收标准 ##\n### AC-01 导出\n# 其他\n### AC-02 其他').map(
      (item) => item.id,
    ),
  ).toEqual(['AC-01']);
  expect(parseAcceptanceCriteria('## 验收标准##\n### AC-01')).toEqual([]);
});
it('explains missing and duplicate acceptance criteria in review errors', () => {
  expect(
    specReviewError(
      new ApiError(400, 400, 'generic', undefined, undefined, {
        reason: 'SPEC_DESIGN_SECTIONS_MISSING',
        missingSections: ['目标', '实现方案'],
      }),
    ),
  ).toContain('目标、实现方案');
  expect(
    specReviewError(
      new ApiError(400, 400, 'generic', undefined, undefined, { reason: 'SPEC_CRITERIA_MISSING' }),
    ),
  ).toContain('在设计文档的「验收标准」');
  expect(
    specReviewError(
      new ApiError(400, 400, 'generic', undefined, undefined, {
        reason: 'SPEC_CRITERION_DUPLICATE',
        criterionId: 'AC-01',
      }),
    ),
  ).toContain('AC-01 重复');
  expect(specReviewError(new ApiError(409, 409, '状态已变更'))).toBe('状态已变更');
});
it('gates draft generation behind confirmed upstream stages', () => {
  const reviews = {};
  expect(generationBlockReason({ ...spec, reviews }, 'requirements')).toBeNull();
  expect(generationBlockReason({ ...spec, reviews }, 'design')).toBe('请先确认需求');
  expect(generationBlockReason({ ...spec, reviews }, 'tasks')).toBe('请先确认需求');
  const requirementsConfirmed = {
    ...spec,
    reviews: { requirements: { revision: 2, reviewerId: 'user', reviewedAt: 'now' } },
  };
  expect(generationBlockReason(requirementsConfirmed, 'design')).toBeNull();
  expect(generationBlockReason(requirementsConfirmed, 'tasks')).toBe('请先确认设计');
  const designConfirmed = {
    ...requirementsConfirmed,
    reviews: {
      ...requirementsConfirmed.reviews,
      design: { revision: 2, reviewerId: 'user', reviewedAt: 'now' },
    },
  };
  expect(generationBlockReason(designConfirmed, 'tasks')).toBeNull();
});
it('explains generation conflicts in Chinese', () => {
  expect(
    specGenerationError(
      new ApiError(409, 409, 'Specification session is busy', undefined, undefined, {
        reason: 'SPEC_BUSY',
      }),
    ),
  ).toContain('会话正忙');
  expect(
    specGenerationError(
      new ApiError(409, 409, 'generic', undefined, undefined, {
        reason: 'SPEC_REVIEW_REQUIRED',
      }),
    ),
  ).toContain('上游阶段');
  expect(specGenerationError(new ApiError(409, 409, '状态已变更'))).toBe('状态已变更');
});
it('detects missing and cyclic task dependencies before save', () => {
  expect(taskDependencyError([{ ...spec.taskPlan[0]!, dependsOn: ['T-99'] }])).toContain('不存在');
  expect(taskDependencyError([{ ...spec.taskPlan[0]!, dependsOn: ['T-01'] }])).toContain(
    '循环依赖',
  );
  expect(taskDependencyError(spec.taskPlan)).toBeNull();
});
it('does not count previous attempt evidence or uncovered ACs as satisfied', () => {
  render(<SpecAcceptance spec={spec} />);
  expect(screen.getByText('0%')).toBeTruthy();
  expect(screen.getByText('尚未关联检查')).toBeTruthy();
  expect(screen.getByText('AC-02')).toBeTruthy();
  expect(screen.queryByText('AC-99')).toBeNull();
});
it('shows carried evidence and immutable acceptance for designs confirmed under the previous format', () => {
  const accepted: GetSpec200 = {
    ...spec,
    requirementsMd: '## 验收条件\n### AC-01 导出',
    reviews: { design: { revision: 2, reviewerId: 'user', reviewedAt: 'now' } },
    tasks: [{ key: 'T-01', status: 'passed', attemptId: null, runId: null }],
    evidence: [
      {
        ...spec.evidence[0]!,
        source: 'carried',
        attemptId: undefined,
        fromRevision: 1,
        reviewedBy: 'user',
      },
    ],
    acceptance: {
      reviewerId: 'user',
      acceptedAt: '2026-11-07T00:00:00Z',
      revision: 2,
      evidenceIds: ['old'],
    },
  };
  render(<SpecAcceptance spec={accepted} />);
  expect(screen.getByText('100%')).toBeTruthy();
  expect(screen.getByText('已验收冻结')).toBeTruthy();
  expect(screen.queryByText('AC-02')).toBeNull();
  expect(screen.queryByText(/Rev|版本/)).toBeNull();
});

async function openWorkbench(
  value: GetSpec200 = spec,
  stage: 'requirements' | 'design' | 'tasks' = 'tasks',
) {
  vi.resetAllMocks();
  activity.runState = '';
  activity.queued = false;
  activity.available = true;
  const current: GetSpec200 = {
    ...value,
    taskPlan: value.taskPlan.map((task) => ({ ...task, designRef: '实现方案 / 导出' })),
  };
  api.getSpec.mockResolvedValue(current);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const workbench = () => (
    <QueryClientProvider client={client}>
      <SpecWorkbench projectId="project" specId="spec" />
    </QueryClientProvider>
  );
  const view = render(workbench());
  const user = userEvent.setup();
  const labels = { requirements: '需求', design: '设计', tasks: '任务' };
  await user.click(await screen.findByRole('tab', { name: labels[stage] }));
  if (stage !== 'tasks') await user.click(screen.getByRole('button', { name: '编辑 Markdown' }));
  const editor = await screen.findByRole<HTMLTextAreaElement>('textbox', {
    name: stage + ' Markdown 编辑器',
  });
  return { user, editor, current, refresh: () => view.rerender(workbench()) };
}

it('edits Tasks only as Markdown, previews command fields, and saves the parsed plan', async () => {
  const { user, editor, current } = await openWorkbench();
  expect(screen.queryByRole('button', { name: '任务表单' })).toBeNull();
  expect(editor.value).toBe(taskPlanToMarkdown(current.taskPlan));
  const updated: GetSpec200 = {
    ...current,
    revision: 3,
    taskPlan: current.taskPlan.map((task) => ({
      ...task,
      title: '导出与验证',
      checks: [
        {
          ...task.checks[0]!,
          method: {
            kind: 'command',
            command: 'pnpm',
            args: ['--filter', 'package with spaces', ''],
          },
        },
      ],
    })),
  };
  fireEvent.change(editor, { target: { value: taskPlanToMarkdown(updated.taskPlan) } });
  await user.click(screen.getByRole('button', { name: '解析预览' }));
  expect(screen.getByRole('region', { name: '解析后的任务预览' }).textContent).toContain(
    '["--filter","package with spaces",""]',
  );
  api.saveSpecDraft.mockResolvedValue(updated);
  api.getSpec.mockResolvedValue(updated);
  await user.click(screen.getByRole('button', { name: '保存', exact: true }));
  await waitFor(() =>
    expect(api.saveSpecDraft).toHaveBeenCalledWith('project', 'spec', {
      expectedRevision: 2,
      stage: 'tasks',
      content: updated.taskPlan,
    }),
  );
  await waitFor(() =>
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: '保存', exact: true }).disabled,
    ).toBe(true),
  );
  expect(screen.queryByText(/有未保存/)).toBeNull();
});

it('keeps invalid Markdown, blocks saving, and requests the error line when clicked', async () => {
  const { user, editor } = await openWorkbench();
  const invalid = editor.value.replace('- Method: manual', '- Method: broken');
  fireEvent.change(editor, { target: { value: invalid } });
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: '保存', exact: true }).disabled,
  ).toBe(true);
  const issue = screen.getByRole('button', { name: /第 \d+ 行/ });
  await user.click(screen.getByRole('button', { name: '解析预览' }));
  await user.click(issue);
  const retained = screen.getByRole<HTMLTextAreaElement>('textbox', {
    name: 'tasks Markdown 编辑器',
  });
  expect(retained.value).toBe(invalid);
  expect(retained.dataset.revealLine).toBeTruthy();
  expect(api.saveSpecDraft).not.toHaveBeenCalled();
  fireEvent.change(retained, {
    target: {
      value: invalid
        .replace('- Method: broken', '- Method: manual')
        .replace('- Depends on: None', '- Depends on: T-99'),
    },
  });
  expect(screen.getByRole('alert').textContent).toContain('依赖不存在');
});

it('blocks unknown criteria and execution of a locally edited plan', async () => {
  const { editor } = await openWorkbench({
    ...spec,
    reviews: { ...spec.reviews, tasks: { revision: 2, reviewerId: 'user', reviewedAt: 'now' } },
  });
  const run = screen.getByRole<HTMLButtonElement>('button', { name: '重试任务' });
  expect(run.disabled).toBe(false);
  fireEvent.change(editor, {
    target: { value: editor.value.replace('## T-01 Export', '## T-01 新任务') },
  });
  expect(run.disabled).toBe(true);
  fireEvent.change(editor, {
    target: { value: editor.value.replace('- Covers: AC-01', '- Covers: AC-99') },
  });
  expect(screen.getByRole('alert').textContent).toContain('AC-99');
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: '保存', exact: true }).disabled,
  ).toBe(true);
});

it('retains Markdown after revision conflicts and explicitly reloads the server draft', async () => {
  const { user, editor, current } = await openWorkbench();
  const local = editor.value.replace('## T-01 Export', '## T-01 本地修改');
  fireEvent.change(editor, { target: { value: local } });
  api.saveSpecDraft.mockRejectedValue(
    new ApiError(409, 409, '版本冲突', undefined, undefined, { reason: 'SPEC_REVISION_STALE' }),
  );
  api.getSpec.mockResolvedValue({
    ...current,
    revision: 3,
    taskPlan: [{ ...current.taskPlan[0]!, title: '服务端修改' }],
  });
  await user.click(screen.getByRole('button', { name: '保存', exact: true }));
  await user.click(await screen.findByRole('button', { name: '解析预览' }));
  expect(screen.getByRole('region', { name: '解析后的任务预览' }).textContent).toContain(
    '本地修改',
  );
  await user.click(await screen.findByRole('button', { name: '载入服务端内容' }));
  await user.click(screen.getByRole('button', { name: '编辑 Markdown' }));
  expect(
    screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'tasks Markdown 编辑器' }).value,
  ).toContain('服务端修改');
});

it.each(['running', 'accepted'] as const)(
  'makes task Markdown read-only when %s',
  async (state) => {
    const value: GetSpec200 = { ...spec };
    if (state === 'running') value.tasks = [{ ...spec.tasks[0]!, status: 'running' }];
    else
      value.acceptance = {
        reviewerId: 'user',
        acceptedAt: '2026-12-02T00:00:00Z',
        revision: 2,
        evidenceIds: [],
      };
    const { editor } = await openWorkbench(value);
    expect(editor.readOnly).toBe(true);
    const save = screen.queryByRole<HTMLButtonElement>('button', { name: '保存', exact: true });
    expect(save === null || save.disabled).toBe(true);
  },
);

it('inserts an editable task template into an empty plan', async () => {
  const { user, editor } = await openWorkbench({ ...spec, taskPlan: [], tasks: [] });
  await user.click(screen.getByText('Markdown 格式说明'));
  await user.click(screen.getByRole('button', { name: '插入任务模板' }));
  expect(editor.value).toContain('## T-01 任务标题');
  expect(editor.value).toContain('- Method: manual');
  expect(
    screen.getByRole<HTMLButtonElement>('button', { name: '保存', exact: true }).disabled,
  ).toBe(false);
});

it.each([
  { stage: 'requirements', label: '需求', next: 'design', nextLabel: '设计' },
  { stage: 'design', label: '设计', next: 'tasks', nextLabel: '任务' },
] as const)(
  'confirms $stage once and automatically generates $next while locking actions',
  async ({ stage, label, next, nextLabel }) => {
    const value: GetSpec200 = { ...spec, reviews: {} };
    if (stage === 'design')
      value.reviews.requirements = { revision: 2, reviewerId: 'user', reviewedAt: 'now' };
    const { user, current } = await openWorkbench(value, stage);
    const reviewed = {
      ...current,
      reviews: {
        ...current.reviews,
        [stage]: { revision: 2, reviewerId: 'user', reviewedAt: 'now' },
      },
    };
    const review = Promise.withResolvers<GetSpec200>();
    api.reviewSpecStage.mockReturnValue(review.promise);
    api.getSpec.mockResolvedValue(reviewed);
    api.generateSpecDraft.mockImplementation(async () => {
      activity.queued = true;
      return { pendingInputId: 'input', runId: null };
    });
    const confirm = screen.getByRole<HTMLButtonElement>('button', { name: '确认' + label });
    await user.click(confirm);
    expect(confirm.disabled).toBe(true);
    await user.click(confirm);
    expect(api.reviewSpecStage).toHaveBeenCalledTimes(1);
    expect(api.generateSpecDraft).not.toHaveBeenCalled();
    await act(async () => review.resolve(reviewed));
    await waitFor(() =>
      expect(api.generateSpecDraft).toHaveBeenCalledWith(
        'project',
        'spec',
        { expectedRevision: 2, stage: next },
        { headers: { 'Idempotency-Key': expect.any(String) } },
      ),
    );
    expect(screen.getByRole('tab', { name: nextLabel }).getAttribute('aria-selected')).toBe('true');
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: '确认' + nextLabel }).disabled,
    ).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: /生成/ }).disabled).toBe(true);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: '保存', exact: true }).disabled,
    ).toBe(true);
  },
);

it('starts only the first dependency-ready new task after confirming the plan', async () => {
  const base = spec.taskPlan[0]!;
  const value: GetSpec200 = {
    ...spec,
    tasks: ['T-01', 'T-02'].map((key) => ({
      key,
      status: 'not_started',
      attemptId: null,
      runId: null,
    })),
    taskPlan: [
      { ...base, dependsOn: ['T-02'] },
      { ...base, key: 'T-02', dependsOn: [] },
    ],
  };
  const { user, current } = await openWorkbench(value);
  const reviewed = {
    ...current,
    reviews: { ...current.reviews, tasks: { revision: 2, reviewerId: 'user', reviewedAt: 'now' } },
  };
  api.reviewSpecStage.mockResolvedValue(reviewed);
  api.getSpec.mockResolvedValue(reviewed);
  api.startSpecTaskAttempt.mockImplementation(async () => {
    activity.queued = true;
    return { pendingInputId: 'input', runId: null };
  });
  await user.click(screen.getByRole('button', { name: '确认任务' }));
  await waitFor(() =>
    expect(api.startSpecTaskAttempt).toHaveBeenCalledWith(
      'project',
      'spec',
      'T-02',
      { expectedRevision: 2 },
      { headers: { 'Idempotency-Key': expect.any(String) } },
    ),
  );
  expect(api.startSpecTaskAttempt).toHaveBeenCalledTimes(1);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '已确认' }).disabled).toBe(true);
  expect(
    firstRunnableTask({
      ...value,
      tasks: value.tasks.map((task) => ({ ...task, status: 'needs_verification' })),
    }),
  ).toBeUndefined();
});

it('does not advance after review validation fails and restores the confirm button', async () => {
  const { user } = await openWorkbench(spec, 'requirements');
  api.reviewSpecStage.mockRejectedValue(
    new ApiError(400, 400, '需求为空', undefined, undefined, { reason: 'SPEC_REQUIREMENTS_EMPTY' }),
  );
  await user.click(screen.getByRole('button', { name: '确认需求' }));
  expect((await screen.findByRole('alert')).textContent).toContain('需求内容');
  await waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '确认需求' }).disabled).toBe(
      false,
    ),
  );
  expect(api.generateSpecDraft).not.toHaveBeenCalled();
  expect(api.startSpecTaskAttempt).not.toHaveBeenCalled();
});

it('retains a successful review and reuses the generation intent when starting the next stage fails', async () => {
  const { user, current } = await openWorkbench(spec, 'requirements');
  const reviewed = {
    ...current,
    reviews: { requirements: { revision: 2, reviewerId: 'user', reviewedAt: 'now' } },
  };
  api.reviewSpecStage.mockResolvedValue(reviewed);
  api.getSpec.mockResolvedValue(reviewed);
  api.generateSpecDraft.mockRejectedValue(new Error('连接中断'));
  await user.click(screen.getByRole('button', { name: '确认需求' }));
  expect((await screen.findByRole('alert')).textContent).toContain('本阶段已确认');
  const first = api.generateSpecDraft.mock.calls[0];
  api.generateSpecDraft.mockImplementation(async () => {
    activity.queued = true;
    return { pendingInputId: 'input', runId: null };
  });
  await user.click(screen.getByRole('button', { name: '重新生成设计' }));
  await waitFor(() => expect(api.generateSpecDraft).toHaveBeenCalledTimes(2));
  expect(api.generateSpecDraft.mock.calls[1]).toEqual(first);
  expect(api.reviewSpecStage).toHaveBeenCalledTimes(1);
});

it('freezes actions throughout queued, running and waiting states and restores them at a terminal state', async () => {
  const { editor, refresh } = await openWorkbench();
  for (const state of ['queued', 'running', 'waiting']) {
    activity.runState = state;
    refresh();
    expect(editor.readOnly).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '确认任务' }).disabled).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: '重新生成任务' }).disabled).toBe(
      true,
    );
  }
  activity.runState = 'failed';
  refresh();
  expect(editor.readOnly).toBe(false);
  expect(screen.getByRole<HTMLButtonElement>('button', { name: '确认任务' }).disabled).toBe(false);
  activity.queued = true;
  refresh();
  expect(editor.readOnly).toBe(true);
  activity.queued = false;
  activity.available = false;
  refresh();
  expect(editor.readOnly).toBe(true);
});

it('keeps the plan confirmed and retries only the task launch with the same intent after an execution error', async () => {
  const value: GetSpec200 = { ...spec, tasks: [{ ...spec.tasks[0]!, status: 'not_started' }] };
  const { user, current } = await openWorkbench(value);
  const reviewed = {
    ...current,
    reviews: { ...current.reviews, tasks: { revision: 2, reviewerId: 'user', reviewedAt: 'now' } },
  };
  api.reviewSpecStage.mockResolvedValue(reviewed);
  api.getSpec.mockResolvedValue(reviewed);
  api.startSpecTaskAttempt.mockRejectedValue(new Error('连接中断'));
  await user.click(screen.getByRole('button', { name: '确认任务' }));
  expect((await screen.findByRole('alert')).textContent).toContain('任务计划已确认');
  const first = api.startSpecTaskAttempt.mock.calls[0];
  api.startSpecTaskAttempt.mockImplementation(async () => {
    activity.queued = true;
    return { pendingInputId: 'input', runId: null };
  });
  await user.click(screen.getByRole('button', { name: '运行任务' }));
  await waitFor(() => expect(api.startSpecTaskAttempt).toHaveBeenCalledTimes(2));
  expect(api.startSpecTaskAttempt.mock.calls[1]).toEqual(first);
  expect(api.reviewSpecStage).toHaveBeenCalledTimes(1);
});
