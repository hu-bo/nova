import { ErrorNotice } from '@/components/error-notice';
import { Button } from '@/components/ui/button';
import { useClientConfig } from '@/features/models';
import { useProjectBinding, useProjectQuery, useProjectsQuery } from '@/features/projects';
import { useRunnersQuery } from '@/features/runners';
import { useStartSpecMutation } from '@/features/specs';
import { useEffect, useRef, useState } from 'react';
import { usePreferences } from '@/features/settings';
import { type Attachment, type SkillSelection } from '@nova/agent-ui-contracts';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  AlertTriangle,
  Bug,
  ClipboardList,
  FolderKanban,
  GitPullRequest,
  LoaderCircle,
  MessageCircle,
  Target,
  Terminal,
} from 'lucide-react';
import { Composer, RemoteExplorer } from './chat-lazy';
import {
  ComposerGoalHeader,
  ComposerModelActions,
  ComposerStartActions,
} from './composer-controls';
import { ComposerUploads } from './conversation-composer';
import { ConversationContext } from './conversation-context';
import { ConversationDetailsToggle } from './conversation-details-toggle';
import { UnboundDialog } from './unbound-dialog';
import { useConversationComposer } from './use-conversation-composer';
import { CareerCoachTasks } from './career-coach-tasks';
import { listSkills } from '@/api/generated/skills';
import { errorMessage } from '@/api/api-error';
import { useRefreshRunnerSkillsMutation } from '@/features/skills';

