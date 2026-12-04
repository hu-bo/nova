import { useEffect, useMemo, useRef, useState } from 'react';
import type {
  ChatComposerConfig,
  ChatQueuedMessage,
  ComposerAgentSelection,
  ComposerAttachment,
  ComposerSkill,
  ComposerSubmission,
  RemoteExplorerProps,
} from '@nova/chat-ui';
import { z } from 'zod';
import type {
  Attachment,
  AgentProfile,
  Configuration,
  InputBlock,
  QueuedInput,
  SkillSelection,
} from '@nova/agent-ui-contracts';
import {
  CHAT_AGENT_PROFILE,
  supportsExecutionMode,
  executionBudgetSchema,
  projectBackendId,
} from '@nova/agent-ui-contracts';
import {
  EXECUTION_MODES,
  MODE_COMMANDS,
  isExecutionMode,
  isModeCommand,
  type ExecutionMode,
} from './execution-modes';
import {
  useAgentCatalogQuery,
  useSkillCatalogQuery,
  type SkillEnvironmentFilters,
} from '@/features/skills';
import { summariseRunnerFiles } from '@/api/generated/runners';
import { summariseRemoteFiles } from '@/api/generated/remotes';
import { syncProjectOpenCodeModels } from '@/api/generated/projects';
import type {
  GetConversationSnapshot200,
  GetProjectBinding200,
} from '@/api/generated/projectsAPI.schemas';
import { ApiError } from '@/api/api-error';
import { useIdentity } from '@/features/auth';
import { useUploadQueue, IMAGE_ACCEPT } from '@/features/attachments';
import { loadRunnerDirectory } from '@/features/runners';
import {
  loadRemoteDirectory,
  relativeRemotePath,
  resolveRemotePath,
  useRemoteConnectionsQuery,
} from '@/features/remotes';
import { useClientConfig } from '@/features/models';
import { LocalStore } from '@/lib/local-store';
import { uuid } from '@/lib/uuid';
import { useModelSettings } from '@/features/settings';
import type { ModelThinkingLevel } from '@/features/settings';
import {
  useAppendPendingInputMutation,
  useCreateConversationMutation,
  useRemovePendingInputMutation,
  useSteerPendingInputMutation,
  useUpdateConversationExecutionModeMutation,
} from './conversation.queries';
import { readDraft, saveDraft } from './draft-storage';

type PendingInput = QueuedInput;
const LEGACY_MODEL_STORE = new LocalStore('nova_selected_model_profile', '');
const LEGACY_REASONING_STORE = new LocalStore('nova_selected_reasoning_effort', '');
const REASONING_LABELS: Record<string, string> = {
  off: '关闭',
  low: '低',
  medium: '中',
  high: '高',
  max: '最大',
};
// 首词命令入口：goal/spec 是会话开关，plan/build/auto 映射执行模式表.
const COMPOSER_COMMAND_PATTERN = /^\/(goal|plan|build|spec|auto)(?:\s+|$)/;
type DraftOptions = {
  executionMode: ExecutionMode;
  specArmed?: boolean;
  goalArmed: boolean;
  maxIterations: number;
  acceptanceCriteria: string;
};
const summarySchema = z.array(
  z.object({
    path: z.string(),
    size: z.number().nonnegative(),
    sha256: z.string().regex(/^[a-f0-9]{64}$/i),
    mtime: z.string().datetime(),
  }),
);
type SummaryItem = z.infer<typeof summarySchema>[number];

/** SSH 与 Runner 两种目录的差异点：展示名、引用与失败文案；流程本身只保留一份实现。 */
interface DirectoryAttachmentsSource {
  title: string;
  initialPath: string;
  selectedPaths: string[];
  loadDirectory: RemoteExplorerProps['loadDirectory'];
  summarise: (paths: string[]) => Promise<{ items: unknown }>;
  displayName: (item: SummaryItem) => string;
  describe?: (name: string) => string;
  makeRef: (item: SummaryItem) => Attachment['ref'];
  failureMessage: string;
}

