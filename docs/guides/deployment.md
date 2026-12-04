# nova-dsh 上线部署

nova-dsh 接替 nova，沿用 nova 的三个独立 Drone 配置。各应用分别构建、打包、SCP 上传并通过 SSH 发布，后端使用 Docker Compose。默认仅在 `master` 分支的 push / 手动构建触发，PR 不发布。

| 源码目录             | 当前包名                             | 服务器目录                     |
| -------------------- | ------------------------------------ | ------------------------------ |
| `apps/nova-client`   | `@nova/nova-client`                 | `/data/app/agent-web-ui/dist`  |
| `apps/nova-server`   | `@nova/nova-server`                 | `/data/app/agent-server`       |
| `apps/model-console` | `@nova/model-console`                | `/data/app/model-console/dist` |

`apps/model-console` 原名 `model-gateway-client`，目录、包名、Drone 任务名、上传路径和服务器目录已一并改名；nova-client、nova-server 仍沿用旧服务器目录。首次发布前先 `mv /data/app/model-gateway-client /data/app/model-console` 并把站点 root 指向新目录，或先发布再改 root，两种方式切换期间该站点都会短暂 404。新的 Drone 缓存卷 `/var/lib/drone-cache/pnpm/nova-model-console` 首次构建需要重新下载依赖。

## Drone 配置

沿用现有三个 Drone 任务，分别把 Configuration Path 指向对应应用的配置文件，并将源码来源切换为 nova-dsh：

| 应用          | Configuration Path              |
| ------------- | ------------------------------- |
| nova-client   | `apps/nova-client/.drone.yml`   |
| nova-server   | `apps/nova-server/.drone.yml`   |
| model-console | `apps/model-console/.drone.yml` |

每个任务都需要 checkout 整个 nova-dsh 仓库，构建命令从仓库根目录执行。仓库根目录不再提供统一发布的 `.drone.yml`。如果生产分支不是 `master`，修改三个文件中的 `trigger.branch`。停止旧 nova 的发布任务，避免覆盖同一组服务器目录。

日志出现 `does not match branch` / `no matching pipelines` 时，核对触发分支与 `trigger.branch`；`branch` 填 `master`，完整的 `refs/heads/master` 应写在 `trigger.ref`。`push` 和手动构建的 `custom` 事件都需要通过分支条件。修改配置后，使用包含修复的新提交重新构建。

日志出现 `No projects matched the filters` 时，核对 `pnpm --filter` 与应用 `package.json` 的 `name`。三个配置都通过 `APP_PACKAGE` 指定当前应用，并使用 `--fail-if-no-match`，避免未匹配到项目时跳过构建，直到复制产物才失败。

SCP 日志出现 `tar: can't open 'nova-server.tar.gz': Permission denied` 时，检查构建产物及父目录的本地权限。server 在打包后显式执行 `chmod 644`，让 SCP 镜像的默认用户可以读取压缩包，并用 `ls -ld` 输出 `/drone`、`/drone/src` 和压缩包的权限。删除 `umask` 设置只影响新建文件，重新打包已有文件时可能保留旧权限。`settings.username: root` 只指定远端 SSH 账号，不改变本地插件进程的用户。修改后应使用包含新配置的提交重新执行构建打包步骤。

