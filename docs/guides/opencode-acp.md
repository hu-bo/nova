# OpenCode ACP 同机试点

新建项目会话可选择 OpenCode。Worker 在配置的本地工作区启动 `opencode acp`，Nova 继续保存输入队列、Run 租约、审批、消息与 SSE 事件。已有会话保持原后端。

## 部署

在 Worker 所在机器安装 OpenCode V2（npm 包 **`@opencode/cli`**，稳定版 ≥ 2.4.1；**`opencode-ai` 1.x 是 V1 渠道，本后端不可用**），并以运行 Worker 的系统账户配置 provider、凭据和模型。API 入队预检 CLI 版本，Worker 再通过 `initialize` 验证版本、ACP v1 和 `loadSession`。跨主版本（3.x）升级须重新验收后调整门槛。

SSH 远程项目同样要求目标机安装 OpenCode V2：先 `npm uninstall -g opencode-ai` 卸载 V1，再 `npm install -g @opencode/cli`。两个渠道并存时，须保证非交互 PATH 先解析到 V2——预检和 ACP 都直接调用 `opencode`。

API 和 Worker 配置相同的环境变量：

```dotenv
NOVA_OPENCODE_PATH=/usr/local/bin/opencode
NOVA_OPENCODE_WORKSPACES=[{"runnerId":"注册的 Runner 行 UUID","workspaceId":"Runner 上报的工作区 ID","root":"/srv/workspaces/project"}]
```

Windows 全局执行 `npm install -g @opencode/cli` 后，服务端会从 PATH 定位 npm 包内的 `opencode.exe`，直接建立双向 stdio。也可用 `NOVA_OPENCODE_PATH` 指定 exe 的绝对路径；JSON 中的路径可以使用正斜杠。其它平台缺省使用 PATH 中的 `opencode`。每个 Runner／工作区组合必须恰有一个映射；`root` 为 Worker 本机绝对目录。API 预检也需要访问该目录及 CLI，分进程部署时两者需具备相同的本机路径视图。

项目仍绑定 Runner，保留工作区注册、归属、文件浏览与本地资源快照。项目目录是工作区内的相对路径，服务端解析真实路径并拒绝越界和跳出根目录的符号链接。映射是部署者提供的受信配置，不能把其它机器上 Runner 的路径映射为本机目录。

在新项目会话选择 OpenCode 后，可填写执行机的 `provider/model`，或留空使用上游默认模型。模型 ID 在执行时按上游公布的选项校验。不会使用 Nova 模型网关、凭据或价格快照。回合 token、上下文用量及会话累计成本保存于运行检查点；统一计费尚未接入。

## 当前能力

- Build 文字对话、推理块、工具调用与结果；多轮加载同一上游会话。
- 单次允许或拒绝。审批留在 running Run 内，持有执行槽并持续续租；API 回复通过数据库供有效 fence 的 Worker 读取。尚未开放上游 always 与 Nova 会话允许的映射。
- 显式选择的纯正文 Skill 在入队时校验归属、版本和能力，并固定正文；提交为仅 assistant 可见的上下文。带资源、宿主工具依赖、产物发布要求的 Skill 暂不准入。
- 取消等待 `stopReason: cancelled`，deadline 按 timed_out 结算。断线、协议错误或无法确认的工具结果按失败结算，保存已取得的记录与有限 stderr。关闭 stdin 后等待退出，超时清理本次子进程树。

Plan、Auto、Goal、Spec、附件、Agent profile 和 Nova 执行预算暂不开放，上述功能可在 Nova 后端会话使用。SSH 远程执行已接通双向 exec、版本预检与 keepalive；断连进程清理等放行项见[设计文档「SSH 独立放行」](../design/opencode-runtime-alternatives.md#验收)。

## 恢复约束

发送 prompt 前，先持久化提交尝试、Nova 输入／消息 ID 和上游会话映射。Worker 接管已尝试提交的 Run 时只调用 `session/load`，按已知消息、工具 ID 与用户消息证据补齐当前 Run，不自动重发输入。无法确认上游终态的 Run 以 `OPENCODE_RUN_INTERRUPTED` 结束，旧审批关闭。新 Run 可以继续同一会话；重绑 Runner 或清除上下文后创建新上游上下文。

## 验证

协议替身与数据库测试：

```powershell
pnpm --filter @nova/nova-server exec node --import tsx --test tests/opencode-runtime.test.ts tests/skill-service.test.ts
$env:TEST_DATABASE_URL = '专用测试 PostgreSQL URL'
pnpm --filter @nova/nova-server exec node --import tsx --test tests/opencode.integration.test.ts
```

真实 CLI + 模拟 provider（临时目录，独立 OpenCode 数据／配置，不使用真实模型凭据）：

```powershell
$env:NOVA_OPENCODE_TEST_PATH = 'C:/path/to/opencode.exe'
pnpm --filter @nova/nova-server exec node --import tsx --test tests/opencode-cli.test.ts
```

设置 `NOVA_OPENCODE_TEST_PATH=global` 可验证本机全局安装与默认 PATH 解析。

数据库套件用独立 schema，审批回复在另一 Node 进程提交。真实 CLI 套件覆盖模型选择、固定 Skill 注入、审批、多轮、用量和 Worker 中断后的只读回放。协议套件还覆盖提交标记保存失败、拒绝、重复回放、取消、deadline 和并发目录隔离。