/** 统一的「浏览目录 → 摘要校验 → 去重合并 → 关闭」附件选择流程；原先 SSH/Runner 两分支各写一遍。 */
function buildAttachmentsExplorer(
  source: DirectoryAttachmentsSource,
  state: {
    open: boolean;
    close: () => void;
    append: (files: ComposerAttachment<Attachment>[]) => void;
    fail: (error: unknown) => void;
  },
): RemoteExplorerProps {
  return {
    open: state.open,
    onClose: state.close,
    mode: 'file',
    multiple: true,
    title: source.title,
    initialPath: source.initialPath,
    selectedPaths: source.selectedPaths,
    loadDirectory: source.loadDirectory,
    onConfirm: async (entries) => {
      try {
        const result = await source.summarise(entries.map((entry) => entry.path));
        const verified = summarySchema.parse(result.items);
        state.append(
          verified.map((item): ComposerAttachment<Attachment> => {
            const name = source.displayName(item);
            return {
              id: uuid(),
              name,
              description: source.describe ? source.describe(name) : name,
              metadata: {
                ref: source.makeRef(item),
                name,
                mimeType: 'text/plain',
                size: item.size,
                sha256: item.sha256,
              },
            };
          }),
        );
        state.close();
      } catch (cause) {
        state.fail(cause);
        throw new Error(source.failureMessage, { cause });
      }
    },
  };
}

export interface ConversationComposerOptions {
  conversationId: string | null;
  mode: 'chat' | 'project';
  projectId?: string | undefined;
  specSession?: boolean;
  initialSpecMode?: boolean;
  careerCoach?: boolean;
  initialSkill?: SkillSelection | undefined;
  contextEpoch?: number;
  startingSpec?: boolean;
  onStartSpec?: (input: { message: string; configuration: Configuration }) => Promise<void>;
  binding: GetProjectBinding200 | null;
  runtime?: Configuration | undefined;
  goal?: GetConversationSnapshot200['goal'] | undefined;
  isRunning: boolean;
  steeringEnabled?: boolean | undefined;
  pendingInputs: PendingInput[];
  contextUsage?: { estimatedInputTokens: number; maxInputTokens: number } | undefined;
  onCreated?: ((id: string, skill: SkillSelection | null) => void) | undefined;
  onClearContext?: (() => void) | undefined;
}

