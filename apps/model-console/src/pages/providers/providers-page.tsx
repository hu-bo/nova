import { useQuery } from "@tanstack/react-query";
import { KeyRound, Power, RefreshCw, ServerCog, X } from "lucide-react";
import { useState } from "react";
import type { Provider } from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { CredentialCopyIcon } from "@/features/providers/components/credential-copy-icon";
import {
  ClipText,
  Metric,
  PageHeader,
  StatusBadge,
  tableCellClass,
  tableHeadClass,
  tableSublineClass,
} from "@/components/page";
import { Panel, PanelFoot, PanelSearch, PanelToolbar, TableScroll } from "@/components/panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/feedback";
import {
  ProviderForm,
  providerQueryOptions,
  providerAdapterQueryOptions,
  useProviderCredentialCopy,
  useProviderMutations,
} from "@/features/providers";

type Confirmation = { kind: "disable" | "delete"; provider: Provider } | null;

/** 停用/删除确认弹窗的文案表：新增操作种类只需在此登记。 */
const CONFIRMATION_COPY = {
  disable: {
    verb: "停用",
    description: "关联模型将无法用于后续配置，重新启用前不会恢复。",
    confirmLabel: "确认停用",
    danger: false,
  },
  delete: {
    verb: "删除",
    description: "凭据会被永久擦除，关联模型会一并停用；历史用量仍会保留。",
    confirmLabel: "确认删除",
    danger: true,
  },
} as const;

/** 行内文本匹配（原型表格搜索）：任一展示字段命中即保留。 */
function matchesTerm(provider: Provider, label: string, term: string) {
  return [provider.name, label, provider.baseUrl, provider.credentialMasked].some((text) =>
    text?.toLowerCase().includes(term),
  );
}

