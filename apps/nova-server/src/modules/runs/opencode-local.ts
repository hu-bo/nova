import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, relative, resolve, sep } from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { DomainError } from "../../shared/domain-error.js";

/** 已验证的 OpenCode V2 基线（npm `@opencode/cli`）。`opencode-ai` 1.x 是 V1 渠道，ACP 行为未验证，直接拒绝；跨主版本须重新验收。 */
export const OPENCODE_MINIMUM_VERSION: readonly [number, number, number] = [2, 4, 1];
function supportedOpenCodeVersion(version: string): boolean {
  const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
  if (!match) return false;
  const [major, minor, patch] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const [minMajor, minMinor, minPatch] = OPENCODE_MINIMUM_VERSION;
  return major === minMajor && (minor > minMinor || (minor === minMinor && patch >= minPatch));
}
export const openCodeVersionSchema = z
  .string()
  .transform((value) => value.trim().replace(/^opencode\s+v?/i, ""))
  .refine(supportedOpenCodeVersion);
const workspaceSchema = z
  .array(
    z
      .object({
        runnerId: z.string().uuid(),
        workspaceId: z.string().min(1),
        root: z.string().min(1),
      })
      .strict(),
  )
  .max(256);
export type OpenCodeBinding = {
  runnerId: string | null;
  workspaceId: string;
  canonicalCwd: string;
  remoteConnectionId?: string | null | undefined;
};

/** Operator-owned mapping: Runner paths are virtual and must never become process cwd directly. */
export async function openCodeLocalDirectory(binding: OpenCodeBinding | null): Promise<string> {
  if (!binding?.runnerId || binding.remoteConnectionId)
    throw new DomainError("CONFLICT", "OpenCode requires a project on this Worker", {
      reason: "OPENCODE_LOCAL_WORKSPACE_REQUIRED",
    });
  let raw: unknown;
  try {
    raw = JSON.parse(process.env.NOVA_OPENCODE_WORKSPACES ?? "[]");
  } catch {
    throw new Error("Invalid NOVA_OPENCODE_WORKSPACES");
  }
  const entries = workspaceSchema.parse(raw);
  const matches = entries.filter(
    (entry) => entry.runnerId === binding.runnerId && entry.workspaceId === binding.workspaceId,
  );
  const entry = matches[0];
  if (matches.length !== 1 || !entry || !isAbsolute(entry.root))
    throw new DomainError("CONFLICT", "Project is not mapped to this Worker", {
      reason: "OPENCODE_LOCAL_WORKSPACE_REQUIRED",
    });
  if (
    isAbsolute(binding.canonicalCwd) ||
    /[\x00-\x1f]/.test(binding.canonicalCwd) ||
    binding.canonicalCwd.replaceAll("\\", "/").split("/").includes("..")
  )
    throw new DomainError("VALIDATION_ERROR", "Invalid project directory");
  const root = await realpath(entry.root);
  const cwd = await realpath(resolve(root, binding.canonicalCwd));
  const path = relative(root, cwd);
  if (path === ".." || path.startsWith(".." + sep) || isAbsolute(path) || !(await stat(cwd)).isDirectory())
    throw new DomainError("FORBIDDEN", "Project directory escapes its workspace");
  return cwd;
}

export function openCodeExecutable() {
  const configured = process.env.NOVA_OPENCODE_PATH;
  if (configured && configured !== "opencode") return configured;
  if (process.platform === "win32") {
    // npm's .cmd/.ps1 shims need a shell. Launch the installed binary directly for duplex stdio.
    for (const directory of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
      const root = directory.replace(/^"|"$/g, "");
      for (const candidate of [
        join(root, "opencode.exe"),
        join(root, "node_modules", "@opencode", "cli", "bin", "opencode.exe"),
      ]) {
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  return "opencode";
}
export async function verifyOpenCodeVersion(cwd: string) {
  try {
    const result = await promisify(execFile)(openCodeExecutable(), ["--version"], {
      cwd,
      timeout: 10000,
      maxBuffer: 65536,
      windowsHide: true,
    });
    const version = openCodeVersionSchema.safeParse(result.stdout);
    if (version.success) return version.data;
  } catch {
    /* Return a stable admission error without command output or local credentials. */
  }
  throw new DomainError(
    "CONFLICT",
    "OpenCode V2 (npm @opencode/cli) 2.4.1 or later is required on the execution machine; opencode-ai 1.x is the unsupported V1 channel",
    { reason: "OPENCODE_VERSION_REQUIRED" },
  );
}
