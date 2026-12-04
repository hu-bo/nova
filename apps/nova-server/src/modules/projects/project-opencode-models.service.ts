import { DomainError } from "../../shared/domain-error.js";
import type { UserModelProfilesService } from "../model-config/index.js";
import type { RemoteConnectionService } from "../remotes/index.js";
// 直接引用 runs 的无依赖叶子模块（纯转换），避免 projects ↔ runs/index 循环。
import { OPENCODE_CONFIG_PATH, buildOpenCodeModelConfig, openCodeModelRef } from "../runs/opencode-model-config.js";
import type { ProjectBindingService } from "./project-binding.service.js";

/**
 * 切换模型时立即把 Nova 目录下发为执行机的 OpenCode 全局配置，使远程默认模型与界面选择一致。
 * Run 执行前的再次下发由 OpenCodeRuntime 负责（防目录漂移）；本服务只覆盖用户动作的即时生效。
 */
export class ProjectOpenCodeModelsService {
  constructor(
    private readonly bindings: Pick<ProjectBindingService, "get">,
    private readonly models: Pick<UserModelProfilesService, "listCredentialCatalog">,
    private readonly remotes: Pick<RemoteConnectionService, "writeManagedFile">,
  ) {}
  async syncModel(projectId: string, owner: string, modelId: string | null) {
    const binding = await this.bindings.get(projectId, owner);
    if (!binding?.remoteConnectionId)
      throw new DomainError("CONFLICT", "OpenCode model sync requires an SSH-bound project", {
        reason: "OPENCODE_LOCAL_WORKSPACE_REQUIRED",
      });
    const catalog = await this.models.listCredentialCatalog(owner);
    const selected = modelId ? catalog.find((entry) => entry.modelId === modelId) : undefined;
    if (modelId && !selected)
      throw new DomainError("NOT_FOUND", "Selected model is unavailable", { reason: "MODEL_UNAVAILABLE" });
    await this.remotes.writeManagedFile(
      binding.remoteConnectionId,
      owner,
      OPENCODE_CONFIG_PATH,
      buildOpenCodeModelConfig(catalog, selected ? openCodeModelRef(selected) : null).content,
    );
    return { modelId: selected?.modelId ?? (catalog[0]?.modelId ?? null) };
  }
}