export function useConversationComposer(options: ConversationComposerOptions) {
  const {
    conversationId,
    mode,
    projectId,
    binding,
    runtime,
    isRunning,
    pendingInputs,
    contextUsage,
    onCreated,
    onClearContext,
  } = options;
  const { identity } = useIdentity();
  const backendId = mode === 'project' ? projectBackendId(binding) : (runtime?.backendId ?? 'nova');
  const openCode = backendId === 'opencode';
  const [selectedSkill, setSelectedSkill] = useState<SkillSelection | null>(
    options.initialSkill ?? null,
  );
  const [selectedAgent, setSelectedAgent] = useState<ComposerAgentSelection | null>(null);
  // 技能目录不再只在 chatAgent 会话开放：每条输入可显式携带至多一个用户技能（§3 末段）。
  const supportsSkills = !options.specSession;
  // chatAgent = 求职聊天兼容分支（文本-only）；引用分支 Agent 按普通会话处理，工具面由服务端解析。
  const chatAgent =
    supportsSkills &&
    (Boolean(options.careerCoach) ||
      (runtime?.agentProfile !== undefined && !('refId' in runtime.agentProfile)));
  const initializedSkill = useRef(Boolean(options.initialSkill));
  const previousEpoch = useRef(options.contextEpoch);
  const catalogFilters = useMemo<SkillEnvironmentFilters>(() => {
    if (conversationId) return { conversationId };
    if (projectId)
      return {
        projectId,
        backendId: openCode ? 'opencode' : 'nova',
        mode: openCode ? 'build' : (runtime?.mode ?? 'build'),
      };
    return {};
  }, [conversationId, projectId, openCode, runtime?.mode]);
  const skillCatalog = useSkillCatalogQuery(catalogFilters, { enabled: supportsSkills });
  const agentCatalog = useAgentCatalogQuery(catalogFilters, {
    enabled: supportsSkills && !openCode,
  });
  const skillItems = useMemo(
    () => skillCatalog.data?.pages.flatMap((page) => page.items) ?? [],
    [skillCatalog.data],
  );
  useEffect(() => {
    if (!initializedSkill.current && options.careerCoach && skillCatalog.data) {
      initializedSkill.current = true;
      const skill = skillItems.find((item) => item.id === 'nova.career-coach');
      if (skill) setSelectedSkill({ id: skill.id, version: skill.version });
    }
  }, [options.careerCoach, skillCatalog.data, skillItems]);
  useEffect(() => {
    if (previousEpoch.current !== options.contextEpoch) {
      setSelectedSkill(null);
      setSelectedAgent(null);
    }
    previousEpoch.current = options.contextEpoch;
  }, [options.contextEpoch]);
  const config = useClientConfig();
  const modelSettings = useModelSettings();
  const remoteCatalog = useRemoteConnectionsQuery();
  const draftId =
    conversationId ?? 'new:' + (options.careerCoach ? 'career' : mode) + ':' + (projectId ?? '');
  const accountId = identity!.identityId;
  const modelStore = useMemo(
    () => new LocalStore('nova_selected_model_profile:' + accountId, LEGACY_MODEL_STORE.get()),
    [accountId],
  );
  const reasoningStore = useMemo(
    () =>
      new LocalStore('nova_selected_reasoning_effort:' + accountId, LEGACY_REASONING_STORE.get()),
    [accountId],
  );
  const optionStore = useMemo(
    () =>
      new LocalStore<DraftOptions | null>(
        'nova_composer_options:' + accountId + ':' + draftId,
        null,
      ),
    [accountId, draftId],
  );
  const [storedOptions] = useState(() => optionStore.get());
  const [text, setText] = useState(() => readDraft(accountId, draftId));
  const [storedExecutionMode, setExecutionMode] = useState<ExecutionMode>(() => {
    if (conversationId && runtime?.mode) return runtime.mode;
    const stored = storedOptions?.executionMode;
    if (stored && isExecutionMode(stored)) return stored;
    return runtime?.mode ?? 'build';
  });
  const executionMode = openCode ? 'build' : storedExecutionMode;
  useEffect(() => {
    if (conversationId && runtime?.mode) setExecutionMode(runtime.mode);
  }, [conversationId, runtime?.mode]);
  const [budgetLimits, setBudgetLimits] = useState({
    maxSteps: runtime?.budget?.maxSteps?.toString() ?? '',
    maxToolCalls: runtime?.budget?.maxToolCalls?.toString() ?? '',
  });
  useEffect(() => {
    setBudgetLimits({
      maxSteps: runtime?.budget?.maxSteps?.toString() ?? '',
      maxToolCalls: runtime?.budget?.maxToolCalls?.toString() ?? '',
    });
  }, [runtime?.budget?.maxSteps, runtime?.budget?.maxToolCalls]);
  const parsedBudget = executionBudgetSchema.safeParse({
    maxSteps: budgetLimits.maxSteps.trim() ? Number(budgetLimits.maxSteps) : undefined,
    maxToolCalls: budgetLimits.maxToolCalls.trim() ? Number(budgetLimits.maxToolCalls) : undefined,
  });
  const executionBudget =
    parsedBudget.success &&
    (parsedBudget.data.maxSteps !== undefined || parsedBudget.data.maxToolCalls !== undefined)
      ? parsedBudget.data
      : undefined;
  const [specArmed, setSpecArmed] = useState(
    options.initialSpecMode ?? storedOptions?.specArmed ?? false,
  );
  const [goalArmed, setGoalArmed] = useState(storedOptions?.goalArmed ?? false);
  const [maxIterations, setMaxIterations] = useState(storedOptions?.maxIterations ?? 10);
  const [acceptanceCriteria, setAcceptanceCriteria] = useState(
    storedOptions?.acceptanceCriteria ?? '',
  );
  const [goalDialogOpen, setGoalDialogOpen] = useState(false);
  const [explorerOpen, setExplorerOpen] = useState(false);
  const [remote, setRemote] = useState<ComposerAttachment<Attachment>[]>([]);
  const [error, setError] = useState<unknown>(null);
  const [unboundOpen, setUnboundOpen] = useState(false);
  const [steeringId, setSteeringId] = useState<string | null>(null);
  const create = useCreateConversationMutation();
  const append = useAppendPendingInputMutation(conversationId);
  const updateExecutionMode = useUpdateConversationExecutionModeMutation(conversationId);
  const remove = useRemovePendingInputMutation(conversationId);
  const steer = useSteerPendingInputMutation(conversationId);
  const uploads = useUploadQueue();
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const sending =
    create.isPending ||
    append.isPending ||
    updateExecutionMode.isPending ||
    modelSettings.saving ||
    Boolean(options.startingSpec);
  const remoteConnectionId =
    mode === 'project' ? (binding?.remoteConnectionId ?? '') : (runtime?.remoteConnectionId ?? '');
  const selectedRemote = remoteCatalog.data?.items.find((entry) => entry.id === remoteConnectionId);
  const usesRemoteFiles = mode === 'project' || Boolean(remoteConnectionId);
  const ready = uploads.entries.flatMap((entry): ComposerAttachment<Attachment>[] =>
    entry.status === 'ready' && entry.attachment
      ? [
          {
            id: entry.id,
            name: entry.file.name,
            metadata: entry.attachment,
            description: '已上传并校验',
          },
        ]
      : [],
  );
  const attachments = [...remote, ...ready];
  const blocked = uploads.entries.some((entry) => entry.status !== 'ready');
  const [storedProfileId, setStoredProfileId] = useState(() =>
    runtime?.modelId ? 'server:' + runtime.modelId : modelStore.get(),
  );
  const [storedReasoning, setStoredReasoning] = useState(
    () => runtime?.reasoningEffort ?? reasoningStore.get(),
  );
  function resolveModelProfileId(): string {
    if (modelSettings.profiles.some((profile) => profile.id === storedProfileId))
      return storedProfileId;
    if (modelSettings.profiles.some((profile) => profile.id === modelSettings.defaultProfileId))
      return modelSettings.defaultProfileId;
    return modelSettings.profiles[0]?.id ?? '';
  }
  const modelProfileId = resolveModelProfileId();
  const selectedProfile = modelSettings.profiles.find((profile) => profile.id === modelProfileId);
  const modelOptions = useMemo(
    () =>
      modelSettings.profiles.map((profile) => ({
        value: profile.id,
        label: profile.model + ' (' + profile.providerName + ')',
      })),
    [modelSettings.profiles],
  );
  const reasoningEfforts = useMemo(
    () => [
      { value: '', label: '默认参数' },
      ...(selectedProfile?.variants ?? []).map((variant) => ({
        value: variant.id,
        label: variant.label ?? REASONING_LABELS[variant.id] ?? variant.id,
      })),
    ],
    [selectedProfile?.variants],
  );
  const reasoningEffort = reasoningEfforts.some((entry) => entry.value === storedReasoning)
    ? storedReasoning
    : '';

  useEffect(() => {
    optionStore.set({
      executionMode,
      specArmed,
      goalArmed,
      maxIterations,
      acceptanceCriteria,
    });
  }, [optionStore, executionMode, specArmed, goalArmed, maxIterations, acceptanceCriteria]);
  useEffect(() => {
    if (runtime?.modelId) setStoredProfileId('server:' + runtime.modelId);
  }, [runtime?.modelId]);

  function changeText(value: string) {
    setText(value);
    saveDraft(accountId, draftId, value);
  }
  function changeModel(id: string) {
    modelStore.set(id);
    setStoredProfileId(id);
    // SSH/OpenCode：切换即下发 Nova 目录到执行机，远程默认模型与界面保持一致；执行前还会再同步一次防漂移。
    if (openCode && projectId)
      void (async () => {
        const modelId = await modelSettings.resolveModelId(id);
        await syncProjectOpenCodeModels(projectId, { modelId });
      })().catch((error: unknown) =>
        setError(
          error instanceof ApiError
            ? error
            : new ApiError(502, 'OPENCODE_MODEL_SYNC_FAILED', '模型配置下发失败，执行前会自动重试。'),
        ),
      );
  }
  function changeReasoning(value: string) {
    reasoningStore.set(value);
    setStoredReasoning(value);
  }

  function changeConversationExecutionMode(nextMode: ExecutionMode) {
    if (!supportsExecutionMode(backendId, nextMode)) return;
    const previousMode = executionMode;
    setSpecArmed(false);
    setExecutionMode(nextMode);
    if (!conversationId || nextMode === previousMode) return;
    void updateExecutionMode.mutateAsync(nextMode).catch((cause: unknown) => {
      setExecutionMode(previousMode);
      setError(cause);
    });
  }

  /** 本次提交携带的 Agent profile：本地选择优先；其次延续会话已有 profile；求职草稿兜底 chat 常量。 */
  function resolveAgentProfile(): AgentProfile | null {
    if (openCode) return null;
    if (selectedAgent) return selectedAgent;
    if (runtime?.agentProfile) return runtime.agentProfile;
    if (options.careerCoach) return CHAT_AGENT_PROFILE;
    return null;
  }

  const skills = useMemo<ComposerSkill[]>(
    () =>
      [
        {
          id: 'goal',
          command: 'goal',
          label: '设置目标',
          description: '把下一条消息作为目标，持续推进并记录完成标准',
        },
        ...Object.keys(MODE_COMMANDS)
          .filter(isModeCommand)
          .map((name) => ({
            id: name,
            command: name,
            label: '切换 ' + EXECUTION_MODES[name].label + ' 模式',
            description: EXECUTION_MODES[name].description,
          })),
        ...(!conversationId
          ? [
              {
                id: 'spec',
                command: 'spec',
                label: '切换 Spec 模式',
                description: '发送首条需求后打开规格工作台',
              },
            ]
          : []),
        ...(conversationId
          ? [{ id: 'clear', command: 'clear', label: '清除上下文', disabled: isRunning }]
          : []),
      ].filter(
        (skill) =>
          (!options.specSession || !['goal', 'build', 'auto'].includes(skill.id)) &&
          (!chatAgent || skill.id === 'clear') &&
          (!openCode || skill.id === 'clear' || skill.id === 'build'),
      ),
    [conversationId, isRunning, options.specSession, chatAgent, openCode],
  );

  async function submit(submission: ComposerSubmission<Attachment>): Promise<boolean> {
    setError(null);
    let message = submission.text.trim();
    if (
      openCode &&
      (submission.attachments.length ||
        submission.files.length ||
        /^\/(goal|spec|plan|auto)(?:\s|$)/.test(message))
    ) {
      setError(
        new ApiError(
          409,
          'OPENCODE_CAPABILITY_UNAVAILABLE',
          'OpenCode 目前支持 Build 文字对话与纯正文技能。',
        ),
      );
      return false;
    }
    let requestedModeChange: ExecutionMode | undefined;
    let modePersisted = false;
    if (
      chatAgent &&
      (COMPOSER_COMMAND_PATTERN.test(message) ||
        submission.attachments.length ||
        submission.files.length)
    ) {
      setError(new ApiError(409, 'CHAT_TEXT_ONLY', '求职会话支持文字对话，请粘贴简历和岗位描述。'));
      return false;
    }
    let nextMode: ExecutionMode = options.specSession ? 'plan' : executionMode;
    let startsGoal = !openCode && !chatAgent && goalArmed;
    let startsSpec = !openCode && !chatAgent && !conversationId && specArmed;
    const command = COMPOSER_COMMAND_PATTERN.exec(message);
    if (command) {
      const name = command[1]!;
      message = message.slice(command[0].length).trim();
      if (name === 'spec' && conversationId) {
        setError(
          new ApiError(
            409,
            'SPEC_NEW_CONVERSATION_REQUIRED',
            '请在新会话中选择 Spec 模式开始一份规格。',
          ),
        );
        return false;
      }
      if (name === 'spec' && !conversationId) {
        startsSpec = true;
        startsGoal = false;
        setSpecArmed(true);
        setGoalArmed(false);
      } else if (name === 'goal') {
        startsSpec = false;
        setSpecArmed(false);
        startsGoal = true;
        setGoalArmed(true);
      } else if (isModeCommand(name)) {
        startsSpec = false;
        setSpecArmed(false);
        nextMode = MODE_COMMANDS[name];
        requestedModeChange = nextMode;
        setExecutionMode(nextMode);
      }
      if (!message) {
        changeText('');
        if (requestedModeChange && conversationId) {
          try {
            await updateExecutionMode.mutateAsync(requestedModeChange);
            modePersisted = true;
          } catch (cause) {
            setExecutionMode(executionMode);
            setError(cause);
          }
        }
        return false;
      }
    }
    if ((!message && !submission.attachments.length) || message.length > 32000) {
      setError(new ApiError(400, 400, '请输入消息，正文最多 32000 字符。'));
      return false;
    }
    if (options.specSession && (nextMode !== 'plan' || startsGoal)) {
      setError(
        new ApiError(
          409,
          'SPEC_SESSION_RESTRICTED',
          '规格会话使用 Plan 讨论；请从任务卡片发起 Build 执行。',
        ),
      );
      return false;
    }
    if (startsSpec && !projectId) {
      setError(new ApiError(400, 'SPEC_PROJECT_REQUIRED', '请选择本次 Spec 所属的项目。'));
      return false;
    }
    if (startsSpec && (submission.attachments.length || submission.files.length)) {
      setError(
        new ApiError(
          400,
          'SPEC_TEXT_REQUIRED',
          '请先使用文字需求启动 Spec；附件可在专用会话中继续补充。',
        ),
      );
      return false;
    }
    if (mode === 'project' && !binding && !options.specSession && !startsSpec) {
      setUnboundOpen(true);
      return false;
    }
    if (startsGoal && options.goal && options.goal.status !== 'completed') {
      setError(new ApiError(409, 'GOAL_ALREADY_EXISTS', '请先完成或移除当前目标，再设置新目标。'));
      return false;
    }
    if (blocked) return false;
    if (submission.files.length) {
      if (usesRemoteFiles) {
        setError(new ApiError(400, 400, '请从远程工作目录选择附件。'));
        return false;
      }
      if (!config.data?.capabilities.uploads) {
        setError(new ApiError(503, 503, '附件上传服务尚未就绪。'));
        return false;
      }
      uploads.add(submission.files);
      return false;
    }
    try {
      if (requestedModeChange && conversationId) {
        await updateExecutionMode.mutateAsync(requestedModeChange);
        modePersisted = true;
      }
      const profileId = submission.model ?? modelProfileId;
      const profile = modelSettings.profiles.find((entry) => entry.id === profileId);
      const requestedEffort = submission.reasoningEffort ?? reasoningEffort;
      if (!openCode && !parsedBudget.success)
        throw new ApiError(400, 400, '执行预算需要填写正整数，留空表示不限制。');
      const agentProfileConfig = resolveAgentProfile();
      const runConfig: Configuration = {
        backendId,
        ...(!openCode && executionBudget ? { budget: executionBudget } : {}),
        ...(agentProfileConfig ? { agentProfile: agentProfileConfig } : {}),
        modelId: await modelSettings.resolveModelId(profileId),
        reasoningEffort:
          !openCode && profile?.thinkingLevels.includes(requestedEffort as ModelThinkingLevel)
            ? (requestedEffort as ModelThinkingLevel)
            : undefined,
        mode: chatAgent || startsSpec ? 'plan' : nextMode,
        remoteConnectionId: !chatAgent ? remoteConnectionId || undefined : undefined,
      };
      if (!openCode && config.data?.capabilities.execution && !runConfig.modelId)
        throw new ApiError(400, 'MODEL_REQUIRED', '请先选择或配置一个模型。');
      const payload = submission.attachments.map((item) => item.metadata);
      const blocks: InputBlock[] = [
        ...(message ? [{ id: 'text', type: 'text' as const, text: message }] : []),
        ...payload.map((attachment, index): InputBlock => {
          const id = 'attachment:' + index;
          if (attachment.ref.kind === 'image') {
            if (!attachment.mimeType.startsWith('image/'))
              throw new ApiError(400, 'INVALID_IMAGE_ATTACHMENT', '图片附件缺少有效的图片类型。');
            return { id, type: 'image', attachment };
          }
          if (attachment.mimeType.startsWith('image/'))
            throw new ApiError(400, 'INVALID_IMAGE_ATTACHMENT', '图片附件缺少有效的签名地址。');
          return { id, type: 'file', attachment };
        }),
      ];
      const goal = startsGoal
        ? { objective: message, maxIterations, acceptanceCriteria }
        : undefined;
      if (startsSpec) {
        if (!options.onStartSpec)
          throw new ApiError(400, 'SPEC_UNAVAILABLE', '当前页面无法启动 Spec。');
        await options.onStartSpec({ message, configuration: runConfig });
        saveDraft(accountId, draftId, '');
        setText('');
        setSpecArmed(false);
        optionStore.set(null);
      } else if (conversationId) {
        // 每条输入显式提交本次选择的技能；不从上条或缓存静默继承（§3 末段），服务端负责准入。
        await append.mutateAsync({
          blocks,
          mode: 'next_run',
          configuration: runConfig,
          ...(selectedSkill ? { skill: selectedSkill } : {}),
          ...(goal ? { goal } : {}),
        });
      } else {
        const conversation = await create.mutateAsync({
          mode,
          ...(mode === 'project' && projectId ? { projectId } : {}),
          configuration: runConfig,
          ...(goal ? { goal } : {}),
          initialInput: { blocks, ...(selectedSkill ? { skill: selectedSkill } : {}) },
        });
        saveDraft(accountId, draftId, '');
        setText('');
        optionStore.set(null);
        onCreated?.(conversation.id, selectedSkill);
      }
      uploads.clear();
      setRemote([]);
      setGoalArmed(false);
      return true;
    } catch (cause) {
      if (requestedModeChange && !modePersisted) setExecutionMode(executionMode);
      setError(cause);
      return false;
    }
  }

  function invokeSkill(skill: ComposerSkill) {
    if (skill.id === 'goal') {
      setSpecArmed(false);
      if (options.goal && options.goal.status !== 'completed') setGoalDialogOpen(true);
      else setGoalArmed(true);
    } else if (skill.id === 'spec') {
      setSpecArmed(true);
      setGoalArmed(false);
    } else if (skill.id === 'plan') {
      changeConversationExecutionMode('plan');
    } else if (skill.id === 'build') {
      changeConversationExecutionMode('build');
    } else if (skill.id === 'auto') {
      changeConversationExecutionMode('auto');
    } else if (skill.id === 'clear') onClearContext?.();
  }
  const canSteer = isRunning && options.steeringEnabled === true;
  const queuedMessages = useMemo<ChatQueuedMessage[]>(
    () =>
      pendingInputs.map((input) => ({
        id: input.id,
        text: input.input.blocks
          .map((block) => (block.type === 'text' ? block.text : block.attachment.name))
          .join(' '),
        isSteering: input.input.mode === 'steer' || steeringId === input.id,
        canSteer:
          canSteer &&
          input.state === 'queued' &&
          !input.runId &&
          input.input.mode === 'next_run' &&
          input.input.blocks.every((block) => block.type === 'text'),
      })),
    [pendingInputs, steeringId, canSteer],
  );
  function removeQueued(inputId: string) {
    remove.mutate(inputId);
  }
  async function steerQueued(inputId: string) {
    if (!queuedMessages.some((item) => item.id === inputId && item.canSteer) || steeringId) return;
    setSteeringId(inputId);
    setError(null);
    try {
      await steer.mutateAsync(inputId);
    } catch (cause) {
      setError(cause);
    } finally {
      setSteeringId(null);
    }
  }
  function addAttachment() {
    setError(null);
    if (remoteConnectionId) {
      if (!selectedRemote) {
        setError(new ApiError(409, 'REMOTE_UNAVAILABLE', '请先配置并验证 SSH 连接。'));
        return;
      }
      setExplorerOpen(true);
    } else if (mode === 'project') {
      if (!binding?.runnerId) {
        setUnboundOpen(true);
        return;
      }
      if (!config.data?.capabilities.remoteFiles) {
        setError(new ApiError(503, 503, 'Runner 文件服务尚未就绪。'));
        return;
      }
      setExplorerOpen(true);
    } else if (config.data?.capabilities.uploads) fileInputRef.current?.click();
    else setError(new ApiError(503, 503, '附件上传服务尚未就绪。'));
  }
  const sshRoot = selectedRemote?.rootPath ?? '';
  const runnerId = binding?.runnerId;
  const appendRemoteFiles = (files: ComposerAttachment<Attachment>[]) =>
    setRemote((current) =>
      [
        ...current,
        ...files.filter((file) => !current.some((existing) => existing.name === file.name)),
      ].slice(0, 32),
    );
  const explorerState = {
    open: explorerOpen,
    close: () => setExplorerOpen(false),
    append: appendRemoteFiles,
    fail: (cause: unknown) => setError(cause),
  };
  function buildExplorerProps(): RemoteExplorerProps | undefined {
    if (remoteConnectionId && selectedRemote) {
      return buildAttachmentsExplorer(
        {
          title: '从 SSH 远程添加附件',
          initialPath: '/',
          selectedPaths: remote.flatMap((item) =>
            item.metadata.ref.kind === 'ssh'
              ? [resolveRemotePath(sshRoot, item.metadata.ref.path)]
              : [],
          ),
          loadDirectory: (path, signal) => loadRemoteDirectory(remoteConnectionId, path, signal),
          summarise: (paths) => summariseRemoteFiles(remoteConnectionId, { paths }),
          displayName: (item) => relativeRemotePath(sshRoot, item.path),
          describe: (name) => 'SSH · ' + name,
          makeRef: (item) => ({ kind: 'ssh', remoteConnectionId, path: item.path }),
          failureMessage: '无法读取远程文件摘要，请重试。',
        },
        explorerState,
      );
    }
    if (mode === 'project' && binding && runnerId) {
      return buildAttachmentsExplorer(
        {
          title: '从项目 Runner 添加附件',
          initialPath: binding.canonicalCwd,
          selectedPaths: remote.flatMap((item) =>
            item.metadata.ref.kind === 'runner' ? [item.metadata.ref.path] : [],
          ),
          loadDirectory: (path, signal) => loadRunnerDirectory(runnerId, path, signal),
          summarise: (paths) => summariseRunnerFiles(runnerId, { paths }),
          displayName: (item) => item.path,
          makeRef: (item) => ({
            kind: 'runner',
            runnerId,
            workspaceId: binding.workspaceId,
            path: item.path,
          }),
          failureMessage: '无法获取文件摘要，请重试。',
        },
        explorerState,
      );
    }
    return undefined;
  }
  const explorerProps = buildExplorerProps();

  const inputHint = supportsSkills ? '@ 选择技能，/ 使用命令…' : '/ 使用命令…';
  let placeholder = '想规划、实现或讨论什么？' + inputHint;
  if (isRunning) {
    placeholder = '继续补充任务，发送后进入队列…';
  } else if (executionMode === 'plan') {
    placeholder = '先分析和制定计划，' + inputHint;
  } else if (executionMode === 'auto') {
    placeholder = 'Auto 模式：写入与命令直接执行，无需确认…';
  } else if (goalArmed) {
    placeholder = '描述一个明确、可验证的目标…';
  }
  if (chatAgent) placeholder = '粘贴简历和岗位描述，或输入 @ 选择技能…';

  const selectedCatalogSkill = useMemo(
    () =>
      skillItems.find(
        (item) => item.id === selectedSkill?.id && item.version === selectedSkill.version,
      ) ?? null,
    [skillItems, selectedSkill],
  );
  /** Plan 与技能允许模式的冲突提示：优先展示服务端 mode_not_allowed 文案，再按 allowedModes 提示切换；准入仍由服务端二次校验。 */
  function resolveSkillModeNotice(): string | null {
    if (!selectedSkill || !selectedCatalogSkill || executionMode !== 'plan') return null;
    const modeReason = selectedCatalogSkill.applicability.reasons.find(
      (reason) => reason.code === 'mode_not_allowed',
    );
    if (modeReason) return modeReason.message + '；请切换到 Build 或 Auto 模式后再发送。';
    if (!selectedCatalogSkill.requirements.allowedModes.includes('plan'))
      return '该技能需要写入或执行能力，Plan 模式不可用；请切换到 Build 或 Auto 模式后再发送。';
    return null;
  }
  const skillModeNotice = resolveSkillModeNotice();

  const composer: ChatComposerConfig<Attachment> = {
    value: text,
    onTextChange: changeText,
    ...(!chatAgent && !openCode ? { onFilesSelected: (files: File[]) => uploads.add(files) } : {}),
    disabled: sending,
    submitDisabled: blocked || (chatAgent && skillCatalog.isPending),
    // 粘贴/选择文件默认开启，不随 capabilities.uploads（服务端 MINIO .env 配置）静默禁用；
    // 存储未就绪时由上传队列把服务端 503 明确展示为单条失败，可重试。
    allowFiles: !chatAgent && !openCode,
    accept: IMAGE_ACCEPT,
    attachments,
    onAttachmentsChange: (next) => {
      const ids = new Set(next.map((item) => item.id));
      setRemote((current) => current.filter((item) => ids.has(item.id)));
      for (const entry of uploads.entries)
        if (entry.status === 'ready' && !ids.has(entry.id)) uploads.remove(entry.id);
    },
    ...(!chatAgent && !openCode ? { onAttachmentButtonClick: addAttachment } : {}),
    models: modelOptions,
    model: modelProfileId,
    onModelChange: changeModel,
    reasoningEfforts: openCode ? [] : reasoningEfforts,
    reasoningEffort,
    onReasoningEffortChange: changeReasoning,
    skills,
    onSkillInvoke: invokeSkill,
    productSkills: supportsSkills ? skillItems : undefined,
    selectedProductSkill: selectedSkill,
    onProductSkillChange: (skill) => {
      setSelectedSkill(skill);
      if (skill) {
        setSpecArmed(false);
        setGoalArmed(false);
      }
    },
    agents: supportsSkills && !openCode ? (agentCatalog.data?.items ?? []) : [],
    selectedAgent,
    onAgentChange: supportsSkills
      ? (agent) => {
          setSelectedAgent(agent);
          if (agent) {
            setSpecArmed(false);
            setGoalArmed(false);
          }
        }
      : undefined,
    contextUsage,
    placeholder,
  };
  return {
    backendId,
    openCode,
    chatAgent,
    selectedSkill,
    setSelectedSkill,
    selectedAgent,
    setSelectedAgent,
    skillModeNotice,
    skillCatalogError: skillCatalog.error,
    agentCatalogError: agentCatalog.error,
    specSession: Boolean(options.specSession),
    canStartSpec: !conversationId && !openCode,
    specArmed,
    setSpecArmed,
    composer,
    submit,
    uploads,
    fileInputRef,
    blocked,
    sending,
    error,
    queuedMessages,
    removeQueued,
    steerQueued,
    isSteering: steeringId !== null,
    removeError: remove.error,
    explorerProps,
    unboundOpen,
    closeUnbound: () => setUnboundOpen(false),
    mode,
    binding,
    projectId,
    executionMode,
    setExecutionMode,
    changeExecutionMode: changeConversationExecutionMode,
    budgetLimits,
    setBudgetLimits,
    executionBudget,
    budgetValid: parsedBudget.success,
    modelProfileId,
    modelProfiles: modelSettings.profiles,
    modelLoading: modelSettings.catalogLoading,
    changeModel,
    reasoningEfforts,
    reasoningEffort,
    changeReasoning,
    remoteConnectionId,
    selectedRemote,
    goal: options.goal,
    goalArmed,
    setGoalArmed,
    maxIterations,
    setMaxIterations,
    acceptanceCriteria,
    setAcceptanceCriteria,
    goalDialogOpen,
    setGoalDialogOpen,
  };
}
export type ConversationComposerController = ReturnType<typeof useConversationComposer>;
