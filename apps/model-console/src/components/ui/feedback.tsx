import { Alert as HeroUIAlert, Skeleton as HeroUISkeleton } from "@heroui/react";
import { AlertCircle, ShieldAlert } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import { ApiClientError, errorMessage } from "@/api/errors";
import { Button } from "@/components/ui/button";

export function LoadingState({ label = "正在加载" }: { label?: string }) {
  return (
    <div
      role="status"
      aria-label={label}
      className="overflow-hidden rounded-lg border border-border bg-surface p-3 shadow-panel"
    >
      <span className="sr-only">{label}</span>
      <HeroUISkeleton className="h-3 w-28 rounded-full" />
      <HeroUISkeleton className="mt-3 h-9 rounded-md" />
      <HeroUISkeleton className="mt-2 h-9 rounded-md" />
      <HeroUISkeleton className="mt-2 h-9 w-4/5 rounded-md" />
    </div>
  );
}

export function ErrorState({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const forbidden = error instanceof ApiClientError && error.status === 403;
  const notified = error instanceof ApiClientError && error.notified;
  if (notified && !onRetry) return null;
  return (
    <HeroUIAlert
      status={forbidden ? "warning" : "danger"}
      data-slot="alert"
      className={cn(
        "rounded-lg p-4 ring-1",
        forbidden ? "bg-warning-soft ring-warning/25" : "bg-danger-soft ring-danger/25",
      )}
    >
      <HeroUIAlert.Indicator className="mt-0.5 shrink-0">
        {forbidden ? (
          <ShieldAlert className="size-4 text-warning" aria-hidden="true" />
        ) : (
          <AlertCircle className="size-4 text-danger" aria-hidden="true" />
        )}
      </HeroUIAlert.Indicator>
      <HeroUIAlert.Content>
        <HeroUIAlert.Title className={cn("text-sm font-bold", forbidden ? "text-warning" : "text-danger")}>
          {forbidden ? "需要管理员权限" : "加载失败"}
        </HeroUIAlert.Title>
        <HeroUIAlert.Description
          className={cn("mt-1 break-words text-xs leading-5", forbidden ? "text-warning" : "text-danger")}
        >
          {notified ? "请重试，或稍后重新打开此页面。" : errorMessage(error)}
        </HeroUIAlert.Description>
        {onRetry && !forbidden && (
          <Button type="button" variant="secondary" size="sm" className="mt-3" onPress={onRetry}>
            重试
          </Button>
        )}
      </HeroUIAlert.Content>
    </HeroUIAlert>
  );
}

export function EmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex min-h-40 flex-col items-center justify-center px-5 py-10 text-center">
      <div className="mb-3 grid size-9 place-items-center rounded-lg bg-surface-tertiary text-muted-foreground">
        {icon}
      </div>
      <h3 className="text-sm font-semibold text-ink-soft">{title}</h3>
      <p className="mt-1.5 max-w-md text-xs leading-5 text-muted-foreground">{description}</p>
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}
