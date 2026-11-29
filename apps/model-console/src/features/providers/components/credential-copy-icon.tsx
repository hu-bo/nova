import { Check, Clipboard, LoaderCircle } from "lucide-react";

/**
 * 复制密钥按钮的三态图标：已复制 → 复制中 → 默认。
 * guard clause 依次短路，避免嵌套三元；列表与编辑弹窗共用同一份状态映射。
 */
export function CredentialCopyIcon({ copied, pending }: { copied: boolean; pending: boolean }) {
  if (copied) return <Check className="size-3.5 text-success" aria-hidden="true" />;
  if (pending) return <LoaderCircle className="size-3.5 animate-spin" aria-hidden="true" />;
  return <Clipboard className="size-3.5" aria-hidden="true" />;
}