export function DraftWorkspace({
  mode: initialMode,
  projectId: initialProjectId,
  initialRunnerId,
  initialSkillSource,
  initialSpecMode = false,
  careerCoach = false,
  initialSkill,
}: {
  mode: 'chat' | 'project';
  projectId?: string | undefined;
  initialRunnerId?: string | undefined;
  initialSkillSource?: 'runner-global' | 'runner-project' | undefined;
  initialSpecMode?: boolean;
  careerCoach?: boolean;
  initialSkill?: SkillSelection | undefined;
}) {
  const navigate = useNavigate();
  const [selectedProjectId, setSelectedProjectId] = useState('');
  const projectId = initialProjectId || selectedProjectId || undefined;
  const mode = projectId ? 'project' : initialMode;
  const projects = useProjectsQuery();
  const startSpec = useStartSpecMutation();
  const binding = useProjectBinding(mode === 'project' && projectId ? projectId : null);
  const project = useProjectQuery(projectId ?? null);
  const config = useClientConfig();
  const ctl = useConversationComposer({
    conversationId: null,
    mode,
    projectId,
    binding: mode === 'project' ? (binding.data ?? null) : null,
    isRunning: false,
    initialSpecMode,
    careerCoach,
    initialSkill,
    startingSpec: startSpec.isPending,
    onStartSpec: async (input) => {
      if (!projectId) throw new Error('请选择项目。');
      const spec = await startSpec.mutateAsync({ projectId, ...input });
      await navigate({
        to: '/specs/$id',
        params: { id: spec.id },
        search: { projectId },
        replace: true,
      });
    },
    pendingInputs: [],
    onCreated: (id, skill) =>
      void navigate({
        to: '/conversations/$id',
        params: { id },
        search: skill ? { skill } : {},
        replace: true,
      }),
  });
  const { mutateAsync: refreshRunnerSkills } = useRefreshRunnerSkillsMutation();
  const { setSelectedSkill } = ctl;
  const runners = useRunnersQuery();
  const [localScanAttempt, setLocalScanAttempt] = useState(0);
  const [localScanState, setLocalScanState] = useState<'pending' | 'ready' | 'stale' | 'error'>('pending');
  const [localScanError, setLocalScanError] = useState<string | null>(null);
  const [localSkillNotice, setLocalSkillNotice] = useState<string | null>(null);
  const localScanPromise = useRef<{ key: string; promise: ReturnType<typeof refreshRunnerSkills> } | null>(null);
  const localScanRunnerId = mode === 'project' ? binding.data?.runnerId ?? null : initialRunnerId ?? null;
  const supportsLocalResources = runners.data?.items
    .find((runner) => runner.id === localScanRunnerId)
    ?.capabilities.includes('local_resources');
  const localScanKey = localScanRunnerId
    ? [mode, projectId ?? '', localScanRunnerId, binding.data?.workspaceId ?? '', binding.data?.canonicalCwd ?? ''].join('|')
    : null;
  useEffect(() => {
    if (mode === 'project' && projectId && binding.isPending) return;
    if (mode === 'project' && projectId && binding.error) {
      setLocalScanState('ready');
      return;
    }
    if (!localScanRunnerId || !localScanKey) {
      setLocalScanState('ready');
      return;
    }
    if (runners.isPending) return;
    if (!supportsLocalResources) {
      setLocalScanState('ready');
      return;
    }
    const existing = localScanPromise.current;
    let promise = existing?.key === localScanKey ? existing.promise : undefined;
    if (!promise) {
      promise = refreshRunnerSkills({
        runnerId: localScanRunnerId,
        body:
          mode === 'project' && binding.data?.workspaceId && binding.data.canonicalCwd
            ? {
                scope: 'project',
                workspaceId: binding.data.workspaceId,
                relativeDir: binding.data.canonicalCwd,
              }
            : { scope: 'global' },
      });
      localScanPromise.current = { key: localScanKey, promise };
    }
    let cancelled = false;
    setLocalScanState('pending');
    setLocalScanError(null);
    setLocalSkillNotice(null);
    void promise
      .then(async (result) => {
        if (cancelled) return;
        if (result.status === 'ready' && result.complete && initialSkill && initialSkillSource) {
          const catalog = await listSkills({
            limit: 100,
            source: initialSkillSource,
            ...(mode === 'project' && projectId ? { projectId } : { runnerId: localScanRunnerId }),
          });
          const refreshedSelection = catalog.items.find((item) => item.id === initialSkill.id);
          if (refreshedSelection?.source === 'runner-global' || refreshedSelection?.source === 'runner-project')
            setSelectedSkill({ id: refreshedSelection.id, version: refreshedSelection.version });
          else {
            setSelectedSkill(null);
            setLocalSkillNotice('刷新后的本地目录中已没有该技能，已清除预选。');
          }
        }
        if (cancelled) return;
        setLocalScanState(result.status === 'ready' && result.complete ? 'ready' : 'stale');
        if (!(result.status === 'ready' && result.complete))
          setLocalScanError('目录扫描未完整接受；可以重试，或继续使用已接受的技能快照。');
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLocalScanState('error');
        setLocalScanError(errorMessage(error));
      });
    return () => {
      cancelled = true;
    };
  }, [
    binding.data?.canonicalCwd,
    binding.data?.runnerId,
    binding.data?.workspaceId,
    binding.error,
    binding.isPending,
    setSelectedSkill,
    initialSkill,
    initialSkillSource,
    localScanAttempt,
    localScanKey,
    localScanRunnerId,
    mode,
    projectId,
    refreshRunnerSkills,
    runners.isPending,
    supportsLocalResources,
  ]);
  const { preferences } = usePreferences();
  const unbound = mode === 'project' && !binding.isPending && !binding.data && !binding.error;
  function retryLocalSkillScan() {
    localScanPromise.current = null;
    setLocalScanAttempt((attempt) => attempt + 1);
  }

  if (localScanState === 'pending')
    return (
      <div role="status" className="grid h-dvh place-items-center bg-white p-6 text-center">
        <div>
          <LoaderCircle className="mx-auto mb-3 animate-spin text-slate-500" size={22} aria-hidden="true" />
          <p className="text-sm font-medium text-slate-700">正在准备本地技能目录…</p>
          <p className="mt-1 text-xs text-slate-500">目录接受完成后，才会开放本次对话的技能选择。</p>
        </div>
      </div>
    );
  if ((localScanState === 'stale' || localScanState === 'error') && localScanError)
    return (
      <div role="alert" className="grid h-dvh place-items-center bg-white p-6 text-center">
        <div className="max-w-md">
          <p className="text-sm font-medium text-slate-800">本地技能目录暂不可用</p>
          <p className="mt-2 text-sm text-slate-600">{localScanError}</p>
          <div className="mt-4 flex justify-center gap-2">
            <Button variant="outline" onPress={retryLocalSkillScan}>重试扫描</Button>
            <Button variant="secondary" onPress={() => setLocalScanState('ready')}>继续使用已接受快照</Button>
          </div>
        </div>
      </div>
    );
  function start(prompt?: string, plan = false, goal = false) {
    if (plan) {
      ctl.setSpecArmed(false);
      ctl.setExecutionMode('plan');
    }
    if (goal) {
      ctl.setSpecArmed(false);
      ctl.setGoalArmed(true);
    }
    if (prompt)
      ctl.composer.onTextChange?.(
        ctl.composer.value?.trim() ? ctl.composer.value + '\n\n' + prompt : prompt,
      );
    document
      .querySelector<HTMLTextAreaElement>('.conversation-workspace .nova-composer-textarea')
      ?.focus();
  }
  let heading = '今天想推进什么？';
  let description = '从一个问题、一个计划，或一个明确的目标开始。';
  if (mode === 'project') {
    heading = '一起推进这个项目';
    description = project.data?.name ?? '项目会话';
  }
  if (ctl.chatAgent) {
    heading = '求职教练';
    description = '粘贴简历和岗位描述，一起改写简历或逐题练习面试。';
  }
  return (
    <div
      data-chat-width={preferences.chatFullWidth ? 'full' : undefined}
      className={
        'conversation-workspace nova-start-workspace grid h-dvh min-h-0 grid-rows-[auto_minmax(0,1fr)] bg-white ' +
        (preferences.contextPanelOpen ? 'xl:grid-cols-[minmax(0,1fr)_280px]' : '')
      }
    >
      <header className="col-span-full flex h-12 min-w-0 items-center justify-between gap-3 border-b border-slate-200 pr-4 pl-16 lg:pl-6">
        <p className="min-w-0 truncate text-sm font-semibold text-slate-800">
          {project.data?.name ? project.data.name + ' / 新会话' : '新会话'}
        </p>
        <ConversationDetailsToggle />
      </header>
      <div className="nova-start-main min-h-0 overflow-y-auto px-5 pb-10 sm:px-8">
        <div
          className={`mx-auto w-full pt-12 sm:pt-[clamp(3rem,15vh,8rem)] ${preferences.chatFullWidth ? '' : 'max-w-3xl'}`}
        >
          <header className="mb-7 text-center">
            <h1 className="text-2xl font-medium tracking-tight text-slate-800 sm:text-3xl">
              {heading}
            </h1>
            <p className="mt-3 text-sm leading-6 text-slate-500">{description}</p>
          </header>
          <div className="mb-3 flex min-w-0 items-center gap-2 text-xs text-slate-500">
            {projectId ? (
              <Link
                to="/projects/$id"
                params={{ id: projectId }}
                className="flex min-w-0 items-center gap-2 hover:text-accent"
              >
                <FolderKanban size={14} />
                <span className="truncate">{project.data?.name ?? '项目'}</span>
                <span className="truncate text-slate-500">{binding.data?.canonicalCwd}</span>
              </Link>
            ) : (
              <>
                <MessageCircle size={14} />
                <span>新会话</span>
              </>
            )}
            {ctl.selectedRemote && (
              <span className="ml-auto flex min-w-0 items-center gap-1">
                <Terminal size={13} />
                <span className="truncate">{ctl.selectedRemote.name}</span>
              </span>
            )}
          </div>
          {binding.error && (
            <div className="mb-3">
              <ErrorNotice error={binding.error} onRetry={() => void binding.refetch()} />
            </div>
          )}
          {unbound && projectId && !ctl.specArmed && (
            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 px-3 py-2 text-xs text-slate-500">
              <AlertTriangle size={14} />
              先为项目绑定 Runner 或 SSH 远程环境。
              <Link
                to="/projects/$id"
                params={{ id: projectId }}
                className="font-medium text-accent"
              >
                配置项目环境
              </Link>
            </div>
          )}
          {ctl.specArmed && !initialProjectId && (
            <label className="mb-3 block text-xs text-muted-foreground">
              Spec 所属项目
              <select
                aria-label="Spec 所属项目"
                className="mt-2 w-full rounded-lg border bg-surface px-3 py-2.5 text-sm"
                value={projectId ?? ''}
                onChange={(event) => setSelectedProjectId(event.target.value)}
              >
                <option value="">选择项目</option>
                {projects.data?.items.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <ComposerUploads controller={ctl} />
          {mode === 'project' && !initialSpecMode && (
            <label className="mb-3 flex items-center gap-3 text-xs text-slate-500">
              执行后端
              <select
                aria-label="执行后端"
                className="rounded-lg border bg-surface px-3 py-2 text-sm"
                value={ctl.backendId}
                disabled={ctl.sending}
                onChange={(event) => ctl.changeBackend(event.target.value === 'opencode' ? 'opencode' : 'nova')}
              >
                <option value="nova">Nova</option>
                <option value="opencode" disabled={!binding.data?.runnerId}>OpenCode</option>
              </select>
              {ctl.openCode && <span>使用执行机配置的模型与凭据</span>}
            </label>
          )}
          <div className="nova-chat">
            <Composer<Attachment>
              {...ctl.composer}
              isRunning={false}
              onSubmit={ctl.submit}
              toolbarStart={<ComposerStartActions controller={ctl} />}
              toolbarEnd={<ComposerModelActions controller={ctl} />}
              headerContent={<ComposerGoalHeader controller={ctl} />}
            />
          </div>
          {ctl.error != null && (
            <div className="mt-3">
              <ErrorNotice error={ctl.error} />
            </div>
          )}
          {ctl.skillCatalogError && <ErrorNotice error={ctl.skillCatalogError} />}
          {localSkillNotice && (
            <p role="status" className="mt-3 text-center text-xs text-amber-700">{localSkillNotice}</p>
          )}
          {ctl.agentCatalogError && (
            <p role="status" className="mt-3 text-center text-[11px] text-slate-500">
              Agent 目录暂时无法读取，技能选择不受影响。
            </p>
          )}
          {ctl.skillModeNotice && (
            <p
              role="status"
              className="mt-3 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-800 ring-1 ring-amber-200"
            >
              {ctl.skillModeNotice}
            </p>
          )}
          {ctl.chatAgent && <CareerCoachTasks onSelect={start} includeFinish={false} />}
          {!ctl.chatAgent && !ctl.openCode && (
            <>
              <div
                className="mx-auto mt-5 flex max-w-2xl flex-wrap justify-center gap-2"
                aria-label="快捷任务"
              >
                <Button
                  variant="secondary"
                  onPress={() => start('请帮助我理解当前项目的结构、关键模块和工作流程。', true)}
                >
                  <FolderKanban size={14} />
                  理解项目
                </Button>
                <Button
                  variant="secondary"
                  aria-pressed={ctl.specArmed}
                  onPress={() => {
                    ctl.setSpecArmed(true);
                    ctl.setGoalArmed(false);
                    document
                      .querySelector<HTMLTextAreaElement>(
                        '.conversation-workspace .nova-composer-textarea',
                      )
                      ?.focus();
                  }}
                >
                  <ClipboardList size={14} />
                  Spec 模式
                </Button>
                <Button variant="secondary" onPress={() => start('请帮我定位并分析这个问题：')}>
                  <Bug size={14} />
                  排查问题
                </Button>
                <Button
                  variant="secondary"
                  onPress={() =>
                    start('请审查当前修改，重点检查正确性、边界情况和可维护性。', true)
                  }
                >
                  <GitPullRequest size={14} />
                  代码审查
                </Button>
                <Button variant="secondary" onPress={() => start(undefined, false, true)}>
                  <Target size={14} />
                  设定目标
                </Button>
              </div>
              <p className="mt-5 text-center text-[11px] text-slate-500">
                Enter 发送 · Shift+Enter 换行 · /goal 设置目标 · /plan 切换规划
              </p>
            </>
          )}
          {config.data && !config.data.capabilities.execution && (
            <p role="status" className="mt-3 text-center text-[11px] text-slate-500">
              执行服务待就绪，当前发送会保存消息和所选配置。
            </p>
          )}
          {config.error && (
            <div className="mt-3">
              <ErrorNotice error={config.error} onRetry={() => void config.refetch()} />
            </div>
          )}
        </div>
      </div>
      {preferences.contextPanelOpen && (
        <aside className="hidden min-h-0 overflow-y-auto border-l border-slate-200 p-4 xl:block">
          <ConversationContext controller={ctl} />
        </aside>
      )}
      {ctl.explorerProps && <RemoteExplorer {...ctl.explorerProps} />}
      {ctl.unboundOpen && projectId && (
        <UnboundDialog projectId={projectId} onClose={ctl.closeUnbound} />
      )}
    </div>
  );
}
