import { ListBox, Select } from "@heroui/react";
import { Boxes } from "lucide-react";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import type { Model, Provider } from "@/api/client";
import type { ModelDraft } from "./model-form";
import { Badge } from "@/components/ui/badge";
import { Dialog, dialogFooterClass } from "@/components/ui/dialog";
import { fieldInputClass } from "@/components/ui/form";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/feedback";
import { Button } from "@/components/ui/button";
import { upstreamModelQueryOptions } from "../model-queries";

/**
 * 按所选连接方式拉取上游模型列表；单选后以名称预填注册表单。
 * 上游列表只含模型 id，容量、价格与 Reasoning levels 仍在注册表单确认。
 */
export function UpstreamModelsDialog({
  open,
  providers,
  models,
  onClose,
  onPick,
}: {
  open: boolean;
  providers: Provider[];
  models: Model[];
  onClose: () => void;
  onPick: (draft: ModelDraft) => void;
}) {
  const discoveryProviders = providers.filter((provider) => provider.enabled);
  const [pickedProvider, setPickedProvider] = useState<string | null>(null);
  const providerId = pickedProvider ?? discoveryProviders[0]?.id ?? null;
  const provider = discoveryProviders.find((item) => item.id === providerId);
  const upstreamQuery = useQuery(upstreamModelQueryOptions(open ? providerId : null));
  const registered = new Set(
    models.filter((model) => model.providerId === providerId).map((model) => model.upstreamName),
  );
  const entries = upstreamQuery.data ?? [];

  const pick = (name: string) => {
    if (!providerId) return;
    onPick({ providerId, upstreamName: name, publicName: name });
    onClose();
  };

  /** 目录主体按优先级呈现：加载中 → 出错 → 空列表 → 可导入条目。 */
  function renderList() {
    if (upstreamQuery.isPending) return <LoadingState label="正在拉取上游模型" />;
    if (upstreamQuery.error)
      return <ErrorState error={upstreamQuery.error} onRetry={() => void upstreamQuery.refetch()} />;
    if (entries.length === 0)
      return (
        <EmptyState
          icon={<Boxes className="size-5" />}
          title="上游没有返回模型"
          description="该凭据名下暂无可拉取的模型；可稍后重试，或确认已在模型市场开通对应服务。"
        />
      );
    return (
      <ul className="max-h-[320px] space-y-1 overflow-y-auto">
        {entries.map((entry) => {
          const taken = registered.has(entry.name);
          return (
            <li
              key={entry.name}
              className="flex items-center justify-between gap-3 rounded-md bg-surface-secondary px-2.5 py-2 ring-1 ring-border"
            >
              <span className="min-w-0">
                <span className="block truncate font-mono text-xs font-semibold text-foreground" title={entry.name}>
                  {entry.name}
                </span>
                <span className="block truncate text-[11px] text-muted-foreground">
                  {entry.ownedBy ?? "上游未标注归属"}
                </span>
              </span>
              {taken ? (
                <Badge variant="tag">已注册</Badge>
              ) : (
                <Button variant="secondary" size="sm" onPress={() => pick(entry.name)}>
                  选择
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    );
  }

  return (
    <Dialog
      open={open}
      title="拉取上游模型列表"
      description="选中模型后自动预填注册表单；不提供列表的服务可手动注册"
      size="md"
      onClose={onClose}
    >
      <div className="space-y-3">
        {discoveryProviders.length > 1 && (
          <Select
            aria-label="上游 Provider"
            selectedKey={providerId}
            onSelectionChange={(key) => typeof key === "string" && setPickedProvider(key)}
          >
            <Select.Trigger className={`${fieldInputClass} w-full min-w-0 overflow-hidden whitespace-nowrap`}>
              <Select.Value>
                {provider ? `${provider.name}${provider.enabled ? "" : "（已停用）"}` : "请选择"}
              </Select.Value>
              <Select.Indicator />
            </Select.Trigger>
            <Select.Popover>
              <ListBox>
                {discoveryProviders.map((item) => (
                  <ListBox.Item key={item.id} id={item.id} textValue={item.name}>
                    {item.name}
                    {item.enabled ? "" : "（已停用）"}
                    <ListBox.ItemIndicator />
                  </ListBox.Item>
                ))}
              </ListBox>
            </Select.Popover>
          </Select>
        )}
        {renderList()}
        <p className={`${dialogFooterClass} -mt-1 justify-start text-[11px] leading-5 text-muted-foreground`}>
          列表来自 OpenAI 兼容的 Models 接口，仅包含模型名称；容量、价格与 Reasoning levels 请在表单中确认。
        </p>
      </div>
    </Dialog>
  );
}
