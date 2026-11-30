import {
  type SkillCatalogDiagnostic,
  type SkillCatalogEntry,
  type SkillCatalogStatus,
  type SkillSource,
  type SkillUnavailability,
} from "@nova/agent-ui-contracts";
import { evaluateSkillApplicability } from "./skill-definition.js";
import {
  catalogEntryFromVersion,
  DEFAULT_REQUIREMENTS,
  normalizeRelativeDir,
  SCENARIO_BUILTIN_RUNTIME_IDS,
  type SkillEnvironment,
} from "./skill.service.js";
import type { SkillRepository } from "./skill.repository.js";
import type { LocalCatalogView, SkillDirectoryPort } from "./skill-directory.js";
import type { SkillRow } from "../../../database/schema/skill.table.js";
import type { SkillVersionRow } from "../../../database/schema/skill-version.table.js";

/**
 * 合并目录查询（docs/design/nova-skills.md §3.1、§8.2 GET /skills、P0-C4）。
 * 内置 + 平台 + 用户全局 + 当前逻辑工作区的已接受快照。
 * 只读：本函数不触发扫描或快照 RPC；Runner 状态只作为单独的目录诊断返回。
 * 分页游标只作用于平台来源；本地条目按用户/项目归属查询，正文走版本详情接口。
 */

export type SkillCatalogQuery = {
  source?: SkillSource | undefined;
  q?: string | undefined;
  cursor?: string | undefined;
  limit: number;
};

export type SkillCatalogResult = {
  items: SkillCatalogEntry[];
  nextCursor: string | null;
  /** 本地目录状态（查询覆盖 Runner 时返回）；与「用户没有技能」严格区分（P0-H5）。 */
  catalog: {
    runnerId: string;
    status: SkillCatalogStatus;
    revision: number;
    complete: boolean;
    diagnostics: SkillCatalogDiagnostic[];
  } | null;
};

export type CatalogSource = {
  repository: SkillRepository;
  directory: SkillDirectoryPort;
};

export async function listSkillCatalog(
  source: CatalogSource,
  environment: SkillEnvironment,
  query: SkillCatalogQuery,
): Promise<SkillCatalogResult> {
  const { repository, directory } = source;
  const items: SkillCatalogEntry[] = [];

  if (acceptsSource(query.source, "builtin")) {
    for (const row of await repository.listBuiltins()) {
      const runtimeId = `nova.${row.slug}`;
      if (SCENARIO_BUILTIN_RUNTIME_IDS.has(runtimeId)) continue;
      const version = row.currentPublishedVersionId ? await repository.findVersionById(row.currentPublishedVersionId) : undefined;
      if (version) items.push(builtinEntry(row, version, environment, runtimeId));
    }
  }

  let nextCursor: string | null = null;
  if (acceptsSource(query.source, "platform")) {
    const cursor = parseCursor(query.cursor);
    const rows = await repository.listPlatform(environment.ownerUserId, {
      limit: query.limit,
      ...(cursor ? { cursor } : {}),
      ...(query.q ? { q: query.q } : {}),
    });
    const page = rows.slice(0, query.limit);
    for (const row of page) {
      const version = row.currentPublishedVersionId ? await repository.findVersionById(row.currentPublishedVersionId) : undefined;
      items.push(platformEntry(row, version, environment));
    }
    if (rows.length > query.limit && page.length > 0) {
      const last = page.at(-1)!;
      nextCursor = `${last.updatedAt.toISOString()}|${last.id}`;
    }
  }

  const wantsLocal = query.source === undefined || query.source === "runner-global" || query.source === "runner-project";
  const view =
    wantsLocal && !environment.localSkillCatalog && environment.runnerRowId
      ? directory.view(environment.runnerRowId, environment.ownerUserId)
      : undefined;
  if (wantsLocal) items.push(...(await localEntries(source, environment, query)));
  let catalog: SkillCatalogResult["catalog"] = null;
  if (environment.localSkillCatalog && environment.runnerRowId) {
    catalog = {
      runnerId: environment.runnerRowId,
      status: environment.localSkillCatalog.status ?? "offline",
      revision: environment.localSkillCatalog.revision ?? 0,
      complete: environment.localSkillCatalog.complete,
      diagnostics: [...environment.localSkillCatalog.diagnostics],
    };
  } else if (view) catalog = catalogMeta(view, environment);

  return {
    items: applyShadowing(items).filter(
      (item) => (!query.source || item.source === query.source) && matchesQuery(item, query.q),
    ),
    nextCursor,
    catalog,
  };
}

