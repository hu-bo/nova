import { createHash } from "node:crypto";
import {
  MAX_DESCRIPTION_LENGTH,
  MAX_SKILL_NAME_LENGTH,
  parseSkillDocument,
  SKILL_FRONTMATTER_KEYS,
  validateSkillProperties,
  type SkillProperties,
} from "agent-skills-ts-sdk";
import { z } from "zod";
import {
  skillExecutionRequirementsSchema,
  supportsExecutionMode,
  type SkillApplicability,
  type SkillExecutionRequirements,
  type SkillUnavailabilityCode,
  type SkillUnavailability,
} from "@nova/agent-ui-contracts";

/**
 * SKILL.md 解析与执行配置校验（docs/design/nova-skills.md §4.1）。
 * 发布 API、本地快照接受与运行准入共用本文件，避免校验规则出现多个来源（P0-C1）。
 */

export const SKILL_NAME_MAX_LENGTH = MAX_SKILL_NAME_LENGTH;
export const SKILL_DESCRIPTION_MAX_LENGTH = MAX_DESCRIPTION_LENGTH;
/** 本地扫描边界的入口大小上限（§4.3 限制：入口大小；超限标「不完整」而非静默丢弃）。 */
export const SKILL_ENTRY_MAX_BYTES = 256 * 1024;
/** skillsPlugin 注入正文的总量预算（packages/harness 默认 40,000 字符）。 */
export const SKILL_CONTEXT_BUDGET_CHARACTERS = 40_000;

const kebabName = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;
const allowedFrontmatterFields = new Set<string>([...SKILL_FRONTMATTER_KEYS, "nova"]);
const skillMetadataValueSchema = z.union([z.string(), z.number(), z.boolean(), z.null()]);
const skillMetadataSchema = z
  .record(z.string(), skillMetadataValueSchema)
  .transform((metadata) =>
    Object.fromEntries(Object.entries(metadata).map(([key, value]) => [key, value === null ? "" : String(value)])),
  );
const skillFrontmatterSchema = z
  .object({
    name: z.string().optional(),
    description: z.string().optional(),
    license: z.string().optional(),
    compatibility: z.string().optional(),
    "allowed-tools": z.string().optional(),
    metadata: skillMetadataSchema.optional(),
  })
  .passthrough();

export type SkillIssueCode =
  | "missing_frontmatter"
  | "invalid_frontmatter"
  | "missing_name"
  | "missing_description"
  | "invalid_name"
  | "name_too_long"
  | "description_too_long"
  | "empty_body"
  | "too_large"
  | "invalid_requirements";

export type SkillIssue = { code: SkillIssueCode; message: string };
export type SkillParseIssue = SkillIssue;

export type ParsedSkillDefinition = {
  /** frontmatter `name`：小写 kebab-case，与本地目录名一致。 */
  slug: string;
  description: string;
  /** frontmatter 可选 `nova` 字段；省略时应用同一默认值。 */
  requirements: SkillExecutionRequirements;
  /** 规范化后的全文（LF 换行），即发布正文。 */
  body: string;
};

export type SkillParseResult =
  | { ok: true; definition: ParsedSkillDefinition }
  | { ok: false; issues: SkillIssue[] };

/** 换行统一为 LF；正文事实以发布版本为准，规范化保证同内容同摘要（§4.1 版本摘要）。 */
export function normalizeSkillText(text: string): string {
  return text.replace(/\r\n?/g, "\n");
}

/**
 * 解析 SKILL.md：必需 frontmatter `name`/`description`，可选 `nova` 执行配置（与平台发布配置同一 schema）。
 * 名称与说明只从 frontmatter 派生；正文要求非空但不强制结构。
 */
