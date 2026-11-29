import { useQuery } from "@tanstack/react-query";
import { Boxes, DownloadCloud, X } from "lucide-react";
import { useState } from "react";
import type { Model } from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import {
  ClipText,
  PageHeader,
  StatusBadge,
  tableCellClass,
  tableHeadClass,
  tableSublineClass,
  tableTextClass,
} from "@/components/page";
import { Panel, PanelFoot, PanelSearch, PanelToolbar, TableScroll } from "@/components/panel";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/feedback";
import {
  ModelForm,
  UpstreamModelsDialog,
  modelQueryOptions,
  useModelMutations,
  type ModelDraft,
} from "@/features/models";
import { providerQueryOptions, providerAdapterQueryOptions } from "@/features/providers";

type Confirmation = { kind: "disable" | "delete"; model: Model } | null;

/** 停用/删除确认弹窗的文案表：新增操作种类只需在此登记。 */
const CONFIRMATION_COPY = {
  disable: {
    verb: "停用",
    description: "后续新配置将不能选择该模型，已有运行不会被中断。",
    confirmLabel: "确认停用",
    danger: false,
  },
  delete: {
    verb: "删除",
    description: "该公开模型名将不会被复用，历史用量仍保留原关联。",
    confirmLabel: "确认删除",
    danger: true,
  },
} as const;

/** 行内文本匹配（原型表格搜索）：任一展示字段命中即保留。 */
function matchesTerm(model: Model, term: string) {
  return [model.publicName, model.providerName, model.upstreamName].some((text) =>
    text?.toLowerCase().includes(term),
  );
}