async function localEntries(
  source: CatalogSource,
  environment: SkillEnvironment,
  query: SkillCatalogQuery,
): Promise<SkillCatalogEntry[]> {
  const rows = environment.localSkillCatalog
    ? await source.repository.listLocalForVersionIds({
        ownerUserId: environment.ownerUserId,
        projectId: environment.projectId,
        versionIds: environment.localSkillCatalog.versionIds,
      })
    : await source.repository.listLocalForEnvironment({
        ownerUserId: environment.ownerUserId,
        projectId: environment.projectId,
        runnerRowId: environment.runnerRowId,
        workspaceId: environment.workspaceId,
        relativeCwd: normalizeRelativeDir(environment.relativeCwd),
      });
  rows.sort((left, right) => {
    const leftProjectMatch = left.skill.projectId === environment.projectId ? 0 : 1;
    const rightProjectMatch = right.skill.projectId === environment.projectId ? 0 : 1;
    return leftProjectMatch - rightProjectMatch;
  });
  const seen = new Set<string>();
  const entries: SkillCatalogEntry[] = [];
  for (const { skill, version } of rows) {
    if (query.source === "runner-global" && skill.source !== "runner-global") continue;
    if (query.source === "runner-project" && skill.source !== "runner-project") continue;
    const scope = skill.source === "runner-global" ? "global" : "project";
    const identity = localScopeNameKey(scope, skill.slug);
    if (seen.has(identity)) continue;
    seen.add(identity);

    const reasons: SkillUnavailability[] = [];
    if (skill.disabled) reasons.push({ code: "disabled", message: "技能已停用，不能新选择" });
    if (skill.source === "runner-project" && (!skill.projectId || skill.projectId !== environment.projectId))
      reasons.push({ code: "out_of_scope", message: "本地技能未归属当前逻辑工作区" });
    reasons.push(
      ...evaluateSkillApplicability(version.requirements ?? DEFAULT_REQUIREMENTS, {
        ...environment, hasResources: Boolean(version.resources?.length), skillId: `nova.${skill.slug}`,
        mode: environment.mode,
        hasWorkspace: environment.hasWorkspace,
        hostToolNames: environment.hostToolNames,
        storageConfigured: environment.storageConfigured,
      }).reasons,
    );
    entries.push(
      catalogEntryFromVersion(skill, version, {
        status: reasons.length === 0 ? "available" : "unavailable",
        reasons,
      }),
    );
  }
  return entries;
}

function localScopeNameKey(scope: "global" | "project", name: string): string {
  return `${scope}|${name}`;
}

function builtinEntry(row: SkillRow, version: SkillVersionRow, environment: SkillEnvironment, runtimeId: string): SkillCatalogEntry {
  const reasons = evaluateSkillApplicability(version.requirements ?? DEFAULT_REQUIREMENTS, {
    ...environment, hasResources: Boolean(version.resources?.length), skillId: runtimeId,
    mode: environment.mode,
    hasWorkspace: environment.hasWorkspace,
    hostToolNames: environment.hostToolNames,
    storageConfigured: environment.storageConfigured,
  }).reasons;
  return {
    ...catalogEntryFromVersion(row, version, { status: reasons.length === 0 ? "available" : "unavailable", reasons }),
    id: runtimeId,
  };
}