export function ProvidersPage() {
  const query = useQuery(providerQueryOptions());
  const adaptersQuery = useQuery(providerAdapterQueryOptions());
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Provider | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation>(null);
  const [term, setTerm] = useState("");
  const { copy, pendingId, copiedId } = useProviderCredentialCopy();
  const { saveMutation, stateMutation, deleteMutation } = useProviderMutations(editing);
  const providers = query.data ?? [];
  const adapterLabel = (provider: Provider) =>
    adaptersQuery.data?.find((adapter) => adapter.id === provider.adapterId)?.label ?? provider.adapterId ?? "旧配置";
  const visible = providers.filter((provider) => {
    const needle = term.trim().toLowerCase();
    return !needle || matchesTerm(provider, adapterLabel(provider), needle);
  });
  const confirm = confirmation
    ? {
        ...CONFIRMATION_COPY[confirmation.kind],
        title: `${CONFIRMATION_COPY[confirmation.kind].verb} ${confirmation.provider.name}`,
        isDelete: confirmation.kind === "delete",
        provider: confirmation.provider,
      }
    : null;

  /** Provider 主体按优先级呈现：加载中 → 出错 → 空列表 → Provider 面板。 */
  function renderProviderList() {
    if (query.isLoading) return <LoadingState label="正在加载 Provider" />;
    if (query.error) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
    if (providers.length === 0)
      return (
        <Panel>
          <EmptyState
            icon={<ServerCog className="size-5" />}
            title="还没有 Provider"
            description="先添加一个官方或中转商连接，之后才能注册模型。"
            action={
              <Button variant="primary" size="sm" onPress={() => setFormOpen(true)}>
                添加第一个 Provider
              </Button>
            }
          />
        </Panel>
      );
    return (
      <Panel>
        <PanelToolbar title="Provider 列表" count={providers.length}>
          <PanelSearch label="搜索 Provider" placeholder="搜索连接" value={term} onChange={setTerm} />
          <Button size="sm" onPress={() => void query.refetch()} isDisabled={query.isFetching}>
            <RefreshCw className={`size-3.5 ${query.isFetching ? "animate-spin" : ""}`} aria-hidden="true" />
            刷新
          </Button>
        </PanelToolbar>
        <TableScroll>
          <table aria-label="Provider 列表" className="w-full min-w-[860px] border-collapse text-left">
            <thead>
              <tr>
                <th className={`${tableHeadClass} font-bold`}>名称</th>
                <th className={tableHeadClass}>供应商</th>
                <th className={tableHeadClass}>连接地址</th>
                <th className={tableHeadClass}>凭据</th>
                <th className={tableHeadClass}>可见范围</th>
                <th className={tableHeadClass}>状态</th>
                <th className={`${tableHeadClass} text-right`}>操作</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((provider) => {
                const label = adapterLabel(provider);
                return (
                  <tr key={provider.id} className="transition-colors hover:bg-surface-hover">
                    <td className={tableCellClass}>
                      <ClipText text={provider.name} className="max-w-[150px] font-semibold text-foreground" />
                    </td>
                    <td className={tableCellClass}>
                      <Badge variant="tag" title={`${label} · ${provider.protocol}`} className="max-w-[145px]">
                        <span className="clip">{label}</span>
                      </Badge>
                    </td>
                    <td className={tableCellClass}>
                      <ClipText text={provider.baseUrl} className="font-mono text-[11px]" />
                    </td>
                    <td className={tableCellClass}>
                      <div className="flex items-center gap-1">
                        <ClipText
                          text={provider.credentialMasked}
                          className="max-w-[135px] font-mono text-[11px]"
                        />
                        <button
                          onClick={() => void copy(provider.id)}
                          aria-label={`复制 ${provider.name} 密钥`}
                          disabled={pendingId === provider.id}
                          className="grid size-6 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-surface-tertiary hover:text-accent disabled:opacity-60"
                        >
                          <CredentialCopyIcon
                            copied={copiedId === provider.id}
                            pending={pendingId === provider.id}
                          />
                        </button>
                      </div>
                    </td>
                    <td className={tableCellClass}>
                      <Badge variant={provider.isPublic ? "success" : "default"}>
                        {provider.isPublic ? "公开" : "仅创建者"}
                      </Badge>
                    </td>
                    <td className={tableCellClass}>
                      <StatusBadge enabled={provider.enabled} />
                    </td>
                    <td className={`${tableCellClass} text-right`}>
                      <div className="flex items-center justify-end gap-0.5 whitespace-nowrap">
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={`编辑 ${provider.name}`}
                          onPress={() => {
                            setEditing(provider);
                            setFormOpen(true);
                          }}
                        >
                          编辑
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          onPress={() =>
                            provider.enabled
                              ? setConfirmation({ kind: "disable", provider })
                              : stateMutation.mutate({ provider, enabled: true })
                          }
                        >
                          {provider.enabled ? "停用" : "启用"}
                        </Button>
                        <button
                          aria-label={`删除 ${provider.name}`}
                          onClick={() => setConfirmation({ kind: "delete", provider })}
                          className="grid size-[27px] shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-danger-soft hover:text-danger"
                        >
                          <X className="size-3.5" aria-hidden="true" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </TableScroll>
        {visible.length === 0 && (
          <p className={`px-3 py-8 text-center ${tableSublineClass}`}>没有匹配「{term.trim()}」的 Provider。</p>
        )}
        <PanelFoot>长名称、地址和凭据不会撑开列；悬停或键盘聚焦可查看完整值，标签统一单行对齐。</PanelFoot>
      </Panel>
    );
  }

  return (
    <div>
      <PageHeader
        eyebrow="Connections"
        title="Provider 连接"
        description="管理模型服务的协议、HTTPS 地址和加密凭据。模型请求仍由 adapter 直连上游。"
        action={
          <Button
            variant="primary"
            size="sm"
            onPress={() => {
              setEditing(null);
              setFormOpen(true);
            }}
          >
            ＋ 添加 Provider
          </Button>
        }
      />
      {!query.isLoading && !query.error && (
        <div className="mb-3.5 grid grid-cols-2 gap-2.5 sm:grid-cols-3">
          <Metric label="Provider" value={providers.length} icon={<ServerCog className="size-4" />} />
          <Metric
            label="已启用"
            value={providers.filter((item) => item.enabled).length}
            icon={<Power className="size-4" />}
          />
          <Metric
            label="已托管凭据"
            value={providers.filter((item) => item.credentialMasked).length}
            icon={<KeyRound className="size-4" />}
          />
        </div>
      )}
      {renderProviderList()}
      <ProviderForm
        open={formOpen}
        provider={editing}
        pending={saveMutation.isPending}
        onClose={() => {
          setFormOpen(false);
          setEditing(null);
        }}
        onSubmit={(input) => saveMutation.mutateAsync(input)}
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
              ? deleteMutation.mutate(confirm.provider, { onSuccess: () => setConfirmation(null) })
              : stateMutation.mutate(
                  { provider: confirm.provider, enabled: false },
                  { onSuccess: () => setConfirmation(null) },
                )
          }
        />
      )}
    </div>
  );
}
