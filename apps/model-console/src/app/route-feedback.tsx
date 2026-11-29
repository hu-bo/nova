import { Link, useRouter, type ErrorComponentProps } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";

export function RoutePending() {
  return (
    <div className="min-h-screen bg-background" role="status" aria-label="正在加载页面">
      <span className="sr-only">正在加载页面</span>
      <div className="hidden border-r border-border bg-sidebar md:fixed md:inset-y-0 md:left-0 md:w-64 md:p-3">
        <div className="h-[28px] w-32 animate-pulse rounded-md bg-surface-secondary motion-reduce:animate-none" />
        <div className="mt-4 grid gap-1">
          {Array.from({ length: 3 }, (_, index) => (
            <div
              key={index}
              className="h-[37px] animate-pulse rounded-md bg-surface-secondary motion-reduce:animate-none"
            />
          ))}
        </div>
      </div>
      <div className="border-b border-border bg-surface md:ml-64 md:px-6">
        <div className="h-[53px]" />
      </div>
      <div className="md:ml-64">
        <div className="mx-auto grid max-w-[1560px] animate-pulse gap-3.5 p-3 motion-reduce:animate-none md:px-6 md:py-5">
          <div className="grid max-w-xl gap-2">
            <div className="h-3 w-28 rounded-full bg-surface-secondary" />
            <div className="h-7 w-3/5 rounded-lg bg-surface-secondary" />
          </div>
          <div className="grid gap-2.5 sm:grid-cols-3">
            {Array.from({ length: 3 }, (_, index) => (
              <div className="h-[62px] rounded-lg bg-surface ring-1 ring-border" key={index} />
            ))}
          </div>
          <div className="h-72 rounded-lg bg-surface ring-1 ring-border" />
        </div>
      </div>
    </div>
  );
}

export function RouteError({ reset }: ErrorComponentProps) {
  const router = useRouter();
  return (
    <main className="grid min-h-screen place-items-center bg-background p-6">
      <section className="text-center" role="alert">
        <h1 className="text-xl font-semibold">页面加载失败</h1>
        <p className="mt-2 text-sm text-muted-foreground">请重试，或返回后台首页。</p>
        <div className="mt-6 flex justify-center gap-3">
          <Button
            onPress={() => {
              void router.invalidate().then(reset);
            }}
          >
            重试
          </Button>
          <Link to="/providers">返回首页</Link>
        </div>
      </section>
    </main>
  );
}

export function RouteNotFound() {
  return (
    <main className="grid min-h-screen place-items-center bg-background p-6">
      <section className="text-center">
        <h1 className="text-xl font-semibold">页面不存在</h1>
        <Link to="/providers" className="mt-4 inline-block text-accent">
          返回模型配置后台
        </Link>
      </section>
    </main>
  );
}
