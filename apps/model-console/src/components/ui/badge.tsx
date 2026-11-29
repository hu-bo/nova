import { cn } from "@/lib/utils";
import type { ReactNode } from "react";

type BadgeVariant = "default" | "success" | "warning" | "danger" | "primary" | "tag";

/** 徽标配色表（原型 .chip 系列）：新增语义状态在此登记即可。 */
const variantClasses = {
  default: "bg-[#f0f2f5] text-muted-foreground",
  success: "bg-success-soft text-success",
  warning: "bg-warning-soft text-warning",
  danger: "bg-danger-soft text-danger",
  primary: "bg-accent-soft text-accent-soft-foreground",
  tag: "rounded-md bg-surface-tertiary text-ink-soft",
} satisfies Record<BadgeVariant, string>;

export interface BadgeProps {
  variant?: BadgeVariant;
  className?: string;
  children?: ReactNode;
  title?: string;
}

export function Badge({ className, variant = "default", children, ...props }: BadgeProps) {
  return (
    <span
      data-slot="badge"
      className={cn(
        "inline-flex min-h-5 shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 align-middle text-[10px] font-bold leading-none",
        variantClasses[variant],
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}
