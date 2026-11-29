import { useQuery } from "@tanstack/react-query";
import { BarChart3, Coins, Database, RefreshCw, Sigma } from "lucide-react";

import { getRouteApi } from "@tanstack/react-router";
import type { UsageStatus } from "@/api/client";
import { modelQueryOptions } from "@/features/models";
import {
  UsageFilters,
  usageSearchSchema,
  resolveUsageSearch,
  toUsageApiParams,
  usageQueryOptions,
} from "@/features/usage";
import { ClipText, Metric, PageHeader, tableCellClass, tableHeadClass } from "@/components/page";
import { Panel, PanelFoot, PanelToolbar, TableScroll } from "@/components/panel";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/feedback";

const usageRoute = getRouteApi("/_authenticated/usage/");

export function UsagePage() {
  const search = usageRoute.useSearch();
  const navigate = usageRoute.useNavigate();
  const params = resolveUsageSearch(search);
  const usageQuery = useQuery(usageQueryOptions(toUsageApiParams(search)));
  const modelsQuery = useQuery(modelQueryOptions());
  const report = usageQuery.data;

  /** 用量主体按优先级呈现：加载中 → 出错 → 无报告数据 → 汇总与明细。 */
  function renderReport() {
    if (usageQuery.isLoading) return <LoadingState label="正在汇总用量" />;
    if (usageQuery.error) return <ErrorState error={usageQuery.error} onRetry={() => void usageQuery.refetch()} />;
    if (!report) return null;
    return (
      <>
        <div className="mb-2.5 grid grid-cols-2 gap-2.5 xl:grid-cols-4">
          <Metric
            icon={<BarChart3 className="size-4" />}
            label="Harness Runs"
            value={formatNumber(report.totals.requests)}
          />
          <Metric
            icon={<Sigma className="size-4" />}
            label="输入 / 输出 Token"
            value={`${formatNumber(report.totals.input)} / ${formatNumber(report.totals.output)}`}
          />
          <Metric
            icon={<Database className="size-4" />}
            label="缓存读取 / 推理 Token"
            value={`${formatNumber(report.totals.cacheRead)} / ${formatNumber(report.totals.reasoning)}`}
          />
          <Metric icon={<Coins className="size-4" />} label="估算费用" value={report.totals.cost} />
        </div>
        <p className="mb-2.5 text-right text-[10px] text-muted-foreground">
          汇总 {formatDate(report.from)} 至 {formatDate(report.to)} · 更新于 {formatDate(report.generatedAt)} · 每 30
          秒自动刷新
        </p>
        {report.items.length === 0 ? (
          <Panel>
            <EmptyState
              icon={<BarChart3 className="size-5" />}
              title="筛选范围内没有用量"
              description="Harness 会在每个 Run 进入终态后写入用量。"
            />
          </Panel>
        ) : (
          <Panel>
            <PanelToolbar title="最近运行">
              {report.totals.requests > report.items.length && (
                <span className="text-[10px] text-muted-foreground">显示最近 {report.items.length} 条 Run</span>
              )}
            </PanelToolbar>
            <TableScroll>
              <table aria-label="用量明细" className="w-full min-w-[1000px] border-collapse text-left">
                <thead>
                  <tr>
                    <th className={tableHeadClass}>时间</th>
                    <th className={tableHeadClass}>对话</th>
                    <th className={tableHeadClass}>模型 / 版本</th>
                    <th className={tableHeadClass}>状态</th>
                    <th className={`${tableHeadClass} text-right`}>输入</th>
                    <th className={`${tableHeadClass} text-right`}>输出</th>
                    <th className={`${tableHeadClass} text-right`}>缓存</th>
                    <th className={`${tableHeadClass} text-right`}>推理</th>
                    <th className={`${tableHeadClass} text-right`}>费用</th>
                  </tr>
                </thead>
                <tbody>
                  {report.items.map((item) => (
                    <tr key={item.id} className="transition-colors hover:bg-surface-hover">
                      <td className={`${tableCellClass} tabular-nums`}>{formatTime(item.createdAt)}</td>
                      <td className={tableCellClass}>
                        <ClipText text={item.conversationTitle || "未命名会话"} />
                      </td>
                      <td className={tableCellClass}>
                        <div className="flex items-center gap-1">
                          <ClipText text={item.modelName} className="max-w-[135px]" />
                          <span className="text-[10px] text-muted-foreground">v{item.modelConfigVersion}</span>
                        </div>
                      </td>
                      <td className={tableCellClass}>
                        <div className="flex items-center gap-1">
                          <Badge variant={USAGE_STATUS_VIEWS[statusViewKey(item.status)].badgeVariant}>
                            {USAGE_STATUS_VIEWS[statusViewKey(item.status)].label}
                          </Badge>
                          {item.estimated && <Badge>估算</Badge>}
                        </div>
                      </td>
                      <td className={`${tableCellClass} text-right tabular-nums`}>{formatNumber(item.input)}</td>
                      <td className={`${tableCellClass} text-right tabular-nums`}>{formatNumber(item.output)}</td>
                      <td className={`${tableCellClass} text-right tabular-nums`}>{formatNumber(item.cacheRead)}</td>
                      <td className={`${tableCellClass} text-right tabular-nums`}>{formatNumber(item.reasoning)}</td>
                      <td className={`${tableCellClass} text-right font-mono text-[11px]`}>{item.cost}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </TableScroll>
            <PanelFoot>汇总包含完整筛选范围；列表仅显示最近记录。</PanelFoot>
          </Panel>
        )}
      </>
    );
  }

  return (
    <div>
      <PageHeader
        eyebrow="Harness runtime"
        title="用量与费用"
        description="按 Run 查看 Harness 实际记录的 Token 使用量和估算费用。一个 Run 只计量一次；金额按模型目录中的价格计算。"
        action={
          <Button size="sm" onPress={() => void usageQuery.refetch()} isDisabled={usageQuery.isFetching}>
            <RefreshCw className={`size-3.5 ${usageQuery.isFetching ? "animate-spin" : ""}`} aria-hidden="true" />
            刷新
          </Button>
        }
      />
      <UsageFilters
        key={JSON.stringify(params)}
        filters={params}
        models={modelsQuery.data ?? []}
        onApply={(values) => {
          void navigate({ search: usageSearchSchema.parse(values), replace: true });
        }}
      />
      {renderReport()}
    </div>
  );
}

/** 运行状态的文案与配色注册表：未知状态按“失败”呈现。 */
const USAGE_STATUS_VIEWS = {
  succeeded: { label: "完成", badgeVariant: "success" },
  failed: { label: "失败", badgeVariant: "danger" },
  cancelled: { label: "已停止", badgeVariant: "warning" },
  timed_out: { label: "超时", badgeVariant: "warning" },
} as const satisfies Record<UsageStatus, { label: string; badgeVariant: "success" | "danger" | "warning" }>;

function statusViewKey(status: UsageStatus): keyof typeof USAGE_STATUS_VIEWS {
  return status in USAGE_STATUS_VIEWS ? status : "failed";
}

function formatNumber(value: number) {
  return new Intl.NumberFormat("zh-CN").format(value);
}
function formatDate(value: string) {
  return new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));
}
/** 明细行的紧凑时间（原型 MM/DD HH:mm）。 */
function formatTime(value: string) {
  return new Intl.DateTimeFormat("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(new Date(value));
}
