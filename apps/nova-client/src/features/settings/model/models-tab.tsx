import {
  providerTemplates,
  providerModelTemplates,
  legacyModelConfiguration,
  legacyConnectionType,
} from '@nova/agent-ui-contracts/provider-templates';
import { zodResolver } from '@hookform/resolvers/zod';
import { Cpu, Pencil, Plus, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useForm } from 'react-hook-form';
import { useQuery } from '@tanstack/react-query';
import { listUserProviderConnections } from '@/api/generated/models';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorNotice } from '@/components/error-notice';
import { ConfirmationDialog, SettingsDialog } from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { FieldLabel, Input, Select } from '@/lib/form';
import {
  emptyModelProfile,
  modelProfileEditorSchema,
  type ModelProfileEditorFields,
  type ModelProfileForm,
} from './schemas';
import { useModelSettings } from './provider';
import { profileToFormValues, type ModelProfile } from './model-context';

/** 凭据状态文案：服务端目录的凭据由服务端管理；本地配置按是否已带密钥区分。 */
function credentialStateLabel(profile: ModelProfile) {
  if (profile.source === 'server') return '已加密保存';
  if (profile.credential) return '已加载';
  return '需 API Key';
}

/** Manage server-backed model profiles and legacy local configurations. */
export function ModelsTab() {
  const settings = useModelSettings();
  const connectionsQuery = useQuery({
    queryKey: ['model-connections'],
    queryFn: () => listUserProviderConnections(),
    staleTime: Infinity,
  });
  const [templateId, setTemplateId] = useState('');
  const [profileOpen, setProfileOpen] = useState(false);
  const [editing, setEditing] = useState<ModelProfile | null>(null);
  const [deleting, setDeleting] = useState<ModelProfile | null>(null);
  const [saveError, setSaveError] = useState<unknown>(null);
  const form = useForm<ModelProfileEditorFields, unknown, ModelProfileForm>({
    resolver: zodResolver(modelProfileEditorSchema),
    defaultValues: { ...emptyModelProfile(), configurationText: '{"variants":[]}' },
  });
  const connectionType = form.watch('connectionType');
  const modelTemplates = providerModelTemplates.filter(
    ({ providerTemplate }) =>
      providerTemplate.connectionType === connectionType &&
      (!templateId || providerTemplate.id === templateId),
  );

  useEffect(() => {
    if (!profileOpen) return;
    setTemplateId('');
    const values = editing ? profileToFormValues(editing) : emptyModelProfile();
    const legacy = legacyModelConfiguration({ ...values, protocol: values.provider });
    form.reset({
      ...values,
      connectionType:
        values.connectionType ?? legacyConnectionType({ ...values, protocol: values.provider }),
      configurationText: JSON.stringify(
        {
          parameters:
            values.variants == null
              ? { ...legacy.parameters, ...values.parameters }
              : (values.parameters ?? {}),
          providerParameters: values.providerParameters ?? {},
          variants: values.variants ?? legacy.variants,
        },
        null,
        2,
      ),
    });
  }, [profileOpen, editing, form]);

  function openCreate() {
    setSaveError(null);
    setEditing(null);
    setProfileOpen(true);
  }
  function openEdit(profile: ModelProfile) {
    setSaveError(null);
    setEditing(profile);
    setProfileOpen(true);
  }
  async function saveProfile(values: ModelProfileForm) {
    if ((!editing || editing.source === 'local') && !values.credential.trim()) {
      form.setError('credential', { message: '请输入 API Key' });
      return;
    }
    setSaveError(null);
    try {
      const id = await settings.saveProfile(values, editing?.id);
      if (!settings.defaultProfileId) settings.setDefaultProfileId(id);
      setProfileOpen(false);
    } catch (error) {
      setSaveError(error);
    }
  }

  return (
    <>
      <section aria-labelledby="models-title">
        <div className="mb-4 flex items-center justify-between gap-4">
          <div>
            <h2 id="models-title" className="text-lg font-semibold text-slate-900">
              模型配置
            </h2>
            <p className="mt-1 text-sm text-slate-500">
              配置和凭据加密保存在服务端，聊天时可切换模型与推理强度
            </p>
          </div>
          <Button
            variant="default"
            icon={<Plus className="size-4" aria-hidden="true" />}
            onPress={openCreate}
          >
            添加配置
          </Button>
        </div>
        {settings.profiles.length ? (
          <Card className="overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>配置</TableHead>
                  <TableHead>模型</TableHead>
                  <TableHead>Endpoint</TableHead>
                  <TableHead>凭据</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {settings.profiles.map((profile) => {
                  const isDefault = profile.id === settings.defaultProfileId;
                  return (
                    <TableRow key={profile.id}>
                      <TableCell>
                        <div className="flex items-center gap-2">
                          <Cpu className="size-4 text-indigo-600" />
                          <strong>{profile.providerName}</strong>
                          {isDefault && (
                            <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold text-indigo-700">
                              默认
                            </span>
                          )}
                        </div>
                      </TableCell>
                      <TableCell>{profile.model}</TableCell>
                      <TableCell>
                        <span className="block max-w-64 truncate" title={profile.endpoint}>
                          {profile.source === 'server' && !profile.editable
                            ? '服务端模型目录'
                            : profile.endpoint}
                        </span>
                      </TableCell>
                      <TableCell>
                        <span
                          className={
                            profile.source === 'server' || profile.credential
                              ? 'text-emerald-600'
                              : 'text-amber-600'
                          }
                        >
                          {credentialStateLabel(profile)}
                        </span>
                      </TableCell>
                      <TableCell>
                        <div className="flex justify-end gap-1">
                          {(profile.source === 'local' || profile.editable) && (
                            <>
                              <button
                                type="button"
                                className="rounded-lg p-2 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700"
                                aria-label={`编辑 ${profile.providerName}`}
                                onClick={() => openEdit(profile)}
                              >
                                <Pencil className="size-4" aria-hidden="true" />
                              </button>
                              <button
                                type="button"
                                className="rounded-lg p-2 text-slate-400 transition hover:bg-rose-50 hover:text-rose-600"
                                aria-label={`删除 ${profile.providerName}`}
                                onClick={() => {
                                  setSaveError(null);
                                  setDeleting(profile);
                                }}
                              >
                                <Trash2 className="size-4" aria-hidden="true" />
                              </button>
                            </>
                          )}
                          {!isDefault && (
                            <button
                              type="button"
                              className="text-xs font-semibold text-indigo-600 hover:text-indigo-800"
                              onClick={() => settings.setDefaultProfileId(profile.id)}
                            >
                              设为默认
                            </button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>
        ) : (
          <Card className="p-8 text-center">
            <Cpu className="mx-auto size-7 text-slate-300" />
            <p className="mt-3 font-medium text-slate-800">没有可用的模型配置</p>
            <Button className="mt-4" variant="default" onPress={openCreate}>
              添加第一个配置
            </Button>
          </Card>
        )}
        {settings.catalogError != null && (
          <div className="mt-4">
            <ErrorNotice error={settings.catalogError} />
          </div>
        )}
      </section>

      <SettingsDialog
        open={profileOpen}
        onClose={() => {
          if (!settings.saving) setProfileOpen(false);
        }}
        title={editing ? '编辑模型配置' : '添加模型配置'}
        description="配置模型服务地址与凭据，保存后可在会话中选择。"
        size="lg"
        icon={<Cpu />}
        isPending={settings.saving}
        onSubmit={form.handleSubmit(saveProfile)}
        footer={
          <>
            <Button
              type="button"
              variant="ghost"
              disabled={settings.saving}
              onPress={() => setProfileOpen(false)}
            >
              取消
            </Button>
            <Button type="submit" variant="default" disabled={settings.saving}>
              {settings.saving ? '保存中…' : '保存配置'}
            </Button>
          </>
        }
      >
        <div className="space-y-5">
          <FieldLabel label="套用模板" hint="预填地址和推理参数，请按具体模型确认">
            <Select
              defaultValue=""
              onChange={(event) => {
                setTemplateId(event.target.value);
                const template = providerTemplates.find((item) => item.id === event.target.value);
                if (!template) return;
                form.setValue('connectionType', template.connectionType);
                form.setValue('endpoint', template.baseUrl);
                form.setValue(
                  'configurationText',
                  JSON.stringify(
                    {
                      providerParameters: template.parameters,
                      variants: template.suggestedVariants,
                    },
                    null,
                    2,
                  ),
                );
              }}
            >
              <option value="">选择厂商模板（可选）</option>
              {providerTemplates.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.label}
                </option>
              ))}
            </Select>
            {providerTemplates.find((item) => item.id === templateId)?.credentialHint && (
              <p className="text-xs text-slate-500">
                {providerTemplates.find((item) => item.id === templateId)?.credentialHint}
              </p>
            )}
          </FieldLabel>
          <div className="grid gap-5 sm:grid-cols-2">
            <FieldLabel label="配置名称" error={form.formState.errors.providerName?.message}>
              <Input autoFocus placeholder="团队 OpenAI" {...form.register('providerName')} />
            </FieldLabel>
            <FieldLabel label="连接方式" error={form.formState.errors.connectionType?.message}>
              <Select {...form.register('connectionType', { onChange: () => setTemplateId('') })}>
                {(connectionsQuery.data ?? []).map((connection) => (
                  <option key={connection.id} value={connection.id}>
                    {connection.label}
                  </option>
                ))}
              </Select>
            </FieldLabel>
            <div className="sm:col-span-2">
              <FieldLabel
                label="Endpoint"
                hint="HTTPS 或本机 HTTP 地址"
                error={form.formState.errors.endpoint?.message}
              >
                <Input
                  type="url"
                  placeholder="https://api.openai.com/v1"
                  {...form.register('endpoint')}
                />
              </FieldLabel>
            </div>
            <div className="sm:col-span-2">
              <FieldLabel label="套用模型模板" hint="填入模型名、上下文窗口和最大输出，均可修改">
                <Select
                  key={`${templateId}/${connectionType}`}
                  aria-label="套用模型模板"
                  defaultValue=""
                  onChange={(event) => {
                    const template = modelTemplates.find((item) => item.key === event.target.value);
                    if (!template) return;
                    form.setValue('model', template.model.id, { shouldDirty: true });
                    form.setValue('contextWindow', template.model.contextWindow, {
                      shouldDirty: true,
                    });
                    form.setValue('maxOutput', template.model.maxOutput, { shouldDirty: true });
                  }}
                >
                  <option value="">选择具体模型（可选）</option>
                  {modelTemplates.map(({ key, model: preset, providerTemplate }) => (
                    <option key={key} value={key}>
                      {providerTemplate.label} · {preset.id}
                    </option>
                  ))}
                </Select>
              </FieldLabel>
            </div>
            <FieldLabel label="模型名称" error={form.formState.errors.model?.message}>
              <Input placeholder="gpt-5" {...form.register('model')} />
            </FieldLabel>
            <FieldLabel
              label="上下文窗口"
              hint="tokens"
              error={form.formState.errors.contextWindow?.message}
            >
              <Input
                type="number"
                min="1"
                {...form.register('contextWindow', { valueAsNumber: true })}
              />
            </FieldLabel>
            <FieldLabel
              label="最大输出"
              hint="tokens"
              error={form.formState.errors.maxOutput?.message}
            >
              <Input
                type="number"
                min="1"
                {...form.register('maxOutput', { valueAsNumber: true })}
              />
            </FieldLabel>
            <div className="sm:col-span-2">
              <FieldLabel
                label="API Key"
                hint={
                  editing?.source === 'server' ? '留空保留已保存的凭据' : '仅提交到服务端加密保存'
                }
                error={form.formState.errors.credential?.message}
              >
                <Input
                  type="password"
                  autoComplete="off"
                  placeholder="sk-…"
                  {...form.register('credential')}
                />
              </FieldLabel>
            </div>
          </div>
          <FieldLabel
            label="推理档位与高级参数"
            hint="JSON 包含 variants、parameters、providerParameters；不选档位时使用上游默认配置"
            error={form.formState.errors.configurationText?.message}
          >
            <textarea
              {...form.register('configurationText')}
              rows={9}
              className="w-full rounded-lg border border-slate-200 bg-white p-3 font-mono text-xs focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </FieldLabel>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex items-center gap-3 rounded-xl bg-slate-50 p-4 text-sm text-slate-700 ring-1 ring-slate-200">
              <input
                type="checkbox"
                className="size-4 accent-indigo-600"
                {...form.register('supportsTools')}
              />
              支持工具调用
            </label>
            <label className="flex items-center gap-3 rounded-xl bg-slate-50 p-4 text-sm text-slate-700 ring-1 ring-slate-200">
              <input
                type="checkbox"
                className="size-4 accent-indigo-600"
                {...form.register('parallelToolCalls')}
              />
              支持并行工具调用
            </label>
            <label className="flex items-center gap-3 rounded-xl bg-slate-50 p-4 text-sm text-slate-700 ring-1 ring-slate-200">
              <input
                type="checkbox"
                className="size-4 accent-indigo-600"
                {...form.register('supportsImages')}
              />
              支持图片输入
            </label>
          </div>
          {saveError != null && <ErrorNotice error={saveError} />}
        </div>
      </SettingsDialog>

      <ConfirmationDialog
        open={Boolean(deleting)}
        onClose={() => setDeleting(null)}
        title="删除模型配置"
        subject={deleting?.providerName}
        description="配置和保存的凭据会清除，新消息将无法再选择它。已有消息历史会保留。"
        confirmLabel="删除配置"
        pendingLabel="正在删除…"
        isPending={settings.saving}
        error={saveError}
        onConfirm={() => {
          if (!deleting) return;
          void settings
            .deleteProfile(deleting.id)
            .then(() => setDeleting(null))
            .catch(setSaveError);
        }}
      />
    </>
  );
}
