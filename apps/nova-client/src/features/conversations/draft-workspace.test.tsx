import { StrictMode, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ListRunners200 } from '@/api/generated/projectsAPI.schemas';

const mocks = vi.hoisted(() => ({
  listRunners: vi.fn(),
  refreshRunnerResources: vi.fn(),
  binding: vi.fn(),
  setSelectedSkill: vi.fn(),
}));

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));
vi.mock('@/features/auth', () => ({
  useIdentity: () => ({ identity: { identityId: 'alice' } }),
}));
vi.mock('@/api/generated/runners', () => ({
  listRunners: mocks.listRunners,
  refreshRunnerResources: mocks.refreshRunnerResources,
}));
vi.mock('@/features/projects', () => ({
  useProjectsQuery: () => ({ data: { items: [] } }),
  useProjectQuery: () => ({ data: { name: '新项目' } }),
  useProjectBinding: mocks.binding,
}));
vi.mock('@/features/models', () => ({
  useClientConfig: () => ({ data: { capabilities: { execution: true } } }),
}));
vi.mock('@/features/specs', () => ({
  useStartSpecMutation: () => ({ isPending: false }),
}));
vi.mock('@/features/settings', () => ({
  usePreferences: () => ({
    preferences: { contextPanelOpen: false, chatFullWidth: false },
    update: vi.fn(),
  }),
}));
vi.mock('./use-conversation-composer', () => ({
  useConversationComposer: () => ({
    composer: {},
    backendId: 'nova',
    setSelectedSkill: mocks.setSelectedSkill,
  }),
}));
vi.mock('./chat-lazy', () => ({
  Composer: () => <textarea aria-label="消息" />,
  RemoteExplorer: () => null,
}));
vi.mock('./composer-controls', () => ({
  ComposerGoalHeader: () => null,
  ComposerModelActions: () => null,
  ComposerStartActions: () => null,
}));
vi.mock('./conversation-composer', () => ({ ComposerUploads: () => null }));

import { DraftWorkspace } from './draft-workspace';

function runnerList(capabilities: string[]): ListRunners200 {
  return {
    items: [
      {
        id: 'runner-1',
        runnerId: 'desk-1',
        bootId: 'boot-1',
        workspaceId: 'ws-1',
        capabilities,
        lastSeenAt: new Date().toISOString(),
        revokedAt: null,
        createdAt: new Date().toISOString(),
      },
    ],
  };
}

function mountDraft(mode: 'chat' | 'project') {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <StrictMode>
      <QueryClientProvider client={client}>
        <DraftWorkspace
          mode={mode}
          projectId={mode === 'project' ? 'project-1' : undefined}
          initialRunnerId="runner-1"
        />
      </QueryClientProvider>
    </StrictMode>,
  );
}

beforeEach(() => {
  mocks.listRunners.mockReset();
  mocks.refreshRunnerResources.mockReset().mockResolvedValue({
    status: 'ready',
    revision: 1,
    complete: true,
    online: true,
    writable: false,
    diagnostics: [],
  });
  mocks.binding.mockReturnValue({
    data: { runnerId: 'runner-1', workspaceId: 'ws-1', canonicalCwd: 'project' },
    isPending: false,
    error: null,
  });
});
afterEach(cleanup);

describe('new conversation local resource discovery', () => {
  it.each(['project', 'chat'] as const)(
    'opens a %s draft without refreshing an unsupported Runner',
    async (mode) => {
      mocks.listRunners.mockResolvedValue(runnerList(['exec', 'local_resources.write']));
      mountDraft(mode);

      await screen.findByRole('textbox', { name: '消息' });
      expect(screen.queryByLabelText('执行后端')).toBeNull();
      expect(mocks.listRunners).toHaveBeenCalled();
      expect(mocks.refreshRunnerResources).not.toHaveBeenCalled();
      expect(screen.queryByRole('alert')).toBeNull();
    },
  );

  it('waits for capabilities, then refreshes the bound project once before opening the draft', async () => {
    let resolveRunners: (value: ListRunners200) => void = () => {};
    mocks.listRunners.mockReturnValue(
      new Promise<ListRunners200>((resolve) => {
        resolveRunners = resolve;
      }),
    );
    mountDraft('project');

    await waitFor(() => expect(mocks.listRunners).toHaveBeenCalled());
    expect(screen.queryByRole('textbox', { name: '消息' })).toBeNull();
    expect(mocks.refreshRunnerResources).not.toHaveBeenCalled();

    await act(async () => resolveRunners(runnerList(['local_resources'])));
    await screen.findByRole('textbox', { name: '消息' });
    expect(mocks.refreshRunnerResources).toHaveBeenCalledTimes(1);
    expect(mocks.refreshRunnerResources).toHaveBeenCalledWith('runner-1', {
      scope: 'project',
      workspaceId: 'ws-1',
      relativeDir: 'project',
    });
  });

  it('refreshes only the global scope for a chat draft with a supported Runner', async () => {
    mocks.listRunners.mockResolvedValue(runnerList(['local_resources']));
    mountDraft('chat');

    await screen.findByRole('textbox', { name: '消息' });
    expect(mocks.refreshRunnerResources).toHaveBeenCalledTimes(1);
    expect(mocks.refreshRunnerResources).toHaveBeenCalledWith('runner-1', {
      scope: 'global',
    });
  });
});