export function parseSkillMarkdown(input: string): SkillParseResult {
  const text = normalizeSkillText(input);
  const byteLength = Buffer.byteLength(text, "utf8");
  if (byteLength > SKILL_ENTRY_MAX_BYTES)
    return { ok: false, issues: [{ code: "too_large", message: `Skill entry exceeds ${SKILL_ENTRY_MAX_BYTES} bytes` }] };

  let document: ReturnType<typeof parseSkillDocument>;
  try {
    document = parseSkillDocument(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const isMissingFrontmatter = message.includes("must start with YAML frontmatter") || message.includes("frontmatter not properly closed");
    return {
      ok: false,
      issues: [
        isMissingFrontmatter
          ? { code: "missing_frontmatter", message: "SKILL.md must start with a '---' frontmatter block" }
          : { code: "invalid_frontmatter", message: `Frontmatter is not valid YAML: ${message}` },
      ],
    };
  }

  const frontmatterParse = skillFrontmatterSchema.safeParse(document.metadata);
  if (!frontmatterParse.success) return { ok: false, issues: frontmatterParse.error.issues.map(frontmatterTypeIssue) };
  const frontmatter = frontmatterParse.data;
  const issues = validateSkillProperties(toSkillProperties(frontmatter)).map(skillValidationIssue);

  const unsupportedFields = Object.keys(document.metadata).filter((field) => !allowedFrontmatterFields.has(field));
  if (unsupportedFields.length > 0)
    issues.push({ code: "invalid_frontmatter", message: `Unexpected frontmatter fields: ${unsupportedFields.sort().join(", ")}` });

  const slug = frontmatter.name?.trim();
  if (slug && !kebabName.test(slug) && !issues.some((issue) => issue.code === "invalid_name" || issue.code === "name_too_long"))
    issues.push({ code: "invalid_name", message: "Skill name must be lowercase kebab-case" });

  const requirementsParse = skillExecutionRequirementsSchema.safeParse(document.metadata.nova ?? {});
  if (!requirementsParse.success)
    issues.push({
      code: "invalid_requirements",
      message: `Invalid 'nova' execution requirements: ${requirementsParse.error.issues
        .map((issue) => `${issue.path.join(".") || "nova"}: ${issue.message}`)
        .join("; ")}`,
    });

  if (document.body === "") issues.push({ code: "empty_body", message: "SKILL.md body must describe the task method" });
  if (issues.length > 0) return { ok: false, issues };

  if (!slug || !frontmatter.description || !requirementsParse.success)
    return { ok: false, issues: [{ code: "invalid_frontmatter", message: "Skill frontmatter is incomplete" }] };

  return {
    ok: true,
    definition: {
      slug,
      description: frontmatter.description.trim(),
      requirements: requirementsParse.data,
      body: text,
    },
  };
}

function toSkillProperties(frontmatter: z.infer<typeof skillFrontmatterSchema>): SkillProperties {
  return {
    name: frontmatter.name?.trim() ?? "",
    description: frontmatter.description?.trim() ?? "",
    ...(frontmatter.license !== undefined ? { license: frontmatter.license } : {}),
    ...(frontmatter.compatibility !== undefined ? { compatibility: frontmatter.compatibility } : {}),
    ...(frontmatter["allowed-tools"] !== undefined ? { allowedTools: frontmatter["allowed-tools"] } : {}),
    ...(frontmatter.metadata !== undefined ? { metadata: frontmatter.metadata } : {}),
  };
}

function frontmatterTypeIssue(issue: z.ZodIssue): SkillIssue {
  const field = issue.path[0];
  if (field === "name") return { code: "missing_name", message: "Frontmatter requires 'name' as a string" };
  if (field === "description") return { code: "missing_description", message: "Frontmatter requires 'description' as a string" };
  return { code: "invalid_frontmatter", message: `Invalid frontmatter field ${issue.path.join(".")}: ${issue.message}` };
}

function skillValidationIssue(message: string): SkillIssue {
  if (message.includes("name") && message.includes("64 character limit")) return { code: "name_too_long", message };
  if (message.toLowerCase().includes("description exceeds")) return { code: "description_too_long", message };
  if (message.includes("Field 'name' must be a non-empty string")) return { code: "missing_name", message: "Frontmatter requires 'name'" };
  if (message.includes("Field 'description' must be a non-empty string"))
    return { code: "missing_description", message: "Frontmatter requires 'description'" };
  if (message.includes("name")) return { code: "invalid_name", message };
  return { code: "invalid_frontmatter", message };
}

/**
 * 版本摘要 = sha256(规范化正文 + 执行配置 + 资源清单)（§4.1、P0-C2）。
 * canonical JSON 固定键序，保证同内容同摘要、不同内容可用摘要判冲突。
 */
export function skillVersionSha256(
  definition: Pick<ParsedSkillDefinition, "body" | "requirements">,
  resources: readonly { path: string; size: number; sha256: string }[] | null,
): string {
  const canonical = JSON.stringify({
    body: normalizeSkillText(definition.body),
    requirements: {
      allowedModes: [...definition.requirements.allowedModes].sort(),
      requiredTools: [...definition.requirements.requiredTools].sort(),
      requiresWorkspace: definition.requirements.requiresWorkspace,
      requiresPublishing: definition.requirements.requiresPublishing,
    },
    resources: resources
      ? [...resources]
          .map((resource) => ({ path: resource.path, size: resource.size, sha256: resource.sha256.toLowerCase() }))
          .sort((a, b) => a.path.localeCompare(b.path))
      : null,
  });
  return createHash("sha256").update(canonical, "utf8").digest("hex");
}

/** 目录展示与入队校验共用的运行环境上下文（§3 第 4 条、§4.1 执行配置表）。 */
export type SkillAdmissionContext = {
  backendId?: string;
  hasResources?: boolean;
  skillId?: string;
  mode: "plan" | "build" | "auto";
  hasWorkspace: boolean;
  /** 当前宿主按模式实际提供的工具名；requiredTools 只能引用其中已有工具，不注册新工具（红线 1）。 */
  hostToolNames: ReadonlySet<string>;
  /** 产物存储可用性（能力位预占；MinIO 未配置时要求发布文件的技能不可选，§5.3）。 */
  storageConfigured: boolean;
};

/** 静态适用性评估：只收紧宿主能力，返回机器可读原因供目录与选择器展示（§3.1）。 */
export function evaluateSkillApplicability(
  requirements: SkillExecutionRequirements,
  context: SkillAdmissionContext,
): SkillApplicability {
  const reasons: SkillUnavailability[] = [];
  if (context.backendId === "opencode" && (context.hasResources || context.skillId === "nova.spec" || requirements.requiresPublishing))
    reasons.push({ code: "tools_unavailable", message: "OpenCode 目前仅支持纯正文技能；资源、Spec 与产物发布尚未接入" });
  if (!supportsExecutionMode(context.backendId ?? "nova", context.mode))
    reasons.push({ code: "mode_not_allowed", message: "OpenCode 目前仅开放 Build 模式" });
  if (!requirements.allowedModes.includes(context.mode))
    reasons.push({
      code: "mode_not_allowed" satisfies SkillUnavailabilityCode,
      message: `技能仅允许模式 ${requirements.allowedModes.join("/")}，当前为 ${context.mode}`,
    });
  if (requirements.requiresWorkspace && !context.hasWorkspace)
    reasons.push({ code: "workspace_required", message: "技能需要绑定工作区" });
  if (requirements.requiresPublishing && !context.storageConfigured)
    reasons.push({ code: "storage_unavailable", message: "文件产出暂不可用" });
  const missingTools = requirements.requiredTools.filter((tool) => !context.hostToolNames.has(tool));
  if (missingTools.length > 0)
    reasons.push({ code: "tools_unavailable", message: `当前环境缺少技能要求的工具：${missingTools.join("、")}` });
  return { status: reasons.length === 0 ? "available" : "unavailable", reasons };
}

/** 入队拒绝时把评估结果转换成明确原因文案；调用方负责抛出 DomainError。 */
export function skillApplicabilityMessage(applicability: SkillApplicability): string {
  return applicability.reasons.map((reason) => reason.message).join("；");
}
