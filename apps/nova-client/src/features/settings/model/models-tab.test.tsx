import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SettingsDialogProps } from '@/components/ui/dialog/settings-dialog';
import { ModelSettingsContext, type ModelSettingsValue } from './model-context';
import { ModelsTab } from './models-tab';
import { emptyModelProfile, type ModelProfileForm } from './schemas';

vi.mock('@/components/ui/dialog', () => ({
  SettingsDialog: ({ open, onSubmit, children, footer }: SettingsDialogProps) =>
    open ? (
      <form onSubmit={onSubmit}>
        {children}
        {footer}
      </form>
    ) : null,
  ConfirmationDialog: () => null,
}));

afterEach(cleanup);

function mountModels(profiles: ModelSettingsValue['profiles'] = []) {
  const saveProfile = vi.fn<(profile: ModelProfileForm, id?: string) => Promise<string>>(
    async () => 'saved',
  );
  const settings: ModelSettingsValue = {
    profiles,
    defaultProfileId: '',
    defaultRunnerId: '',
    setDefaultProfileId: vi.fn(),
    setDefaultRunnerId: vi.fn(),
    saveProfile,
    deleteProfile: vi.fn(),
    resolveModelId: vi.fn(),
    saving: false,
    catalogLoading: false,
    catalogError: null,
  };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(
    ['model-connections'],
    [
      { id: 'openai-compatible', label: 'OpenAI Compatible Chat' },
      { id: 'anthropic', label: 'Anthropic Messages' },
      { id: 'gemini', label: 'Gemini' },
    ],
  );
  render(
    <QueryClientProvider client={client}>
      <ModelSettingsContext value={settings}>
        <ModelsTab />
      </ModelSettingsContext>
    </QueryClientProvider>,
  );
  return saveProfile;
}

describe('private model capacity templates', () => {
  it('prefills the subscription model capacity and saves manual overrides with custom connection parameters', async () => {
    const user = userEvent.setup();
    const save = mountModels();
    await user.click(screen.getByRole('button', { name: '添加配置' }));
    await user.selectOptions(
      screen.getByRole('combobox', { name: /套用模板/ }),
      'minimax-coding-plan',
    );
    const presets = screen.getByRole('combobox', { name: '套用模型模板' });
    expect(presets.querySelector('option[value="qianwen-token-plan/qwen3.8-flash"]')).toBeNull();
    await user.type(screen.getByRole('textbox', { name: /配置名称/ }), '我的 MiniMax');
    await user.type(screen.getByLabelText(/API Key/, { selector: 'input' }), 'subscription-key');
    const endpoint = screen.getByRole('textbox', { name: /Endpoint/ });
    await user.clear(endpoint);
    await user.type(endpoint, 'https://custom.example/anthropic');
    const configuration = screen.getByRole('textbox', { name: /推理档位与高级参数/ });
    const configurationText = JSON.stringify({
      providerParameters: { headers: { 'x-project': 'custom' } },
      variants: [{ id: 'high', parameters: { body: { output_config: { effort: 'high' } } } }],
    });
    await user.clear(configuration);
    await user.click(configuration);
    await user.paste(configurationText);
    await user.selectOptions(presets, 'minimax-coding-plan/MiniMax-M3.1-Flash');
    expect(screen.getByRole('textbox', { name: /模型名称/ })).toHaveProperty(
      'value',
      'MiniMax-M3.1-Flash',
    );
    const context = screen.getByRole('spinbutton', { name: /上下文窗口/ });
    const output = screen.getByRole('spinbutton', { name: /最大输出/ });
    expect(context).toHaveProperty('value', '1000000');
    expect(output).toHaveProperty('value', '524288');
    expect(configuration).toHaveProperty('value', configurationText);
    await user.clear(context);
    await user.type(context, '900000');
    await user.clear(output);
    await user.type(output, '65536');
    await user.click(screen.getByRole('button', { name: '保存配置' }));
    expect(screen.queryAllByRole('alert').map((alert) => alert.textContent)).toEqual([]);
    await waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect(save.mock.calls[0]![0]).toMatchObject({
      model: 'MiniMax-M3.1-Flash',
      connectionType: 'anthropic',
      endpoint: 'https://custom.example/anthropic',
      credential: 'subscription-key',
      contextWindow: 900000,
      maxOutput: 65536,
      providerParameters: { headers: { 'x-project': 'custom' } },
      variants: [{ id: 'high', parameters: { body: { output_config: { effort: 'high' } } } }],
    });
  });

  it('preserves saved capacity on edit and on connection changes until a model template is selected', async () => {
    const user = userEvent.setup();
    mountModels([
      {
        ...emptyModelProfile(),
        id: 'profile',
        source: 'server',
        editable: true,
        providerName: '已有配置',
        model: 'qwen3.8-flash',
        contextWindow: 750000,
        maxOutput: 32768,
      },
    ]);
    await user.click(screen.getByRole('button', { name: '编辑 已有配置' }));
    expect(screen.getByRole('spinbutton', { name: /上下文窗口/ })).toHaveProperty(
      'value',
      '750000',
    );
    expect(screen.getByRole('spinbutton', { name: /最大输出/ })).toHaveProperty('value', '32768');
    await user.selectOptions(
      screen.getByRole('combobox', { name: /套用模板/ }),
      'qianwen-token-plan',
    );
    await user.selectOptions(screen.getByRole('combobox', { name: /连接方式/ }), 'gemini');
    expect(screen.getByRole('spinbutton', { name: /上下文窗口/ })).toHaveProperty(
      'value',
      '750000',
    );
    expect(screen.getByRole('spinbutton', { name: /最大输出/ })).toHaveProperty('value', '32768');
    const presets = screen.getByRole('combobox', { name: '套用模型模板' });
    expect(presets.querySelector('option[value="qianwen-token-plan/qwen3.8-flash"]')).toBeNull();
    await user.selectOptions(presets, 'gemini/gemini-3.8-flash');
    expect(screen.getByRole('spinbutton', { name: /上下文窗口/ })).toHaveProperty(
      'value',
      '1048576',
    );
    expect(screen.getByRole('spinbutton', { name: /最大输出/ })).toHaveProperty('value', '65536');
  });
});
