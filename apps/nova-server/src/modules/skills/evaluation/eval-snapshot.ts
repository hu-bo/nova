import { createHash } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { workspaceRoot } from "../../../paths.js";
import { skillEvaluationSuiteSchema, type SkillEvaluationSuite } from "./eval.schema.js";

export type FrozenSkillSnapshot = {
  content: string;
  sha256: string;
  byteLength: number;
  resources: ReadonlyMap<string, { content: Buffer; sha256: string; byteLength: number }>;
};

export type SkillEvaluationModelConfig = {
  model: string;
  apiKey: string;
  baseURL: string;
  endpointHost: string;
};

export function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

function isInside(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return path === "" || (!isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`));
}

async function readRegularFile(path: string, allowedRoot: string): Promise<Buffer> {
  const resolvedRoot = await realpath(allowedRoot);
  const resolvedPath = await realpath(path);
  if (!isInside(resolvedRoot, resolvedPath)) throw new Error("Snapshot file resolves outside its allowed directory");
  const metadata = await stat(resolvedPath);
  if (!metadata.isFile()) throw new Error("Snapshot path is not a regular file");
  return readFile(resolvedPath);
}

export async function readEvaluationSuite(path: string): Promise<{ suite: SkillEvaluationSuite; snapshot: FrozenSkillSnapshot }> {
  const raw = await readFile(path, "utf8");
  if (Buffer.byteLength(raw, "utf8") > 2 * 1024 * 1024) throw new Error("Suite file exceeds 2 MiB");
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    throw new Error("Suite file is not valid JSON");
  }
  const suite = skillEvaluationSuiteSchema.parse(parsedJson);
  if (isAbsolute(suite.skill.path)) throw new Error("skill.path must be relative to the workspace root");
  const skillPath = resolve(workspaceRoot, suite.skill.path);
  if (!isInside(workspaceRoot, skillPath)) throw new Error("skill.path resolves outside the workspace");
  const skillBytes = await readRegularFile(skillPath, workspaceRoot);
  const content = skillBytes.toString("utf8").replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n");
  const skillDirectory = await realpath(resolve(skillPath, ".."));
  const resources = new Map<string, { content: Buffer; sha256: string; byteLength: number }>();
  for (const resource of suite.skill.resources) {
    const resourcePath = resolve(skillDirectory, ...resource.path.split("/"));
    if (!isInside(skillDirectory, resourcePath)) throw new Error(`Resource path escapes skill directory: ${resource.path}`);
    const bytes = await readRegularFile(resourcePath, skillDirectory);
    resources.set(resource.path, { content: bytes, sha256: sha256(bytes), byteLength: bytes.byteLength });
  }
  return {
    suite,
    snapshot: { content, sha256: sha256(content), byteLength: Buffer.byteLength(content, "utf8"), resources },
  };
}

export function readEvaluationModelConfig(suite: SkillEvaluationSuite, environment: NodeJS.ProcessEnv): SkillEvaluationModelConfig {
  const model = environment[suite.model.modelEnv]?.trim();
  const apiKey = environment[suite.model.apiKeyEnv]?.trim();
  const baseURL = environment[suite.model.baseUrlEnv]?.trim();
  if (!model || !apiKey || !baseURL) {
    const missing = [
      !model ? suite.model.modelEnv : undefined,
      !apiKey ? suite.model.apiKeyEnv : undefined,
      !baseURL ? suite.model.baseUrlEnv : undefined,
    ].filter((name): name is string => name !== undefined);
    throw new Error(`Missing local model configuration: ${missing.join(", ")}`);
  }
  let endpoint: URL;
  try {
    endpoint = new URL(baseURL);
  } catch {
    throw new Error(`${suite.model.baseUrlEnv} must be an absolute HTTP(S) URL`);
  }
  if ((endpoint.protocol !== "http:" && endpoint.protocol !== "https:") || endpoint.username || endpoint.password)
    throw new Error(`${suite.model.baseUrlEnv} must be an HTTP(S) URL without embedded credentials`);
  return { model, apiKey, baseURL, endpointHost: endpoint.host };
}

