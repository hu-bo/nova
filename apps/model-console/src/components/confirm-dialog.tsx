import { AlertTriangle, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, dialogFooterClass } from "@/components/ui/dialog";

export function ConfirmDialog({
  open,
  title,
  description,
  confirmLabel,
  pending = false,
  danger = false,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  description: string;
  confirmLabel: string;
  pending?: boolean;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      title={title}
      description={description}
      size="sm"
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <div
        className={`flex gap-2.5 rounded-md p-3 text-xs leading-5 ring-1 ${danger ? "bg-danger-soft text-danger ring-danger/25" : "bg-warning-soft text-warning ring-warning/25"}`}
      >
        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
        <p>此操作会立即影响后续模型配置，请确认当前资源与影响范围。</p>
      </div>
      <div className={dialogFooterClass}>
        <Button type="button" size="sm" onPress={onClose} isDisabled={pending}>
          取消
        </Button>
        <Button type="button" variant={danger ? "danger" : "primary"} size="sm" onPress={onConfirm} isDisabled={pending}>
          {pending && <LoaderCircle className="size-4 animate-spin" aria-hidden="true" />}
          {pending ? "正在处理" : confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
