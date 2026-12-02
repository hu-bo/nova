import type { SpecTask } from '@nova/agent-ui-contracts/spec';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

export function TaskPlanPreview({ tasks }: { tasks: readonly SpecTask[] }) {
  if (!tasks.length)
    return (
      <p className="rounded-xl border border-dashed p-5 text-sm text-muted-foreground">
        还没有任务。可在 Markdown 中添加任务，或插入任务模板。
      </p>
    );
  return (
    <section aria-label="解析后的任务预览" className="space-y-3">
      {tasks.map((task) => (
        <article
          key={task.key}
          className="min-w-0 rounded-xl border bg-surface p-4 [overflow-wrap:anywhere]"
        >
          <h3 className="flex items-start gap-2 text-sm font-semibold">
            <code className="shrink-0 rounded bg-accent/10 px-2 py-0.5 text-xs text-accent">
              {task.key}
            </code>
            {task.title}
          </h3>
          <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <span>设计引用 · {task.designRef}</span>
            <span>依赖 · {task.dependsOn.join('、') || '无'}</span>
          </div>
          <div className="my-3 text-sm leading-7 [&_p]:whitespace-pre-wrap [&_pre]:overflow-auto [&_ul]:list-disc [&_ul]:pl-5">
            <ReactMarkdown remarkPlugins={[remarkGfm]}>{task.objective}</ReactMarkdown>
          </div>
          <ul className="space-y-3 border-t pt-3">
            {task.checks.map((check) => (
              <li key={check.key} className="text-xs">
                <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
                  <code>{check.key}</code>
                  <span>{check.label}</span>
                  <span className="text-muted-foreground">
                    {check.method.kind === 'manual' ? '人工复核' : '命令验证'} ·{' '}
                    {check.criterionIds.join('、') || '未关联验收条件'}
                  </span>
                </div>
                {check.method.kind === 'command' && (
                  <dl className="mt-2 space-y-1 rounded-lg bg-surface-tertiary px-3 py-2 font-mono">
                    <div>
                      <dt className="inline">命令 </dt>
                      <dd className="inline">{check.method.command}</dd>
                    </div>
                    <div>
                      <dt className="inline">参数 </dt>
                      <dd className="inline">{JSON.stringify(check.method.args)}</dd>
                    </div>
                    <div>
                      <dt className="inline">工作目录 </dt>
                      <dd className="inline">{check.method.cwd ?? '默认'}</dd>
                    </div>
                  </dl>
                )}
              </li>
            ))}
          </ul>
        </article>
      ))}
    </section>
  );
}
