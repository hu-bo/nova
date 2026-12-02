import { providerTemplates, legacyConnectionType } from "@nova/agent-ui-contracts/provider-templates";
import { zodResolver } from "@hookform/resolvers/zod";
import { ListBox, Select } from "@heroui/react";
import { LoaderCircle } from "lucide-react";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Controller, useForm } from "react-hook-form";
import { providerSchema, type ProviderFormValues, type ProviderFormFields } from "../provider-form.schema";
import { useProviderCredentialCopy } from "../provider-credential";
import { CredentialCopyIcon } from "./credential-copy-icon";
import { formFeedbackFrom, type CreateProvider, type Provider, type UpdateProvider } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Dialog, dialogFooterClass } from "@/components/ui/dialog";
import { FieldLabel, Input, fieldInputClass } from "@/components/ui/form";
import { providerConnectionQueryOptions } from "../provider-queries";
import { ErrorState } from "@/components/ui/feedback";

export function ProviderForm({
  open,
  provider,
  pending,
  onClose,
  onSubmit,
}: {
  open: boolean;
  provider: Provider | null;
  pending: boolean;
  onClose: () => void;
  onSubmit: (input: CreateProvider | UpdateProvider) => Promise<unknown>;
}) {
  const editing = provider !== null;
  const adaptersQuery = useQuery(providerConnectionQueryOptions());
  const adapters = adaptersQuery.data ?? [];
  const defaultAdapter = adapters[0];
  const legacyConnection = legacyConnectionType({
    adapterId: provider?.adapterId,
    protocol: provider?.protocol,
    reasoningFormat: "none",
  });
  const dialogDescription = editing ? "留空凭据字段即可保留当前密钥。" : "配置官方或中转商的连接地址与凭据。";
  const [formError, setFormError] = useState<string | null>(null);
  const [templateId, setTemplateId] = useState<string | null>(null);
  const { copy, pendingId, copiedId } = useProviderCredentialCopy();
  const {
    register,
    handleSubmit,
    control,
    reset,
    setValue,
    getValues,
    setError,
    formState: { errors },
  } = useForm<ProviderFormFields, unknown, ProviderFormValues>({
    resolver: zodResolver(providerSchema),
    resetOptions: { keepDirtyValues: true },
    values: provider
      ? {
          connectionType: provider.connectionType ?? legacyConnection,
          parameters: JSON.stringify(provider.parameters ?? {}, null, 2),
          name: provider.name,
          baseUrl: provider.baseUrl,
          credential: "",
          enabled: provider.enabled,
          isPublic: provider.isPublic,
        }
      : {
          connectionType: defaultAdapter?.id ?? "openai-compatible",
          parameters: "{}",
          name: "",
          baseUrl: defaultAdapter?.defaultBaseURL ?? "",
          credential: "",
          enabled: true,
          isPublic: false,
        },
  });

  const close = () => {
    if (pending) return;
    setFormError(null);
    setTemplateId(null);
    reset();
    onClose();
  };
  const submit = handleSubmit(async (values) => {
    const adapter = adapters.find((item) => item.id === values.connectionType);
    if (!adapter && !editing) {
      setError("connectionType", { message: "请选择连接方式" });
      return;
    }
    if (!editing && !values.credential.trim()) {
      setError("credential", { message: "请输入访问凭据" });
      return;
    }
    setFormError(null);
    const credential = values.credential.trim();
    const shared = {
      connectionType: values.connectionType,
      parameters: values.parameters,
      name: values.name.trim(),
      baseUrl: values.baseUrl,
      isPublic: values.isPublic,
    };
    let input: CreateProvider | UpdateProvider;
    if (editing) {
      input = credential ? { ...shared, credential } : { ...shared };
    } else {
      input = { ...shared, credential, enabled: values.enabled };
    }
    try {
      await onSubmit(input);
      setTemplateId(null);
      reset();
      onClose();
    } catch (error) {
      const feedback = formFeedbackFrom(error);
      for (const [field, message] of Object.entries(feedback.fieldErrors))
        setError(field as keyof ProviderFormValues, { message });
      setFormError(feedback.message);
    }
  });

  return (
    <Dialog
      open={open}
      title={editing ? "编辑 Provider" : "添加 Provider"}
      description={dialogDescription}
      onClose={close}
      size="md"
    >
      <form onSubmit={submit} className="min-w-0 space-y-3.5 text-foreground">
        {formError && (
          <div className="rounded-md bg-danger-soft p-2.5 text-xs text-danger ring-1 ring-danger/25" role="alert">
            {formError}
          </div>
        )}
        {adaptersQuery.error && <ErrorState error={adaptersQuery.error} onRetry={() => void adaptersQuery.refetch()} />}
        <FieldLabel label="套用模板" hint="只预填草稿，所有字段均可继续修改">
          <Select
            aria-label="套用模板"
            selectedKey={templateId}
            placeholder="选择厂商模板（可选）"
            onSelectionChange={(key) => {
              const template = providerTemplates.find((item) => item.id === key);
              if (!template) return;
              setTemplateId(template.id);
              setValue("connectionType", template.connectionType, { shouldDirty: true });
              setValue("baseUrl", template.baseUrl, { shouldDirty: true });
              setValue("parameters", JSON.stringify(template.parameters, null, 2), { shouldDirty: true });
              if (!getValues("name")) setValue("name", template.label, { shouldDirty: true });
            }}
          >
            <Select.Trigger className={fieldInputClass}>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                {providerTemplates.map((template) => (
                  <ListBox.Item key={template.id} id={template.id} textValue={template.label}>
                    {template.label}
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>
        </FieldLabel>
        {providerTemplates.find((item) => item.id === templateId)?.credentialHint && (
          <p className="text-xs text-muted-foreground">
            {providerTemplates.find((item) => item.id === templateId)?.credentialHint}
          </p>
        )}
        <FieldLabel
          label="连接方式"
          hint="按实际 API 协议选择，可自定义 Base URL"
          error={errors.connectionType?.message}
        >
          <Controller
            control={control}
            name="connectionType"
            render={({ field }) => (
              <Select
                aria-label="连接方式"
                selectedKey={field.value || null}
                placeholder="请选择连接方式"
                isDisabled={adaptersQuery.isPending}
                onSelectionChange={(key) => {
                  const next = adapters.find((item) => item.id === key);
                  if (!next) return;
                  const previous = adapters.find((item) => item.id === field.value);
                  const baseURL = getValues("baseUrl");
                  if (!baseURL || baseURL === previous?.defaultBaseURL)
                    setValue("baseUrl", next.defaultBaseURL, { shouldValidate: true });
                  field.onChange(next.id);
                }}
              >
                <Select.Trigger
                  className={`${fieldInputClass} w-full min-w-0 overflow-hidden whitespace-nowrap data-[open]:border-accent`}
                >
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    {adapters.map((adapter) => (
                      <ListBox.Item key={adapter.id} id={adapter.id} textValue={adapter.label}>
                        {adapter.label}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
            )}
          />
        </FieldLabel>
        <div className="grid min-w-0 gap-3 md:grid-cols-2">
          <FieldLabel label="名称" error={errors.name?.message}>
            <Input
              {...register("name")}
              data-initial-focus
              placeholder="例如 Nova Production"
              autoFocus
              className={fieldInputClass}
            />
          </FieldLabel>
          <FieldLabel label="Base URL" hint="必须为 HTTPS" error={errors.baseUrl?.message}>
            <Input
              {...register("baseUrl")}
              type="url"
              placeholder="https://api.example.com/v1"
              spellCheck={false}
              className={fieldInputClass}
            />
          </FieldLabel>
        </div>
        <details className="rounded-md border border-border p-2.5">
          <summary className="cursor-pointer text-xs font-medium text-foreground">高级请求参数</summary>
          <FieldLabel
            label="连接默认参数"
            hint="JSON：options、body、headers；不填写凭据"
            error={errors.parameters?.message}
          >
            <textarea {...register("parameters")} rows={5} className={`${fieldInputClass} mt-2 h-auto font-mono`} />
          </FieldLabel>
        </details>
        <FieldLabel
          label={editing ? "替换凭据" : "访问凭据"}
          hint={editing ? undefined : "保存后仅展示掩码"}
          error={errors.credential?.message}
        >
          <Input
            {...register("credential")}
            type="password"
            autoComplete="new-password"
            placeholder={editing ? "留空保持不变" : "输入 API key"}
            spellCheck={false}
            className={fieldInputClass}
          />
        </FieldLabel>
        {editing && (
          <div className="-mt-2 flex items-center gap-2 text-[11px] text-muted-foreground">
            <span>
              当前 <span className="font-mono">{provider.credentialMasked}</span>
            </span>
            <button
              type="button"
              onClick={() => void copy(provider.id)}
              aria-label="复制当前密钥"
              disabled={pendingId === provider.id}
              className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-medium text-accent transition-colors hover:bg-surface-tertiary disabled:opacity-60"
            >
              <CredentialCopyIcon copied={copiedId === provider.id} pending={pendingId === provider.id} />
              {copiedId === provider.id ? "已复制" : "复制密钥"}
            </button>
          </div>
        )}
        {!editing && (
          <label className="flex items-start gap-2.5 rounded-md bg-surface-secondary px-2.5 py-2 ring-1 ring-border">
            <input
              {...register("enabled")}
              type="checkbox"
              className="mt-0.5 size-4 shrink-0 accent-[color:var(--accent)]"
            />
            <span>
              <span className="block text-xs font-semibold text-ink-soft">创建后立即启用</span>
              <span className="mt-0.5 block text-[11px] leading-5 text-muted-foreground">
                仅在地址与凭据已经确认可用时启用。
              </span>
            </span>
          </label>
        )}
        <label className="flex items-start gap-2.5 rounded-md bg-surface-secondary px-2.5 py-2 ring-1 ring-border">
          <input
            {...register("isPublic")}
            type="checkbox"
            className="mt-0.5 size-4 shrink-0 accent-[color:var(--accent)]"
          />
          <span>
            <span className="block text-xs font-semibold text-ink-soft">公开给所有用户</span>
            <span className="mt-0.5 block text-[11px] leading-5 text-muted-foreground">
              关闭时只有创建该 Provider 的账号能在模型列表中使用它。
            </span>
          </span>
        </label>
        <div className={dialogFooterClass}>
          <Button type="button" size="sm" onPress={close} isDisabled={pending}>
            取消
          </Button>
          <Button
            type="submit"
            variant="primary"
            size="sm"
            isDisabled={pending || adaptersQuery.isPending || adaptersQuery.isError}
          >
            {pending && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
            {pending ? "正在保存" : "保存 Provider"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
