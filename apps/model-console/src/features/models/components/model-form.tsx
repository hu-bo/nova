import { zodResolver } from "@hookform/resolvers/zod";
import { ListBox, Select } from "@heroui/react";
import { LoaderCircle } from "lucide-react";
import { useState } from "react";
import { Controller, useFieldArray, useForm } from "react-hook-form";
import { useQuery } from "@tanstack/react-query";
import { modelSchema, type ModelFormFields, type ModelFormValues } from "../model-form.schema";
import { providerModelTemplates, providerTemplates } from "@nova/agent-ui-contracts/provider-templates";
import { findModelMetadata, formFeedbackFrom, type CreateModel, type Model, type Provider } from "@/api/client";
import { Button } from "@/components/ui/button";
import { Dialog, dialogFooterClass } from "@/components/ui/dialog";
import { FieldLabel, Input, fieldInputClass } from "@/components/ui/form";
import { toModelInput } from "@/features/models/model-input";

const defaults: ModelFormValues = {
  publicName: "",
  providerId: "",
  upstreamName: "",
  contextWindow: 200000,
  maxOutput: 8192,
  variants: [],
  parameters: { options: {}, body: {}, headers: {} },
  supportsTools: true,
  parallelToolCalls: true,
  inputModalities: ["text"],
  enabled: true,
  priceIn: "0",
  priceOut: "0",
  priceCacheRead: "0",
};

/** 从上游列表带入的预填草稿；仅对新注册生效，编辑时忽略。 */
export interface ModelDraft {
  providerId: string;
  upstreamName: string;
  publicName: string;
  contextWindow?: number;
  maxOutput?: number;
  priceIn?: string;
  priceOut?: string;
  priceCacheRead?: string;
}

