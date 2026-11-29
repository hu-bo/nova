import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * 面板容器（原型 .panel）：工具栏 + 内容 + 脚注，圆角描边白底。
 * 表格类页面统一用它，保证密度、描边与阴影一致。
 */
export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <section
      className={cn("overflow-hidden rounded-lg border border-border bg-surface shadow-panel", className)}
    >
      {children}
    </section>
  );
}

/** 面板工具栏（原型 .panel-toolbar）：左侧标题 + 计数，右侧搜索与操作。 */
export function PanelToolbar({
  title,
  count,
  children,
}: {
  title: string;
  count?: number | undefined;
  children?: ReactNode;
}) {
  return (
    <div className="flex min-h-[42px] flex-wrap items-center justify-between gap-2.5 border-b border-border px-3 py-1.5">
      <span className="text-[11px] font-bold text-ink-soft">
        {title}
        {count !== undefined && <span className="ml-1.5 font-medium text-muted-foreground">{count} 项</span>}
      </span>
      {children && <div className="flex min-w-0 items-center gap-2">{children}</div>}
    </div>
  );
}

/** 面板脚注（原型 .panel-foot）：解释交互约定或数据范围。 */
export function PanelFoot({ children }: { children: ReactNode }) {
  return (
    <div className="border-t border-border px-3 py-2 text-[10px] leading-5 text-muted-foreground">{children}</div>
  );
}

/** 面板工具栏内的搜索框（原型 .search）。 */
export function PanelSearch({
  value,
  onChange,
  label,
  placeholder,
}: {
  value: string;
  onChange: (value: string) => void;
  label: string;
  placeholder: string;
}) {
  return (
    <input
      type="search"
      aria-label={label}
      placeholder={placeholder}
      value={value}
      onChange={(event) => onChange(event.target.value)}
      className="h-[29px] w-[min(210px,36vw)] min-w-0 rounded-md border border-border bg-field-background px-2.5 text-xs text-foreground outline-none transition placeholder:text-field-placeholder focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-focus/25"
    />
  );
}

/** 面板内的表格横向滚动区。 */
export function TableScroll({ children }: { children: ReactNode }) {
  return <div className="overflow-x-auto">{children}</div>;
}