若日志是 `cannot find yaml` 且包含向 HTTP 地址发起的 POST 错误，先核对 Drone Server 的 `DRONE_YAML_ENDPOINT` 与配置扩展服务日志。`context canceled` 表示请求被取消，不能据此认定仓库缺少 YAML；需从 Drone Server 容器内确认扩展地址可达，并检查同一时刻服务是否重启、请求是否被取消或触及超时。配置扩展负责返回 YAML，只有返回 HTTP 204 时才回退到仓库配置，见 [Drone Configuration Extension](https://docs.drone.io/extend/config/)。

复用三个 Drone secrets：

| Secret                    | 用途                                                        |
| ------------------------- | ----------------------------------------------------------- |
| `CURRENT_HOST`            | 目标服务器地址                                              |
| `SSH_PWD`                 | 服务器 root 的 SSH 密码，端口 22                            |
| `API_CONFIG_TOKEN_SECRET` | 仅 nova-server 任务需要，用于拉取配置中心 `nova-server/env` |

构建和运行镜像统一为 `node:22-alpine`，要求 Node ≥ 22.18；pnpm 固定为仓库的 `9.15.9`。三个任务分别使用主机缓存目录 `/var/lib/drone-cache/pnpm/nova-client`、`/var/lib/drone-cache/pnpm/nova-server` 和 `/var/lib/drone-cache/pnpm/nova-model-console`，挂载到缓存插件和构建容器的 `/cache`，pnpm store 设为 `/cache/pnpm-store`。构建前由 `restore-pnpm-cache` 使用 `drillster/drone-volume-cache` 恢复 pnpm store，构建打包成功后由 `rebuild-pnpm-cache` 使用同一插件保存缓存，再执行 SCP 和发布。两个缓存步骤的 `settings.mount` 均为 `/cache/pnpm-store`。安装使用 `--frozen-lockfile --prefer-offline`，优先复用缓存，缺少的依赖再从 registry 下载，见 [pnpm install](https://pnpm.io/cli/install#--prefer-offline)。主机缓存卷要求 Drone 仓库设为 trusted，见 [Drone Host Volumes](https://docs.drone.io/pipeline/docker/syntax/volumes/host/)。每条流水线限制并发为 1，上传目录按应用名和构建编号隔离，三个应用可以分别发布。

三个任务均按 lockfile 筛选安装本应用及其 workspace 依赖，各自只构建本应用及所需共享包：

- nova-client 构建 contracts、Casdoor 和工作台前端，从已提交的 `apps/nova-server/openapi.json` 生成客户端，不构建或启动后端。
- nova-server 仅安装服务端及 workspace 依赖，通过 `pnpm -r --filter '@nova/nova-server...' run build` 按依赖顺序统一构建。流水线依次执行恢复缓存、构建打包、保存缓存、SCP 和发布；构建打包步骤内完成配置中心拉取和产物预检，使用 `pnpm deploy` 打包 `dist`、`database`、迁移 CLI、Compose 和发布预检脚本。入口为 `dist/src/server.js`，与旧 nova 的 `dist/server.js` 不同。
- model-console 通过自身 prebuild 构建 contracts、Casdoor，并从已提交的管理端快照生成客户端。

每个应用的构建、打包和 SSH 发布命令均直接写在自身 `.drone.yml` 中。两个前端直接打包 `dist`，后端打包独立运行目录；发布步骤解压、检查入口文件、备份并替换对应应用目录。前端发布不调用 Docker、拉取服务端配置或执行数据库迁移。契约有变化时，应在开发阶段更新相应 OpenAPI 快照并提交，再分别发布。

## 配置中心与数据库

参考 `apps/nova-server/.env.example`，将新环境变量写入现有配置中心条目：`http://config.8and1.cn/api/pull/nova-server/env`。流水线不读取仓库本地 `.env`。

- `DATABASE_URL` 指向已创建的 nova-dsh 数据库；Docker 内不要用 `127.0.0.1` 指代宿主机。PostgreSQL 可在 `shared_network` 中用服务名连接，宿主机数据库可用 `host.docker.internal`。
- **首次替换使用独立数据库。** 当前迁移从创建 `projects` 等表开始，与旧 nova 不兼容，不能直接指向旧库。若要保留旧 nova 的业务数据，需要另行完成数据迁移。
- `MODEL_CONFIG_ENCRYPTION_KEY` 必须为 64 位十六进制字符串；初次生成后保持稳定，修改会影响已存模型、SSH 和 Runner 凭据的解密。
- Provider 连接配置升级需要先应用数据库迁移，再通过前端编辑器确认并保存旧模型的具体协议参数，操作和兼容规则见 [Provider 与模型配置](./model-providers.md#已有数据)。
- 生产设置 `NODE_ENV=production`、`AUTH_MODE=casdoor` 和 `AUTH_SERVICE_URL=https://auth.8and1.cn`；旧 `CASDOOR_ENDPOINT` 暂作 URL 别名，`CASDOOR_AUDIENCE` 不再需要。历史服务使用 `AUTH_SERVICE_TOKEN_TRANSPORT=query`，确认支持 Bearer 后改为 `header`。
- 联网搜索为可选能力：配置 `TAVILY_API_KEY`（app.tavily.com 申请，可选 `TAVILY_TIMEOUT_MS`）后，项目会话才会安装 `web_search` 工具。查询词由 nova-server 发给 Tavily，密钥不下发 Runner；未配置时该工具完全不存在。

Casdoor 验证器已接入 Auth Service `/api/me`，使用稳定身份 ID 唯一映射本地 UUID；新增 identity 唯一索引迁移必须随服务发布。生产预检检查配置和打包依赖，不代表已完成真实 SSO 验收。发布前按 [Casdoor 接入说明](casdoor.md) 核对回调白名单、CORS 与登录流程。

前端体积和开发界面检查可在构建后运行 `pnpm --filter @nova/nova-client check:build`。当前该命令输出 gzip 体积，并在开发界面混入产物时失败。Drone 的前端发布执行应用的 `build` 脚本。

模型管理台从已提交的管理端 `openapi.json` 快照生成代码。管理接口变更后的同步命令见 [模型管理台说明](../../apps/model-console/README.md#目录与依赖)。发布时按目标环境核对管理权限、用量查询及数据库迁移。

## 服务器与反向代理

服务器需安装 Docker Engine、Docker Compose v2，并已有 `shared_network` 外部网络。后端 Compose 项目名、服务名和容器名统一为 `nova-server`，宿主机发布目录为 `/data/app/agent-server`，容器工作目录和只读挂载目标为 `/data/app/nova-server`，HTTP 端口为 `9203`。首次改名发布时，流水线会在预检和迁移成功后停止、移除旧的 `nova-agent-server` 容器。当前 Runner 会话存在进程内，Worker 与 Runner 接入使用 `ROLE=all` 同进程，不单独启动 Worker 副本。

nova-client 和 model-console 构建时使用 `VITE_AUTH_BASE_URL=https://auth.8and1.cn/api`、`VITE_AUTH_APP_NAME=nova`；API / SSE 使用同源 `/api`。实际应用名不同需同步调整 Drone 环境变量和 Auth Service 的回调白名单。两个 UI 默认均使用 Casdoor；只有本地显式 `VITE_AUTH_MODE=dev` 才启用开发身份。

`deploy/nginx/nova-proxy.conf` 提供 SPA 回退、`/api/`、`/admin/`、`/health/`、SSE 及 Runner WebSocket 的配置，`nova-sites.conf.example` 展示如何放入现有站点。保留线上实际域名与 TLS 配置，修改后运行 `nginx -t` 再 reload。Nginx 若运行于 `shared_network` 的容器内，把代理地址换为 `nova-server:9203`，静态目录也应映射为容器可见路径。

**Runner 协议已变化：** nova-dsh 使用同一个 `9203` HTTP 服务的 `/runner/v1/connect` WebSocket，不监听旧 `9204` gRPC 端口。保留 `nova-grpc.8and1.cn` 时，要把旧 `grpc_pass` 改为 WebSocket 代理，并将 Runner 升级、地址改为 `wss://nova-grpc.8and1.cn/runner/v1/connect`。流水线不自动修改线上 Nginx 和 Runner。

Runner 单独通过 `.github/workflows/runner-release.yml` 发布，沿用 nova 的 `runner-v*` 标签、`@nnova/runner` npm 包及 Release 资产命名。Linux 保留 Rocky Linux 9 / glibc 2.34 构建，Windows 保留 Inno Setup 安装器。配置仓库的 `NPM_TOKEN` 后推送未发布过的版本标签即可触发四平台构建与发布；安装命令和产物说明见 [Runner 分发文档](../../packages/runner/README.md)。安装器已适配当前 WebSocket 地址，Linux 安装脚本的默认下载地址在打包时指向本仓库的 Release。

## 发布顺序与恢复

nova-server 任务：

1. 构建服务端和所需共享包，打包后拉取生产 `.env`，校验生产配置、认证验证器和独立包导入。
2. SCP 上传 `nova-server.tar.gz`；解压到 `/temp/app/nova-dsh/nova-server/<构建编号>/release`，创建 `logs` 目录作为日志的可写挂载点，再次预检。
3. 在暂存版本运行 `drizzle-kit migrate --config=database/drizzle.config.ts`，失败立即终止，旧后端文件和容器保持原状。不使用 schema push。
4. 停止旧容器，将旧后端目录移动到 `/data/app/nova-dsh-backups/nova-server-<构建编号>-<时间戳>/agent-server`，替换后端并启动。
5. 使用 `docker compose up -d --force-recreate --wait` 等待 Compose 中的 `/health/ready` 健康检查通过。失败会输出日志和备份位置。

两个前端任务各自构建并上传自己的压缩包，检查 `dist/index.html` 后备份、切换自己的静态目录，并设置 Nginx 读取权限。不会操作后端或另一个前端。备份位置为 `/data/app/nova-dsh-backups/<应用名>-<构建编号>-<时间戳>/<旧部署目录名>`。

**首次接替 nova 时，先完成新后端和反向代理的验收，再分别发布前端。** 三个任务之间没有自动发布顺序和健康状态依赖，后续按接口兼容关系安排发布。

这是单实例发布，后端重启期间有短暂停机。备份目录不自动清理；上传的临时文件仅在发布成功后清理。首次上线前应备份数据库。迁移可能已提交，**文件备份不等于数据库回滚**；恢复旧应用前先确认数据库兼容性。

需要恢复文件时，先停止新容器，将当前目录移到独立故障目录，再从日志里的备份位置恢复对应应用；在恢复后的 `/data/app/agent-server` 按该版本的 Compose 服务配置启动容器并检查健康状态。使用新配置时执行 `docker compose -p nova-server up -d`；恢复改名前的版本时使用该版本原有的项目名和容器名。不要把应用文件恢复当作旧 nova 数据库迁移方案。

## 模型协议错误排查日志

nova-server 已接入 `@hquant/logger-js`。开发环境输出可读日志，生产环境 stdout 为每行一条 JSON（供日志平台按字段检索），滚动文件为可读文本行（`时间 级别 [service] 消息 {附加字段}`，如 `2026-11-22 21:07:45 ERROR [nova-server] ...`），时间戳固定为上海时间（UTC+8）`YYYY-MM-DD HH:mm:ss`。Compose 把发布目录中宿主机的 `logs` 目录（`/data/app/agent-server/logs`）挂载到 `LOG_DIR` 指向的容器内同名路径，宿主机可直接查看日志。应用目录是只读绑定，可写挂载点无法在其内自动创建，因此发布脚本在解包后先创建 `logs` 目录。切换发布目录时旧日志随备份目录归档，当前目录的日志文件按天或 20 MiB 滚动，保留 30 天。直接运行生产 Node 入口时用 `LOG_DIR` 指定可写目录。

`LOG_LEVEL=info` 已包含请求开始、HTTP 响应、连接失败原因、流完成和失败摘要。临时改为 `debug` 并重启，可额外观察每个 SSE 事件的类型和结束原因。提示词、模型输出、工具参数、凭据和原始响应体不写入这些模型诊断日志。

复现后按新产生的 `runId` 查询容器 JSON 日志，将下面的 `<runId>` 替换为本次复现值。已有失败记录无法补录这些诊断：

```bash
docker compose -p nova-server logs --no-log-prefix --no-color --since=30m nova-server | grep '<runId>'
docker compose -p nova-server exec nova-server sh -c 'ls -lh /data/app/nova-server/logs'
```

对比本地与线上同一次问题的日志：

- `modelId`、`upstreamModel`、`providerOrigin`、`providerPath`、`protocol`、`reasoningFormat`、`reasoningEffort`、`maxOutputTokens`：确认实际模型配置和入口；`requestHash`、`requestBytes` 用于比较序列化请求是否一致，不输出请求原文。
- `httpStatus`、`contentType`、`contentEncoding`、`upstreamRequestId`、`elapsedMs`：核对上游响应、网关关联 ID 与超时。
- `Model request failed before response`（ERROR）：连一个 HTTP 响应都没拿到才出现，同一次失败随后仍记为 `MODEL_TRANSPORT`。`transportError` 是 fetch 原因的错误名加连接错误码（如 `ConnectTimeoutError (UND_ERR_CONNECT_TIMEOUT)`、`ERR_TLS_CERT_ALTNAME_INVALID`、`Error (ECONNRESET)`），配合同行的 `providerOrigin`、`providerPath` 区分域名解析、拒连、TLS 与被 `redirect: "error"` 拦下的重定向；错误文案可能被 fetch 实现拼上带 query 的 URL，因此不写入日志。
- `errorCode`、`errorMessage`：记录具体协议失败分支；`finishReason`、`stopped` 显示结束标记是否齐全，`reachedEof` 显示是否读到流尾，`frames`、`pendingCharacters` 显示是否有未解析帧，`toolCalls` 只记录 ID/名称是否存在及参数长度。
- `Model tool call deferred to tool validation.`（WARN）：模型给出的工具调用不能直接使用时才出现。`toolName`、`toolCallId`、`toolInputBytes`、`unavailableTool` 分别记录工具名、调用 ID、参数字节数和调用是否越出本轮工具目录；参数原文仍不写入日志。
- `Harness run failed`：模型适配器成功后，Harness 仍可能因结束原因与工具调用不匹配而拒绝该步，日志保留具体错误文案。

已用回归测试复现并修复一种网络分包敏感的错误：SSE 的 CRLF 换行在两次读取间被拆开，旧解析器无法识别帧边界并抛出 `MODEL_PROTOCOL`。这只是待核对的原因；已有失败记录仅有错误码，不能据此断定历史线上故障命中了这个分支。

工具入参是否合法只由工具自身判定（`packages/harness/src/plugins/tools/define-tool.ts`、`shared/dynamic-tool.ts`），模型适配器不再用 JSON Schema 反解出的第二份 zod 校验复述一遍。此前 `MODEL_PROTOCOL / Invalid model tool call.` 会终止整轮，用户在会话里只看到"模型返回内容异常，请稍后重试"；现在模型多写字段、把数字写成字符串、调用不可用的工具、或工具参数 JSON 不完整，都会作为 `INVALID_TOOL_INPUT`、`UNKNOWN_TOOL` 的工具结果连同位置和期望类型回喂模型，由模型在同一轮内纠正。参数 JSON 不完整且这一轮以 `length` 结束时，仍按输出上限处理，报 `MODEL_LENGTH`。`Model stream failed` 中剩下的 `MODEL_PROTOCOL` 才对应帧边界、缺失结束标记等真正的协议问题。

## 发布前验证

```bash
pnpm --fail-if-no-match --filter '@nova/nova-server...' install --frozen-lockfile
pnpm -r --fail-if-no-match --filter '@nova/nova-server...' run build
pnpm --fail-if-no-match --filter @nova/nova-server run openapi:export
pnpm --filter @nova/casdoor run build
pnpm --fail-if-no-match --filter @nova/nova-client run build
pnpm --fail-if-no-match --filter @nova/model-console run build
```

Compose 可使用不含真实凭据的独立环境文件执行 `docker compose --env-file <校验文件> -f apps/nova-server/docker-compose.yml config --quiet`。生产预检检查 Casdoor 模式、加密密钥、Auth Service 客户端配置和独立包导入。实际登录流程通过目标环境验收。

早期本地和模拟发布结果见 [发布及登录验证记录](../archive/deployment-and-auth-validation.md#发布验证)。
