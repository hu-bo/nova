import { useCallback, useEffect, useRef, useState } from "react";
import { revealProviderCredential } from "@/api/client";

/**
 * 复制 Provider 明文凭据：点击时才向服务端 reveal，明文只进剪贴板不进组件状态。
 * 返回按 providerId 区分的 pending/copied 反馈，供列表与编辑弹窗共用。
 * 失败反馈由请求层的全局 Toast 负责，这里只需避免未处理的 rejection。
 */
export function useProviderCredentialCopy() {
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const resetTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // 卸载时清掉"已复制"回显定时器，避免对已销毁组件 setState。
  useEffect(() => () => clearTimeout(resetTimer.current), []);

  const copy = useCallback(async (providerId: string) => {
    setPendingId(providerId);
    try {
      const { credential } = await revealProviderCredential(providerId);
      await navigator.clipboard.writeText(credential);
      setCopiedId(providerId);
      clearTimeout(resetTimer.current);
      resetTimer.current = setTimeout(() => setCopiedId(null), 2000);
    } catch {
      // 请求层已提示，复制按钮保持原状态即可。
    } finally {
      setPendingId(null);
    }
  }, []);

  return { copy, pendingId, copiedId };
}
