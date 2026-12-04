# Nova 项目会话接入 OpenCode ACP

## 目标

让新建项目会话可选择 OpenCode 作为执行后端。Nova Worker 在代码所在机器启动 `opencode acp`，由 OpenCode 调用模型、读写工作区和执行命令。Nova 负责项目归属、输入队列、Run 租约、审批、事件持久化和客户端 SSE。先交付 Worker 与工作区同机的路径，远程 SSH 单独验收。

<a id="6-替代运行时调研"></a>

**运行时选型**

| 候选 | 决策与依据 |
| --- | --- |
| OpenCode ACP | 首选。stdio 支持双向审批，`session/load` 可回放历史。同机使用子进程，远端使用 SSH exec，无需暴露服务端口。 |
| OpenCode HTTP/SSE | 若要求 Worker 退出后当前回合继续执行，或新 Worker 能接手挂起审批，再验证独立服务、实例认证和断线对账。[HTTP/SSE 候选设计](opencode-runtime-design.md) |
| 其他 CLI | Gemini CLI 优先用于验证 ACP 适配器的可移植性，goose 备选。Codex CLI、Claude Code 经 ACP 桥接后须单独验证审批与回放。Pi、Aider、OpenHands、Cline 暂不纳入试点。`opencode run --format json` 仅用于冒烟排查。 |

## 功能

| 范围 | 用户可见行为 |
| --- | --- |
| 会话与工具 | 新会话选定后端与工作目录，多轮共享同一 OpenCode 会话。用户可看流式回答、推理块、工具状态及结果。存量会话沿用已绑定的后端。 |
| 审批与中断 | 工具请求审批时可单次允许或拒绝，也可取消整个 Run。Worker 失联后显示已保存的历史和中断原因，用户可用新 Run 继续原会话。 |
| 模型与用量 | SSH 项目使用 Nova 服务端模型目录：切换模型与每次 Run 前把目录转换成 OpenCode 全局配置下发执行机（含上游端点与凭据），下拉选择 Nova 模型，执行时按会话公布的引用切换。同机试点仍使用执行机自身的 provider 与凭据。记录本回合 token；Nova 网关映射、价格快照与统一计费留待后续。 |
| 产品与工作区 | Spec、Goal、附件输入和产物发布继续使用已有后端。Runner 绑定继续承担工作区注册、归属校验、文件浏览和 Skill/Agent 资源快照。SSH 项目的文件浏览和附件摘要复用 SFTP。 |

<a id="31-skills-准入"></a>

**Skill 与模式准入。** API 与输入框按后端、环境和模式使用同一份能力判断。对用户显式选择的纯正文 Skill，入队时校验 `skillSelection` 的归属和版本，固定正文快照，提交时注入带 `annotations.audience: ["assistant"]` 的文本块。OpenCode 可自行发现工作区 Skills，首版只开放上述固定版本的显式选择。带脚本、模板的 Skill 待资源按版本和摘要交付至目标目录后开放，SSH 可经 SFTP 投递。`nova.spec` 还需接通 `spec_read`、`spec_update` 及修订校验。Plan 模式须先验证文件写入、Shell、插件和 MCP 权限边界。[有效能力](../../apps/nova-server/src/modules/runs/run-dto.ts) · [Skill 契约](../../packages/agent-ui-contracts/src/skills.ts)

<a id="4-试点实现和验收"></a>

## 实现方案

### 1. 绑定、握手与提交