export function ModelForm({
  open,
  model,
  draft,
  providers,
  pending,
  onClose,
  onSubmit,
}: {
  open: boolean;
  model: Model | null;
  draft?: ModelDraft | null;
  providers: Provider[];
  pending: boolean;
  onClose: () => void;
  onSubmit: (input: CreateModel) => Promise<unknown>;
}) {
  const [formError, setFormError] = useState<string | null>(null);
  const base = model
    ? toModelInput(
        model,
        providers.find((item) => item.id === model.providerId),
      )
    : {
        ...defaults,
        ...draft,
        providerId: draft?.providerId ?? providers.find((item) => item.enabled)?.id ?? providers[0]?.id ?? "",
      };
  const values = {
    ...base,
    parameters: JSON.stringify(base.parameters ?? {}, null, 2),
    variants: (base.variants ?? []).map((variant) => ({
      ...variant,
      parameters: JSON.stringify(variant.parameters ?? {}, null, 2),
    })),
  };
  const {
    register,
    handleSubmit: handleRHFSubmit,
    control,
    reset,
    setError,
    setValue,
    getValues,
    watch,
    formState: { errors },
  } = useForm<ModelFormFields, unknown, ModelFormValues>({ resolver: zodResolver(modelSchema), values });
  const variantFields = useFieldArray({ control, name: "variants", keyName: "formKey" });
  const selectedProvider = providers.find((provider) => provider.id === watch("providerId"));
  const modelTemplates = providerModelTemplates.filter(
    ({ providerTemplate }) =>
      !selectedProvider?.connectionType || providerTemplate.connectionType === selectedProvider.connectionType,
  );
  const upstreamName = watch("upstreamName");
  const templatePricing = modelTemplates.find((template) => template.model.id === upstreamName)?.model.pricing;
  const metadata = useQuery({
    queryKey: ["model-metadata", upstreamName],
    queryFn: () => findModelMetadata({ modelId: upstreamName }),
    enabled: false,
  });
  const close = () => {
    if (pending) return;
    setFormError(null);
    reset();
    onClose();
  };
  const submit = handleRHFSubmit(async (input) => {
    setFormError(null);
    try {
      await onSubmit(input);
      reset();
      onClose();
    } catch (error) {
      const feedback = formFeedbackFrom(error);
      for (const [field, message] of Object.entries(feedback.fieldErrors))
        setError(field as keyof ModelFormValues, { message });
      setFormError(feedback.message);
    }
  });

  return (
    <Dialog
      open={open}
      title={model ? "编辑模型" : "注册模型"}
      description="按具体模型配置容量、价格和推理档位；未选档位时使用上游默认参数。"
      size="lg"
      onClose={close}
    >
      <form onSubmit={submit} className="space-y-3.5 text-foreground">
        {formError && (
          <div className="rounded-md bg-danger-soft p-2.5 text-xs text-danger ring-1 ring-danger/25" role="alert">
            {formError}
          </div>
        )}
        <section>
          <h3 className="text-xs font-bold text-foreground">映射与容量</h3>
          <div className="mt-3">
            <FieldLabel label="套用模型模板" hint="填入模型名、容量及已收录的参考价，均可修改">
              <Select
                key={selectedProvider?.id ?? "no-provider"}
                aria-label="套用模型模板"
                placeholder="选择具体模型（可选）"
                onSelectionChange={(key) => {
                  const template = modelTemplates.find((item) => item.key === key);
                  if (!template) return;
                  setValue("upstreamName", template.model.id, { shouldDirty: true });
                  if (!getValues("publicName")) setValue("publicName", template.model.id, { shouldDirty: true });
                  setValue("contextWindow", template.model.contextWindow, { shouldDirty: true });
                  setValue("maxOutput", template.model.maxOutput, { shouldDirty: true });
                  if (template.model.pricing) {
                    setValue("priceIn", template.model.pricing.priceIn, { shouldDirty: true });
                    setValue("priceOut", template.model.pricing.priceOut, { shouldDirty: true });
                    setValue("priceCacheRead", template.model.pricing.priceCacheRead, { shouldDirty: true });
                  }
                }}
              >
                <Select.Trigger className={fieldInputClass}>
                  <Select.Value />
                  <Select.Indicator />
                </Select.Trigger>
                <Select.Popover>
                  <ListBox>
                    {modelTemplates.map(({ key, model: preset, providerTemplate }) => (
                      <ListBox.Item key={key} id={key} textValue={`${providerTemplate.label} · ${preset.id}`}>
                        {providerTemplate.label} · {preset.id}
                        <ListBox.ItemIndicator />
                      </ListBox.Item>
                    ))}
                  </ListBox>
                </Select.Popover>
              </Select>
            </FieldLabel>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            <FieldLabel label="公开模型名" error={errors.publicName?.message}>
              <Input {...register("publicName")} placeholder="nova-fast" autoFocus className={fieldInputClass} />
            </FieldLabel>
            <FieldLabel label="Provider" error={errors.providerId?.message}>
              <Controller
                control={control}
                name="providerId"
                render={({ field }) => (
                  <Select
                    aria-label="Provider"
                    selectedKey={field.value || null}
                    onSelectionChange={(key) => {
                      if (typeof key !== "string") return;
                      field.onChange(key);
                    }}
                  >
                    <Select.Trigger className={`${fieldInputClass} overflow-hidden whitespace-nowrap`}>
                      <Select.Value>
                        {field.value ? (providers.find((p) => p.id === field.value)?.name ?? "") : "请选择"}
                      </Select.Value>
                      <Select.Indicator />
                    </Select.Trigger>
                    <Select.Popover>
                      <ListBox>
                        {providers.map((provider) => (
                          <ListBox.Item key={provider.id} id={provider.id} textValue={provider.name}>
                            {provider.name}
                            {provider.enabled ? "" : "（已停用）"}
                            <ListBox.ItemIndicator />
                          </ListBox.Item>
                        ))}
                      </ListBox>
                    </Select.Popover>
                  </Select>
                )}
              />
            </FieldLabel>
            <FieldLabel label="上游模型名" error={errors.upstreamName?.message}>
              <Input {...register("upstreamName")} placeholder="deepseek-chat" className={fieldInputClass} />
            </FieldLabel>
            <FieldLabel label="上下文窗口" hint="tokens" error={errors.contextWindow?.message}>
              <Input
                {...register("contextWindow", { valueAsNumber: true })}
                type="number"
                min={1}
                step={1}
                className={fieldInputClass}
              />
            </FieldLabel>
            <FieldLabel label="最大输出" hint="tokens" error={errors.maxOutput?.message}>
              <Input
                {...register("maxOutput", { valueAsNumber: true })}
                type="number"
                min={1}
                step={1}
                className={fieldInputClass}
              />
            </FieldLabel>
          </div>
        </section>
        <details className="space-y-3 rounded-md border border-border p-3">
          <summary className="cursor-pointer text-xs font-medium">从模型目录补全容量与参考价格</summary>
          <p className="text-xs text-muted-foreground">
            来源 models.dev，价格单位为 USD / 百万 Token；请选择匹配的供应商，确认与结算币种一致后再填入。
          </p>
          <Button
            type="button"
            size="sm"
            isDisabled={!upstreamName || metadata.isFetching}
            onPress={() => void metadata.refetch()}
          >
            {metadata.isFetching ? "正在查询" : "查询模型元数据"}
          </Button>
          {metadata.isError && (
            <p role="alert" className="text-xs text-danger">
              模型目录暂不可用，可手动填写。
            </p>
          )}
          {metadata.isSuccess && metadata.data.length === 0 && (
            <p className="text-xs text-muted-foreground">未找到精确匹配，可手动填写。</p>
          )}
          {(metadata.data ?? []).map((candidate) => (
            <div
              key={candidate.providerId + "/" + candidate.modelId}
              className="space-y-2 border-t border-border pt-2 text-xs"
            >
              <p className="font-medium">
                {candidate.providerId} / {candidate.modelId}
              </p>
              <p className="text-muted-foreground">
                上下文 {candidate.contextWindow?.toLocaleString() ?? "未提供"} · 最大输出{" "}
                {candidate.maxOutput?.toLocaleString() ?? "未提供"} · 更新{" "}
                {candidate.updatedAt ?? candidate.fetchedAt.slice(0, 10)}
              </p>
              <p className="text-muted-foreground">
                输入 ${candidate.priceIn ?? "—"} · 输出 ${candidate.priceOut ?? "—"} · 缓存 $
                {candidate.priceCacheRead ?? "—"}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  type="button"
                  size="sm"
                  onPress={() => {
                    if (candidate.contextWindow)
                      setValue("contextWindow", candidate.contextWindow, { shouldDirty: true });
                    if (candidate.maxOutput) setValue("maxOutput", candidate.maxOutput, { shouldDirty: true });
                    if (candidate.supportsTools !== undefined)
                      setValue("supportsTools", candidate.supportsTools, { shouldDirty: true });
                    if (candidate.supportsImages !== undefined)
                      setValue("inputModalities", candidate.supportsImages ? ["text", "image"] : ["text"], {
                        shouldDirty: true,
                      });
                  }}
                >
                  填入容量与能力
                </Button>
                <Button
                  type="button"
                  size="sm"
                  onPress={() => {
                    if (candidate.priceIn !== undefined) setValue("priceIn", candidate.priceIn, { shouldDirty: true });
                    if (candidate.priceOut !== undefined)
                      setValue("priceOut", candidate.priceOut, { shouldDirty: true });
                    if (candidate.priceCacheRead !== undefined)
                      setValue("priceCacheRead", candidate.priceCacheRead, { shouldDirty: true });
                  }}
                >
                  填入 USD 参考价
                </Button>
              </div>
              {candidate.reasoningLevels?.length ? (
                <p>目录声明档位：{candidate.reasoningLevels.join(", ")}；请在下方配置对应请求参数。</p>
              ) : null}
            </div>
          ))}
        </details>
        <section className="space-y-3 rounded-md border border-border p-3">
          <div className="flex items-center justify-between gap-3">
            <p className="text-xs font-bold">推理档位</p>
            <Button
              type="button"
              size="sm"
              onPress={() => variantFields.append({ id: "", label: "", parameters: "{}" })}
            >
              添加档位
            </Button>
          </div>
          <Select
            aria-label="套用推理模板"
            placeholder="套用厂商建议参数（按实际模型确认）"
            onSelectionChange={(key) => {
              const template = providerTemplates.find((item) => item.id === key);
              if (!template) return;
              variantFields.replace(
                template.suggestedVariants.map((variant) => ({
                  ...variant,
                  parameters: JSON.stringify(variant.parameters, null, 2),
                })),
              );
            }}
          >
            <Select.Trigger className={fieldInputClass}>
              <Select.Value />
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                {providerTemplates
                  .filter(
                    (template) =>
                      !selectedProvider?.connectionType || template.connectionType === selectedProvider.connectionType,
                  )
                  .map((template) => (
                    <ListBox.Item key={template.id} id={template.id} textValue={template.label}>
                      {template.label}
                      <ListBox.ItemIndicator />
                    </ListBox.Item>
                  ))}
              </ListBox>
            </Select.Popover>
          </Select>
          {variantFields.fields.length === 0 && (
            <p className="text-xs text-muted-foreground">暂无可选档位，使用上游默认配置。</p>
          )}
          {variantFields.fields.map((variant, index) => (
            <div key={variant.formKey} className="space-y-2 border-t border-border pt-3">
              <div className="grid grid-cols-[1fr_1fr_auto] items-end gap-2">
                <FieldLabel label="档位 ID" error={errors.variants?.[index]?.id?.message}>
                  <Input {...register(`variants.${index}.id`)} placeholder="xhigh" className={fieldInputClass} />
                </FieldLabel>
                <FieldLabel label="显示名称" error={errors.variants?.[index]?.label?.message}>
                  <Input {...register(`variants.${index}.label`)} placeholder="可选" className={fieldInputClass} />
                </FieldLabel>
                <Button
                  type="button"
                  size="sm"
                  aria-label={`移除档位 ${index + 1}`}
                  onPress={() => variantFields.remove(index)}
                >
                  移除
                </Button>
              </div>
              <details>
                <summary className="cursor-pointer text-xs text-muted-foreground">请求参数</summary>
                <FieldLabel
                  label="档位参数"
                  hint="JSON：options、body、headers"
                  error={errors.variants?.[index]?.parameters?.message}
                >
                  <textarea
                    {...register(`variants.${index}.parameters`)}
                    rows={4}
                    className={`${fieldInputClass} mt-2 h-auto font-mono`}
                  />
                </FieldLabel>
              </details>
            </div>
          ))}
          {(errors.variants?.root?.message ?? errors.variants?.message) && (
            <p role="alert" className="text-xs text-danger">
              {errors.variants?.root?.message ?? errors.variants?.message}
            </p>
          )}
        </section>
        <section className="grid gap-3 rounded-md bg-surface-secondary p-2.5 ring-1 ring-border lg:grid-cols-3">
          <details>
            <summary className="cursor-pointer text-xs font-medium">模型默认请求参数</summary>
            <FieldLabel label="模型参数" error={errors.parameters?.message}>
              <textarea {...register("parameters")} rows={5} className={`${fieldInputClass} mt-2 h-auto font-mono`} />
            </FieldLabel>
          </details>
          <ChoiceGroup title="输入模态" error={errors.inputModalities?.message}>
            {(["text", "image"] as const).map((modality) => (
              <Check key={modality} label={modality}>
                <input {...register("inputModalities")} type="checkbox" value={modality} />
              </Check>
            ))}
          </ChoiceGroup>
          <div className="space-y-3">
            <p className="text-xs font-bold text-foreground">执行能力</p>
            <Check label="工具调用">
              <input {...register("supportsTools")} type="checkbox" />
            </Check>
            <Check label="并行工具调用">
              <input {...register("parallelToolCalls")} type="checkbox" />
            </Check>
            {!model && (
              <Check label="创建后立即启用">
                <input {...register("enabled")} type="checkbox" />
              </Check>
            )}
          </div>
        </section>
        <section>
          <h3 className="text-xs font-bold text-foreground">每百万 Token 价格</h3>
          <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
            统一结算币种。没有独立缓存折扣时，缓存读取价应与输入价一致。
          </p>
          {templatePricing && (
            <p className="mt-1 text-[11px] leading-5 text-muted-foreground">
              模板参考价（{templatePricing.currency} / 百万 tokens）：输入 {templatePricing.priceIn} · 输出{" "}
              {templatePricing.priceOut} · 缓存读取 {templatePricing.priceCacheRead}。
              <a href={templatePricing.sourceUrl} target="_blank" rel="noreferrer" className="text-accent underline">
                官方价格页
              </a>
              （核对于 {templatePricing.verifiedAt}）。{templatePricing.note}
            </p>
          )}
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <FieldLabel label="输入" error={errors.priceIn?.message}>
              <Input {...register("priceIn")} inputMode="decimal" className={fieldInputClass} />
            </FieldLabel>
            <FieldLabel label="输出" error={errors.priceOut?.message}>
              <Input {...register("priceOut")} inputMode="decimal" className={fieldInputClass} />
            </FieldLabel>
            <FieldLabel label="缓存读取" error={errors.priceCacheRead?.message}>
              <Input {...register("priceCacheRead")} inputMode="decimal" className={fieldInputClass} />
            </FieldLabel>
          </div>
        </section>
        <div className={dialogFooterClass}>
          <Button type="button" size="sm" onPress={close} isDisabled={pending}>
            取消
          </Button>
          <Button type="submit" variant="primary" size="sm" isDisabled={pending || providers.length === 0}>
            {pending && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
            {pending ? "正在保存" : "保存模型"}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function ChoiceGroup({
  title,
  error,
  children,
}: {
  title: string;
  error?: string | undefined;
  children: React.ReactNode;
}) {
  return (
    <div>
      <p className="text-xs font-bold text-foreground">{title}</p>
      <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-2">{children}</div>
      {error && (
        <p className="mt-2 text-xs font-medium text-danger" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

function Check({ label, children }: { label: string; children: React.ReactElement<{ className?: string }> }) {
  return (
    <label className="flex items-center gap-2 text-xs text-ink-soft">
      {children}
      <span>{label}</span>
    </label>
  );
}