export function ModelsPage() {
  const modelsQuery = useQuery(modelQueryOptions());
  const providersQuery = useQuery(providerQueryOptions());
  const adaptersQuery = useQuery(providerAdapterQueryOptions());
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Model | null>(null);
  const [draft, setDraft] = useState<ModelDraft | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<Confirmation>(null);
  const [term, setTerm] = useState("");
  const { saveMutation, stateMutation, deleteMutation } = useModelMutations(editing);
  const models = modelsQuery.data ?? [];
  const providers = providersQuery.data ?? [];
  const qianwenProviders = providers.filter((provider) => provider.adapterId === "qianwen");
  const visible = models.filter((model) => {
    const needle = term.trim().toLowerCase();
    return !needle || matchesTerm(model, needle);
  });
  const error = modelsQuery.error ?? providersQuery.error ?? adaptersQuery.error;
  const confirm = confirmation
    ? {
        ...CONFIRMATION_COPY[confirmation.kind],
        title: `${CONFIRMATION_COPY[confirmation.kind].verb} ${confirmation.model.publicName}`,
        isDelete: confirmation.kind === "delete",
        model: confirmation.model,
      }
    : null;

  /** 目录主体按优先级呈现：加载中 → 出错 → 空目录 → 模型面板。 */
  function renderCatalog() {
    if (modelsQuery.isLoading || providersQuery.isLoading || adaptersQuery.isLoading)
      return <LoadingState label="正在加载模型目录" />;
    if (error)
      return (
        <ErrorState
          error={error}
          onRetry={() => {
            void modelsQuery.refetch();
            void providersQuery.refetch();
            void adaptersQuery.refetch();
          }}
        />
      );
    if (models.length === 0)
      return (
        <Panel>
          <EmptyState
            icon={<Boxes className="size-5" />}
            title="还没有注册模型"
            description="注册后，Agent 才能按公开模型名选择经过验证的能力配置。"
            action={
              providers.length ? (
                <Button variant="primary" size="sm" onPress={() => setFormOpen(true)}>
                  注册第一个模型
                </Button>
              ) : undefined
            }
          />
        </Panel>
      );
    return (
      <Panel>
        <PanelToolbar title="已注册模型" count={models.length}>
          <PanelSearch label="搜索模型" placeholder="搜索公开名称" value={term} onChange={setTerm} />
        </PanelToolbar>
        <TableScroll>
          <table aria-label="模型列表" className="w-full min-w-[900px] border-collapse text-left">
            <thead>
              <tr>
                <th className={tableHeadClass}>公开名称</th>
                <th className={tableHeadClass}>上游映射</th>
                <th className={tableHeadClass}>容量</th>
                <th className={tableHeadClass}>Reasoning</th>
                <th className={tableHeadClass}>价格（入 / 出 / 缓存）</th>
                <th className={tableHeadClass}>状态</th>
                <th className={`${tableHeadClass} text-right`}>操作</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((model) => (
                <tr key={model.id} className="transition-colors hover:bg-surface-hover">
                  <td className={tableCellClass}>
                    <ClipText text={model.publicName} className={`max-w-[135px] ${tableTextClass}`} />
                    <p className={tableSublineClass}>
                      {model.inputModalities.join(" + ")} · {model.parallelToolCalls ? "并行工具" : "串行工具"}
                    </p>
                  </td>
                  <td className={tableCellClass}>
                    <ClipText text={model.providerName} className="max-w-[135px] font-semibold text-foreground" />
                    <ClipText text={model.upstreamName} className="mt-0.5 font-mono text-[11px] text-muted-foreground" />
                  </td>
                  <td className={tableCellClass}>
                    <p className="tabular-nums text-foreground">{formatTokens(model.contextWindow)}</p>
                    <p className={tableSublineClass}>输出 {formatTokens(model.maxOutput)}</p>
                  </td>
                  <td className={tableCellClass}>
                    <p>
                      {model.reasoningFormat === "none" ? "●" : "◉"} {model.reasoningFormat}
                    </p>
                    <p className={tableSublineClass}>
                      {model.thinkingLevels.length ? model.thinkingLevels.join(" / ") : "不支持 thinking"}
                    </p>
                  </td>
                  <td className={tableCellClass}>
                    <ClipText
                      text={`${model.priceIn} / ${model.priceOut} / ${model.priceCacheRead}`}
                      className="max-w-[135px] font-mono text-[11px] text-ink-soft"
                    />
                  </td>
                  <td className={tableCellClass}>
                    <StatusBadge enabled={model.enabled} />
                  </td>
                  <td className={`${tableCellClass} text-right`}>
                    <div className="flex items-center justify-end gap-0.5 whitespace-nowrap">
                      <Button
                        variant="ghost"
                        size="sm"
                        onPress={() => {
                          setEditing(model);
                          setFormOpen(true);
                        }}
                      >
                        编辑
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        onPress={() =>
                          model.enabled
                            ? setConfirmation({ kind: "disable", model })
                            : stateMutation.mutate({ model, enabled: true })
                        }
                      >
                        {model.enabled ? "停用" : "启用"}
                      </Button>
                      <button
                        aria-label={`删除 ${model.publicName}`}
                        onClick={() => setConfirmation({ kind: "delete", model })}
                        className="grid size-[27px] shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-danger-soft hover:text-danger"
                      >
                        <X className="size-3.5" aria-hidden="true" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </TableScroll>
        {visible.length === 0 && (
          <p className={`px-3 py-8 text-center ${tableSublineClass}`}>没有匹配「{term.trim()}」的模型。</p>
        )}
        <PanelFoot>模型与上游名称保持单行；较长字段可悬停或键盘聚焦查看完整内容。</PanelFoot>
      </Panel>
    );
  }

  return (
    <div>
      <PageHeader
        title="模型目录"
        action={
          <div className="flex items-center gap-2">
            {qianwenProviders.length > 0 && (
              <Button variant="secondary" size="sm" onPress={() => setImportOpen(true)}>
                <DownloadCloud className="size-4" aria-hidden="true" />
                拉取千问模型
              </Button>
            )}
            <Button
              variant="primary"
              size="sm"
              isDisabled={providers.length === 0}
              onPress={() => {
                setEditing(null);
                setDraft(null);
                setFormOpen(true);
              }}
            >
              ＋ 注册模型
            </Button>
          </div>
        }
      />
      {providers.length === 0 && !providersQuery.isLoading && !providersQuery.error && (
        <div className="mb-3.5 rounded-lg bg-warning-soft px-3 py-2.5 text-xs text-warning ring-1 ring-warning/25">
          请先在 Provider 页面添加连接，再注册模型。
        </div>
      )}
      {renderCatalog()}
      <ModelForm
        open={formOpen}
        model={editing}
        draft={draft}
        providers={providers}
        adapters={adaptersQuery.data ?? []}
        pending={saveMutation.isPending}
        onClose={() => {
          setFormOpen(false);
          setEditing(null);
          setDraft(null);
        }}
        onSubmit={(input) => saveMutation.mutateAsync(input)}
      />
      <UpstreamModelsDialog
        open={importOpen}
        providers={providers}
        models={models}
        onClose={() => setImportOpen(false)}
        onPick={(next) => {
          setEditing(null);
          setDraft(next);
          setFormOpen(true);
        }}
      />
      {confirm && (
        <ConfirmDialog
          open
          title={confirm.title}
          description={confirm.description}
          confirmLabel={confirm.confirmLabel}
          danger={confirm.danger}
          pending={stateMutation.isPending || deleteMutation.isPending}
          onClose={() => setConfirmation(null)}
          onConfirm={() =>
            confirm.isDelete
              ? deleteMutation.mutate(confirm.model, { onSuccess: () => setConfirmation(null) })
              : stateMutation.mutate(
                  { model: confirm.model, enabled: false },
                  { onSuccess: () => setConfirmation(null) },
                )
          }
        />
      )}
    </div>
  );
}

function formatTokens(value: number) {
  return value >= 1000
    ? `${new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 1 }).format(value / 1000)}K`
    : String(value);
}
