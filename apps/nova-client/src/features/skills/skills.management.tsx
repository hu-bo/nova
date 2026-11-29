import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, LoaderCircle, X } from 'lucide-react';
import { createSkill, disableSkill, getSkill, listSkillVersions, publishSkillVersion, updateSkillDraft } from '@/api/generated/skills';
import type { CreateSkillBody } from '@/api/generated/projectsAPI.schemas';
import { errorMessage } from '@/api/api-error';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useIdentity } from '@/features/auth';
import { queryKeys } from '@/api/query-keys';

const NEW_SKILL_BODY = `---
name: new-skill
description: 用一句话说明技能解决的问题。
---

说明适用场景、输入、执行方法和预期结果。
`;

function nextVersion(version: string | null): string {
  if (!version) return '1.0.0';
  const match = /^(\d+)\.(\d+)\.(\d+)(?:[-+][\w.-]+)?$/.exec(version);
  if (!match?.[1] || !match[2] || !match[3]) return '1.0.0';
  return `${match[1]}.${match[2]}.${BigInt(match[3]) + 1n}`;
}

export function SkillsManagementPanel({
  initialSkillId,
  projectId,
  onClose,
  onOpenVersion,
}: {
  initialSkillId: string | null;
  projectId: string | null;
  onClose: () => void;
  onOpenVersion: (skillId: string, version: string) => void;
}) {
  const { identity } = useIdentity();
  const queryClient = useQueryClient();
  const [skillId, setSkillId] = useState(initialSkillId);
  const [body, setBody] = useState(NEW_SKILL_BODY);
  const [version, setVersion] = useState('1.0.0');
  const [confirmDisable, setConfirmDisable] = useState(false);
  const detail = useQuery({
    queryKey: ['skills', 'management', identity?.identityId ?? 'anonymous', skillId ?? 'new'],
    enabled: Boolean(identity && skillId),
    queryFn: ({ signal }) => getSkill(skillId!, { signal }),
  });
  const versions = useQuery({
    queryKey: ['skills', 'versions', identity?.identityId ?? 'anonymous', skillId ?? 'new'],
    enabled: Boolean(identity && skillId),
    queryFn: ({ signal }) => listSkillVersions(skillId!, { limit: 50 }, { signal }),
  });

  useEffect(() => {
    setSkillId(initialSkillId);
    setBody(NEW_SKILL_BODY);
    setConfirmDisable(false);
  }, [initialSkillId]);

  useEffect(() => {
    if (!detail.data) return;
    setBody(detail.data.draft?.body ?? '');
    setVersion(nextVersion(detail.data.currentPublished?.version ?? null));
  }, [detail.data]);

  async function refreshSkillQueries(id: string) {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: queryKeys.skills.root(identity?.identityId ?? 'anonymous') }),
      queryClient.invalidateQueries({ queryKey: ['skills', 'management', identity?.identityId ?? 'anonymous', id] }),
      queryClient.invalidateQueries({ queryKey: ['skills', 'versions', identity?.identityId ?? 'anonymous', id] }),
    ]);
  }

  const createMutation = useMutation({
    mutationFn: (input: CreateSkillBody) => createSkill(input),
    onSuccess: async (created) => {
      setSkillId(created.id);
      await refreshSkillQueries(created.id);
    },
  });
  const saveMutation = useMutation({
    mutationFn: () => {
      if (!skillId || !detail.data) throw new Error('技能详情尚未加载');
      return updateSkillDraft(skillId, { expectedRevision: detail.data.draftRevision, body });
    },
    onSuccess: async () => {
      if (skillId) await refreshSkillQueries(skillId);
    },
  });
  const publishMutation = useMutation({
    mutationFn: () => {
      if (!skillId || !detail.data) throw new Error('技能详情尚未加载');
      return publishSkillVersion(skillId, { expectedRevision: detail.data.draftRevision, version });
    },
    onSuccess: async () => {
      if (skillId) await refreshSkillQueries(skillId);
    },
  });
  const disableMutation = useMutation({
    mutationFn: () => {
      if (!skillId) throw new Error('技能尚未创建');
      return disableSkill(skillId);
    },
    onSuccess: async () => {
      if (skillId) await refreshSkillQueries(skillId);
      setConfirmDisable(false);
    },
  });

  const isPending = createMutation.isPending || saveMutation.isPending || publishMutation.isPending || disableMutation.isPending;
  const requestError = createMutation.error ?? saveMutation.error ?? publishMutation.error ?? disableMutation.error;
  const isDirty = body !== (detail.data?.draft?.body ?? '');
  const canPublish = Boolean(skillId && detail.data?.draft && !isDirty && !detail.data.disabled);

  function createOrSaveDraft() {
    if (skillId) {
      saveMutation.mutate();
      return;
    }
    createMutation.mutate({ projectId, body });
  }

  return (
    <aside aria-label="技能管理" className="nova-scrollbar sticky top-4 max-h-[calc(100dvh-6rem)] min-w-0 overflow-y-auto rounded-2xl border border-slate-200 bg-white p-4">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="text-sm font-semibold text-slate-800">{skillId ? '编辑平台技能' : '新建平台技能'}</h2>
          <p className="mt-1 text-xs text-slate-500">先保存草稿，再发布不可变版本。</p>
        </div>
        <Button variant="ghost" isIconOnly size="sm" aria-label="关闭技能管理" onPress={onClose}>
          <X size={15} />
        </Button>
      </div>

      {skillId && detail.isPending && (
        <p role="status" className="mt-4 flex items-center gap-2 text-xs text-slate-500">
          <LoaderCircle size={13} className="animate-spin" aria-hidden="true" /> 正在读取草稿…
        </p>
      )}
      {skillId && detail.error && (
        <div role="alert" className="mt-4 rounded-xl bg-rose-50 p-3 text-xs text-rose-700">
          {errorMessage(detail.error)}
          <Button className="ml-2" variant="ghost" size="sm" onPress={() => void detail.refetch()}>重试</Button>
        </div>
      )}

      <label className="mt-4 block text-xs font-medium text-slate-600" htmlFor="skill-draft-body">SKILL.md 草稿</label>
      <textarea
        id="skill-draft-body"
        aria-label="SKILL.md 草稿"
        value={body}
        onChange={(event) => setBody(event.target.value)}
        disabled={isPending || Boolean(skillId && detail.isPending)}
        className="nova-scrollbar mt-2 min-h-72 w-full resize-y rounded-xl border border-slate-200 bg-white p-3 font-mono text-xs leading-5 text-slate-700 outline-none focus-visible:ring-2 focus-visible:ring-accent"
      />

      {skillId && (
        <>
          <div className="mt-4 flex items-end gap-2">
            <label className="min-w-0 flex-1 text-xs font-medium text-slate-600" htmlFor="skill-version">
              发布版本
              <Input id="skill-version" value={version} onChange={(event) => setVersion(event.target.value)} className="mt-1" />
            </label>
            <Button variant="secondary" disabled={!canPublish || isPending} onPress={() => publishMutation.mutate()}>
              发布版本
            </Button>
          </div>
          <section className="mt-5 border-t border-slate-100 pt-4">
            <h3 className="text-xs font-semibold text-slate-700">版本历史</h3>
            {versions.error && <p role="alert" className="mt-2 text-xs text-rose-700">{errorMessage(versions.error)}</p>}
            <ul className="mt-2 space-y-2">
              {(versions.data?.items ?? []).map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-2 text-xs">
                  <span className="min-w-0 truncate text-slate-500">{item.description}</span>
                  <Button variant="ghost" size="sm" onPress={() => onOpenVersion(skillId, item.version)}>
                    v{item.version}
                  </Button>
                </li>
              ))}
              {!versions.isPending && (versions.data?.items.length ?? 0) === 0 && (
                <li className="text-xs text-slate-500">还没有已发布版本。</li>
              )}
            </ul>
          </section>
          {detail.data?.disabled ? (
            <p className="mt-4 text-xs text-slate-500">该技能已停用，历史版本仍可查看。</p>
          ) : (
            <div className="mt-4 border-t border-slate-100 pt-4">
              {confirmDisable ? (
                <div className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900">
                  <p className="flex items-center gap-2"><AlertTriangle size={14} /> 停用后不能被新会话选择，历史版本会保留。</p>
                  <div className="mt-2 flex gap-2">
                    <Button variant="danger" size="sm" disabled={isPending} onPress={() => disableMutation.mutate()}>确认停用</Button>
                    <Button variant="ghost" size="sm" onPress={() => setConfirmDisable(false)}>取消</Button>
                  </div>
                </div>
              ) : (
                <Button variant="ghost" size="sm" disabled={isPending} onPress={() => setConfirmDisable(true)}>停用技能</Button>
              )}
            </div>
          )}
        </>
      )}

      {requestError && (
        <div role="alert" className="mt-4 rounded-xl bg-rose-50 p-3 text-xs text-rose-700">
          <p>{errorMessage(requestError)}</p>
          {(saveMutation.error || publishMutation.error) && (
            <Button className="mt-2" variant="ghost" size="sm" onPress={() => void detail.refetch()}>
              重新读取最新 revision
            </Button>
          )}
        </div>
      )}
      <div className="mt-4 flex gap-2">
        <Button className="flex-1" disabled={isPending || Boolean(skillId && detail.isPending)} onPress={createOrSaveDraft}>
          {isPending ? '正在保存…' : skillId ? '保存草稿' : '创建草稿'}
        </Button>
        <Button variant="ghost" disabled={isPending} onPress={onClose}>关闭</Button>
      </div>
    </aside>
  );
}
