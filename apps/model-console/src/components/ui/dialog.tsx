import { Modal as HeroUIModal } from "@heroui/react";
import { X } from "lucide-react";
import { useEffect, useRef, type ReactNode } from "react";

import { cn } from "@/lib/utils";

export interface DialogProps {
  open: boolean;
  title: string;
  description?: string | undefined;
  children: ReactNode;
  onClose: () => void;
  size?: "sm" | "md" | "lg";
  closeLabel?: string;
}

const sizeClasses = {
  sm: "max-w-[400px]",
  md: "max-w-[460px]",
  lg: "max-w-[560px]",
} as const;

/** 弹窗底部操作行：通栏分隔线 + 右对齐按钮（原型 .dialog-footer），需配 px-4 py-3.5 的 Dialog.Body 使用。 */
export const dialogFooterClass = "-mx-4 -mb-3.5 mt-1 flex justify-end gap-2 border-t border-border px-4 py-3";

export function Dialog({ open, title, description, children, onClose, size = "md", closeLabel = "关闭" }: DialogProps) {
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const initialFocusTargetRef = useRef<HTMLElement | null>(null);

  // Remember the element that opened the dialog so focus can return to it on close.
  useEffect(() => {
    if (open) return;
    const rememberPointerTarget = (event: PointerEvent) => {
      if (!(event.target instanceof Element)) return;
      returnFocusRef.current = event.target.closest<HTMLElement>(
        "button, a[href], input, select, textarea, [tabindex]:not([tabindex='-1'])",
      );
    };
    const rememberKeyboardTarget = () => {
      if (document.activeElement instanceof HTMLElement) returnFocusRef.current = document.activeElement;
    };
    document.addEventListener("pointerdown", rememberPointerTarget, true);
    document.addEventListener("keydown", rememberKeyboardTarget, true);
    return () => {
      document.removeEventListener("pointerdown", rememberPointerTarget, true);
      document.removeEventListener("keydown", rememberKeyboardTarget, true);
    };
  }, [open]);

  // After mount, find the element marked with data-initial-focus inside children
  // and set autoFocus via initialFocus ref if available. HeroUI Modal doesn't
  // expose a custom initialFocus prop, but it does honor `autoFocus` on the
  // first focusable element. We rely on consumer's `autoFocus` on inputs.
  useEffect(() => {
    if (!open) return;
    const t = setTimeout(() => {
      const target = document.querySelector<HTMLElement>("[data-initial-focus]");
      if (target) initialFocusTargetRef.current = target;
    }, 0);
    return () => clearTimeout(t);
  }, [open]);

  return (
    <HeroUIModal.Backdrop
      isOpen={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose();
      }}
      variant="blur"
      className="bg-[rgb(14_20_34/40%)]"
    >
      <HeroUIModal.Container size="sm" className="max-w-full">
        <HeroUIModal.Dialog
          className={cn(
            "min-w-0 max-h-[min(82vh,720px)] overflow-y-auto rounded-xl border border-border bg-surface text-surface-foreground shadow-pop",
            sizeClasses[size],
          )}
        >
          <HeroUIModal.Header className="flex items-start justify-between gap-3 border-b border-border px-4 pb-2.5 pt-3.5">
            <div className="min-w-0">
              <HeroUIModal.Heading className="text-[15px] font-bold tracking-tight text-foreground">{title}</HeroUIModal.Heading>
              {description && <p className="mt-1 text-xs leading-5 text-muted-foreground">{description}</p>}
            </div>
            <HeroUIModal.CloseTrigger
              aria-label={closeLabel}
              className={cn(
                "grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground outline-none transition",
                "hover:bg-surface-secondary hover:text-foreground",
                "focus-visible:ring-2 focus-visible:ring-focus/40",
              )}
            >
              <X className="size-4" aria-hidden="true" />
            </HeroUIModal.CloseTrigger>
          </HeroUIModal.Header>
          <HeroUIModal.Body className="min-w-0 px-4 py-3.5" data-dialog-body>
            {children}
          </HeroUIModal.Body>
        </HeroUIModal.Dialog>
      </HeroUIModal.Container>
    </HeroUIModal.Backdrop>
  );
}