function platformEntry(row: SkillRow, version: SkillVersionRow | undefined, environment: SkillEnvironment): SkillCatalogEntry {
  const base: SkillCatalogEntry = version
    ? catalogEntryFromVersion(row, version, { status: "available", reasons: [] })
    : {
        id: row.id,
        version: "0.0.0",
        name: row.displayName ?? row.slug,
        description: row.description,
        source: "platform",
        requirements: row.draftRequirements ?? DEFAULT_REQUIREMENTS,
        projectId: row.projectId,
        runnerId: null,
        workspaceId: null,
        cwd: null,
        sha256: null,
        applicability: { status: "unavailable", reasons: [] },
        disabled: row.disabled,
      };
  const reasons = [...base.applicability.reasons];
  if (!version) reasons.push({ code: "version_unavailable", message: "技能尚未发布，不能选择" });
  if (row.projectId && row.projectId !== environment.projectId)
    reasons.push({ code: "out_of_scope", message: "技能绑定了其它项目，当前会话不可用" });
  if (row.disabled) reasons.push({ code: "disabled", message: "技能已停用，不能新选择" });
  reasons.push(
    ...evaluateSkillApplicability(base.requirements, {
      ...environment, hasResources: Boolean(version?.resources?.length), skillId: `nova.${row.slug}`,
      mode: environment.mode,
      hasWorkspace: environment.hasWorkspace,
      hostToolNames: environment.hostToolNames,
      storageConfigured: environment.storageConfigured,
    }).reasons,
  );
  return { ...base, applicability: { status: reasons.length === 0 ? "available" : "unavailable", reasons } };
}

/**
 * 同名覆盖展示（§4.3 身份与覆盖）：项目 > 用户全局；被遮蔽的全局项仍返回并标注。
 * 内置以 `nova.*` 确切 ID 呈现，不参与磁盘 slug 覆盖判定（磁盘同名文件不替换内置）。
 */
function applyShadowing(items: SkillCatalogEntry[]): SkillCatalogEntry[] {
  const projectBySlug = new Set(
    items.filter((item) => item.source === "runner-project").map((item) => item.name.toLowerCase()),
  );
  if (projectBySlug.size === 0) return items;
  return items.map((item) => {
    if (item.source !== "runner-global" || !projectBySlug.has(item.name.toLowerCase())) return item;
    const shadow = items.find(
      (other) => other.source === "runner-project" && other.name.toLowerCase() === item.name.toLowerCase(),
    );
    return {
      ...item,
      shadowedBy: {
        name: item.name,
        source: "runner-project" as SkillSource,
        runnerId: shadow?.runnerId ?? item.runnerId,
        projectId: shadow?.projectId ?? null,
      },
    };
  });
}

function catalogMeta(view: LocalCatalogView, environment: SkillEnvironment): SkillCatalogResult["catalog"] {
  return {
    runnerId: environment.runnerRowId!,
    status: view.status,
    revision: view.revision,
    complete: view.complete,
    diagnostics: [...view.diagnostics],
  };
}

function acceptsSource(filter: SkillSource | undefined, candidate: SkillSource): boolean {
  return filter === undefined || filter === candidate;
}

function matchesQuery(item: SkillCatalogEntry, q?: string): boolean {
  if (!q) return true;
  const needle = q.toLowerCase();
  return item.name.toLowerCase().includes(needle) || item.description.toLowerCase().includes(needle);
}

function parseCursor(cursor: string | undefined): { updatedAt: Date; id: string } | undefined {
  if (!cursor) return undefined;
  const [date, id] = cursor.split("|");
  if (!date || !id) throw new Error("Invalid cursor");
  const updatedAt = new Date(date);
  if (Number.isNaN(updatedAt.getTime())) throw new Error("Invalid cursor");
  return { updatedAt, id };
}
