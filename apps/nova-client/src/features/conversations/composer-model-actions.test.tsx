import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ModelProfile } from '@/features/settings';
import { ComposerModelActions } from './composer-model-actions';
import type { ConversationComposerController } from './use-conversation-composer';

vi.mock('@/features/models', () => ({
  ModelPicker: ({ profiles, value }: { profiles: ModelProfile[]; value: string }) => (
    <button type="button" aria-label="选择模型">
      {profiles.find((profile) => profile.id === value)?.model ?? '选择模型'}
    </button>
  ),
}));
vi.mock('./composer-option-menu', () => ({
  ComposerOptionMenu: ({ label }: { label: string }) => <button type="button">{label}</button>,
}));

const profile = { id: 'server:m-1', model: 'qwen-coder', providerName: 'Acme' } as ModelProfile;

function controller(overrides: Partial<ConversationComposerController>): ConversationComposerController {
  return {
    backendId: 'nova',
    openCode: false,
    chatAgent: false,
    sending: false,
    executionMode: 'build',
    specSession: false,
    specArmed: false,
    canStartSpec: true,
    modelProfiles: [profile],
    modelProfileId: profile.id,
    modelLoading: false,
    changeModel: vi.fn(),
    reasoningEfforts: [{ value: '', label: '默认参数' }],
    reasoningEffort: '',
    changeReasoning: vi.fn(),
    ...overrides,
  } as ConversationComposerController;
}

afterEach(() => cleanup());

describe('ComposerModelActions', () => {
  it('SSH/OpenCode 会话使用 Nova 模型下拉，不再提供手输框', () => {
    render(<ComposerModelActions controller={controller({ openCode: true, backendId: 'opencode' })} />);
    expect(screen.getByRole('button', { name: '选择模型' }).textContent).toBe('qwen-coder');
    expect(screen.queryByRole('textbox', { name: 'OpenCode 模型' })).toBeNull();
    // OpenCode 不支持 Nova 推理强度；Agent 模式菜单仍保留（仅 Build）。
    expect(screen.queryByText('推理强度')).toBeNull();
    expect(screen.getByText('Agent 模式')).toBeDefined();
  });

  it('Nova 会话同时提供推理强度菜单', () => {
    render(
      <ComposerModelActions
        controller={controller({
          reasoningEfforts: [
            { value: '', label: '默认参数' },
            { value: 'high', label: '高' },
          ],
        })}
      />,
    );
    expect(screen.getByRole('button', { name: '选择模型' })).toBeDefined();
    expect(screen.getByText('推理强度')).toBeDefined();
  });
});
