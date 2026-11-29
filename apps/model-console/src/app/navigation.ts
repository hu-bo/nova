import { BarChart3, Boxes, ServerCog } from "lucide-react";
import type { LinkProps } from "@tanstack/react-router";

export const navigation = [
  { to: "/models", label: "模型目录", icon: Boxes },
  { to: "/providers", label: "Provider 连接", icon: ServerCog },
  { to: "/usage", label: "用量与费用", icon: BarChart3 },
] as const satisfies ReadonlyArray<{ to: LinkProps["to"]; label: string; icon: typeof Boxes }>;
