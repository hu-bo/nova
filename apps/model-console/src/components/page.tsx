import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";

/**
 * 页面头（原型 .page-head）：eyebrow + 标题（描述可选）与右侧操作。
 * 模型目录按原型只保留标题 + 按钮。
 */
export function PageHeader({
  eyebrow,
  title,
  description,
  action,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <header
      className={cn("mb-4 flex flex-wrap items-end justify-between gap-4", !description && "items-center")}
    >
      <div className="min-w-0 max-w-[650px]">
        {eyebrow && (
          <p className="mb-1 text-[10px] font-bold uppercase tracking-[0.12em] text-accent">{eyebrow}</p>
        )}
        <h1 className="text-[22px] font-bold leading-tight tracking-tight text-foreground">{title}</h1>
        {description && <p className="mt-1.5 text-xs leading-5 text-muted-foreground">{description}</p>}
      </div>
      {action}
    </header>
  );
}

export function StatusBadge({
  enabled,
  enabledLabel = "已启用",
  disabledLabel = "已停用",
}: {
  enabled: boolean;
  enabledLabel?: string;
  disabledLabel?: string;
}) {
  return (
    <Badge variant={enabled ? "success" : "default"}>
      <span
        className={cn("size-1.5 rounded-full", enabled ? "bg-success" : "bg-muted-foreground")}
        aria-hidden="true"
      />
      {enabled ? enabledLabel : disabledLabel}
    </Badge>
  );
}

/** 指标卡（原型 .metric）：图标在左，数值与标签在右。 */
export function Metric({
  icon,
  label,
  value,
  title,
}: {
  icon: ReactNode;
  label: string;
  value: string | number;
  title?: string;
}) {
  return (
    <div className="flex min-h-[62px] min-w-0 items-center gap-2.5 rounded-lg border border-border bg-surface px-3 py-2.5">
      <span className="grid size-[31px] shrink-0 place-items-center rounded-lg bg-accent-soft text-sm text-accent" aria-hidden="true">
        {icon}
      </span>
      <div className="min-w-0">
        <p className="text-[17px] font-bold leading-tight tabular-nums text-foreground" title={title}>
          {value}
        </p>
        <p className="mt-0.5 truncate text-[10px] text-muted-foreground">{label}</p>
      </div>
    </div>
  );
}

/**
 * 单行截断文本（原型 .clip）：悬停或键盘聚焦时用 CSS tooltip 查看完整值，
 * 长名称、地址、凭据不会撑开表格列。
 */
export function ClipText({
  text,
  className,
  as: Tag = "span",
}: {
  text: string;
  className?: string;
  as?: "span" | "div";
}) {
  return (
    <Tag tabIndex={0} title={text} aria-label={text} className={cn("clip max-w-[190px]", className)}>
      {text}
    </Tag>
  );
}

/** 主键名单元格样式（原型 .name）。 */
export const tableTextClass = "text-xs font-semibold text-foreground";
/** 名单元格下方的补充说明（原型 .subline）。 */
export const tableSublineClass = "mt-0.5 text-[10px] font-normal text-muted-foreground";

export const tableHeadClass =
  "whitespace-nowrap bg-surface-secondary px-2.5 py-2 text-left text-[10px] font-bold tracking-[0.05em] text-muted-foreground";
export const tableCellClass = "whitespace-nowrap border-t border-row-line px-2.5 py-2 align-middle text-xs text-ink-soft";