1. 在 API 准入和 Worker 共用的 `runtimeAdapters` 注册 `opencode`。按项目绑定解析执行机和绝对 `cwd`，校验连接归属与工作区范围。会话与绑定版本（epoch）共同标识上游上下文，重绑后新建上下文。[适配器接口](../../apps/nova-server/src/modules/runs/runtime-adapter.ts) · [项目绑定](../../apps/nova-server/src/modules/projects/project-binding.schema.ts)
2. 版本门槛：OpenCode V2（npm `@opencode/cli`）稳定版 ≥ `2.4.1` 且同主版本；`opencode-ai` 1.x 为 V1 渠道，预检与握手均拒绝。通过 stdin/stdout 传输逐行 JSON-RPC，stderr 收日志。`initialize` 核对版本、ACP v1 和 `loadSession`。首轮以 `cwd`、`mcpServers: []` 调用 `session/new` 并保存 `sessionId`，后续 Run 用同一目录和 ID 调用 `session/load`。按上游可用选项设置模型与模式。[OpenCode ACP](https://opencode.ai/docs/cli/acp)
3. 同一上游会话串行提交。写入 `session/prompt` 前，在 checkpoint 记录 Nova 输入 ID、会话 ID、已尝试提交标记及已知消息映射。扩展 `prepare` 的恢复判断，已尝试提交的输入进入 `recover`。响应丢失时先回放，无法确认结果则记录原因并结束 Run，禁止自动重发。[Run 准备与提交](../../apps/nova-server/src/modules/runs/run.repository.ts)

### 2. 事件、审批与恢复

| ACP 来源 | Nova 处理 |
| --- | --- |
| `agent_message_chunk`、`agent_thought_chunk` | 按消息 ID 和块顺序产生 `message.started`、`block.upsert`、`text.delta`，offset 按 Nova 字符串长度计算。用 `text.reset` 修复差异，完成后提交消息。 |
| `tool_call`、`tool_call_update` | 按 `toolCallId` 更新同一工具卡片与 `tool.changed`。只有通道、增量及 offset 可核实时才发布 `tool.output`。 |
| prompt 完成响应、回放中的 `user_message_chunk` | 确认属于本次输入后，通过一次 `commit` 持久化用户消息、输入消费和 checkpoint。工具副作用和 Run 终态分别按对应证据确认。 |
| prompt 响应的 `usage`、`usage_update` | 从前者读取回合 token，从后者读取会话上下文用量。会话累计成本单独记录，重复通知和回放不得重复计费。 |

收到 `session/request_permission` 时，在同一事务保存 ACP 请求 ID、Nova interaction ID、工具调用 ID 和待审批事件。Run 保持 `running`，`execute()` 占用一个并发槽并续租。API 的 `respond` 校验归属、revision 和允许的选项后保存回复。持租约的 Worker 在心跳时按 Run、interaction 和 fence 读取回复，对原连接上的请求只答复一次 `once` 或 `reject`。`always` 的保存范围验证后再评估。[回复事务](../../apps/nova-server/src/modules/runs/run.service.ts) · [Worker 执行与心跳](../../apps/nova-server/src/modules/runs/conversation-executor.ts)

用户取消时发送 `session/cancel`，收到 `stopReason: cancelled` 后确认。超过 deadline 按 `timed_out` 结算。协议错误或断线且无法确认上游终态时按失败结算，记录已取得的工具错误和 stderr。失租的 Worker 关闭通道，由有效租约持有者清理待审批交互并结算。恢复时将 `session/load` 回放与实时流分开，按已知消息及工具 ID 补齐数据库投影。客户端从 Nova 已持久化的 SSE 游标续读。[产品事件契约](../../packages/agent-ui-contracts/src/events.ts) · [ACP 回合协议](https://agentclientprotocol.com/protocol/v1/prompt-turn)

### 3. 远程 SSH

在 `RemoteConnectionService` 增加双向 exec，沿用 `requireVerified` 的归属与主机校验。入队前用现有 `execute()` 预检远端 CLI 版本，非交互 PATH 缺少 CLI 时使用配置的绝对路径。执行期间使用无 PTY 的长连接分别传输 stdin、stdout、stderr 和退出状态，避免一次性命令的累计输出截断。远端用本机 provider 凭据，Worker 按目标机限制并发。[SSH 连接服务](../../apps/nova-server/src/modules/remotes/remote.service.ts)

审批等待期间启用 SSH keepalive。结束时关闭 stdin 并等待 OpenCode 退出。退出超时或链路中断时，待 SSH 可用后核对本次 Run 的进程组，再清理残留工具进程。远端执行和文件浏览只依赖 SSH、SFTP 和 OpenCode。

## 验收

**已有证据。** Windows 临时工作区与模拟模型的 2.4.1 探针已验证握手、模型选择、单次允许、取消和纯正文注入。审批时关闭 stdin 后进程退出，重新加载同一会话可见用户消息和失败工具记录，原审批未恢复。以下为 Nova 接入后的放行条件。

| 场景 | 操作与通过条件 |
| --- | --- |
| 多轮与隔离 | 同一项目连续提问两轮并读取文件，第二轮能引用首轮内容。刷新后最终文本和工具卡片各出现一次。并发运行两个不同 `cwd` 的会话，各自只操作绑定工作区。 |
| 审批与租约 | API 和 Worker 分进程，分别测试立即允许、拒绝、重复回复和过期 revision。允许后工具只执行一次，拒绝后无副作用，冲突回复被拒绝。审批等待期间租约持续续期，其他会话按剩余并发槽执行或排队。 |
| 取消与超时 | 分别在执行中、审批中取消，收到确认后状态为 `cancelled`。等待超过 deadline 则为 `timed_out`。两种情况均清理待审批项并释放执行槽。 |
| 重启与未知结果 | 模拟 prompt 已送达但响应丢失，以及审批期间 Worker 重启。接管方只回放并补齐可归属记录，原输入不重发，旧审批关闭。重复回放后消息、工具和用量无重复，SSE 游标连续，新 Run 可在原会话继续。 |
| 能力准入 | 模拟模型收到所选模型 ID 和入队时固定的 Skill 正文。越权、版本失效、依赖未交付资源的选择在入队前被拒绝。重复用量通知不改变回合 token 总数。 |
| SSH 独立放行 | 在无 Runner 的目标机验证非交互启动、provider 认证、文件浏览、长时间审批与断连。CLI 缺失或版本不符时拒绝入队。正常启动时 stdout 可逐帧解析，断线后 Run 收口。恢复连接后确认 OpenCode 和工具子进程均已退出。 |
