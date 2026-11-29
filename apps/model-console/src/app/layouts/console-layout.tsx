import { LogOut } from "lucide-react";
import { Link, Outlet, useLocation } from "@tanstack/react-router";
import { useAuth } from "@/features/auth";

import { navigation } from "../navigation";

export function ConsoleLayout() {
  const auth = useAuth();
  const location = useLocation();
  const active = navigation.find((item) => location.pathname.startsWith(item.to)) ?? navigation[1]!;

  return (
    <div className="min-h-screen bg-background">
      <aside
        aria-label="主导航"
        className="flex flex-col border-b border-border bg-sidebar md:fixed md:inset-y-0 md:left-0 md:z-40 md:w-64 md:border-b-0 md:border-r"
      >
        <Brand />
        <Navigation />
        <div className="mt-auto hidden shrink-0 border-t border-border px-3 py-2 md:block">
          <Account name={auth.displayName || "管理员"} onLogout={auth.logout} />
        </div>
      </aside>

      <div className="md:ml-64">
        <header className="sticky top-0 z-30 flex h-[54px] items-center justify-between gap-3 border-b border-border bg-surface/90 px-3.5 backdrop-blur md:px-6">
          <p className="truncate text-xs font-semibold text-ink-soft">{active.label}</p>
          <div className="flex shrink-0 items-center gap-3">
            <span className="hidden text-[11px] text-muted-foreground lg:inline">模型配置管理 · 不在推理请求路径中</span>
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-full border border-success-soft bg-success-soft px-2 py-1 text-[10px] font-bold text-success before:size-1.5 before:rounded-full before:bg-success before:content-['']">
              管理面
            </span>
          </div>
        </header>

        <main className="mx-auto max-w-[1560px] px-3 py-4 md:px-6 md:py-5">
          <Outlet />
        </main>
      </div>
    </div>
  );
}

function Brand() {
  return (
    <div className="flex h-[54px] shrink-0 items-center gap-2.5 border-b border-border px-4 md:h-[49px]">
      <div className="grid size-7 shrink-0 place-items-center rounded-[10px] bg-accent text-sm font-extrabold text-accent-foreground">
        N
      </div>
      <div className="min-w-0">
        <p className="truncate text-sm font-bold tracking-tight text-foreground">Nova</p>
        <p className="mt-px text-[9px] font-medium tracking-wide text-muted-foreground">Coding workspace</p>
      </div>
    </div>
  );
}

function Navigation() {
  return (
    <nav
      aria-label="模型配置导航"
      className="flex gap-1 overflow-x-auto p-2 md:grid md:flex-1 md:content-start md:overflow-y-auto md:p-3"
    >
      {navigation.map((item) => (
        <Link
          key={item.to}
          to={item.to}
          activeOptions={{ includeSearch: false }}
          activeProps={{ "aria-current": "page" as const }}
          className="inline-flex min-h-[34px] shrink-0 items-center gap-2.5 rounded-md px-2.5 text-xs font-semibold text-muted-foreground transition-colors hover:bg-surface-secondary hover:text-foreground aria-[current=page]:bg-accent-soft aria-[current=page]:text-accent-soft-foreground md:min-h-[37px] md:w-full aria-[current=page]:md:shadow-[inset_2px_0_var(--accent)]"
        >
          <item.icon className="size-[17px] shrink-0" aria-hidden="true" />
          <span className="truncate">{item.label}</span>
        </Link>
      ))}
    </nav>
  );
}

function Account({ name, onLogout }: { name: string; onLogout: () => void }) {
  return (
    <div className="flex min-w-0 items-center gap-2 px-1 py-1">
      <div className="grid size-7 shrink-0 place-items-center rounded-full bg-accent-soft text-[11px] font-bold text-accent-soft-foreground">
        {name.slice(0, 1)}
      </div>
      <p className="min-w-0 truncate text-[11px] font-semibold text-ink-soft">{name}</p>
      <button
        type="button"
        onClick={onLogout}
        aria-label="退出登录"
        title="退出登录"
        className="ml-auto grid size-7 shrink-0 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-surface-secondary hover:text-foreground"
      >
        <LogOut className="size-[15px]" aria-hidden="true" />
      </button>
    </div>
  );
}
