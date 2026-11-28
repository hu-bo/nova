# Nova PostgreSQL 表结构评审

评审角色为 PostgreSQL 数据建模评审人。判断一列能否删除，先追写入者、读取者、故障恢复和删除路径；判断能否缩窄类型，则看业务值域、索引和对外契约。范围是 Nova 主库，截止迁移 `0020_simplify_persistence`。

本次扫描了评审前仓库中的 54 份 Markdown（其中 23 份在 `docs/`）、21 个 SQL 迁移、当前 Drizzle 表定义及服务端调用方，排除了第三方子模块和生成物。以只读查询对照开发库，22 张业务表的 252 个列名与快照吻合，迁移记录为 21 条。当前仅用户 1 行、技能和版本各 3 行，无法据此估算生产节省比例。[表定义](../../apps/nova-server/database/schema/) · [迁移记录](../../apps/nova-server/database/migrations/meta/_journal.json)

## 先修两处能复现的问题

1. **同一 Runner 每次上报全局技能都可能新增一行。** 全局技能的 `workspace_id` 和 `relative_cwd` 均为空，两列又在唯一索引中。仓储先尝试插入，发生冲突才查询旧行。在 PostgreSQL 15 隔离库中，用同一组参数连续调用两次 `insertLocalIdentity`，全局技能得到两个 ID，项目技能复用一个 ID。建议把本地身份唯一索引改为 `NULLS NOT DISTINCT` 并保留现有来源谓词。验收应覆盖重复刷新、并发刷新，以及不同 Runner 上的同名技能。每次误建身份都会让后续版本查找进入不同的技能历史。[技能仓储](../../apps/nova-server/src/modules/skills/skill.repository.ts) · [目录接收](../../apps/nova-server/src/modules/skills/skill.service.ts) · [PostgreSQL 唯一约束](https://www.postgresql.org/docs/15/ddl-constraints.html#DDL-CONSTRAINTS-UNIQUE-CONSTRAINTS)
2. **队列任务被重新领取后，上一轮 Worker 仍能写回。** 在隔离库用实际仓储领取任务，使租约到期后再次领取，`attempt` 从 1 变为 2。第一轮的续租仍能延长第二轮租约，旧成功回执能把任务置为成功，随后旧失败回执还可将其重新排队。建议从 `JobHost` 把领取时的 `attempt` 传回，三种更新都匹配 `id + running 状态 + attempt`，并处理零行更新。现有列足以区分两轮领取。验收时应确认旧回执均影响零行，第二轮仍可正常完成。[任务仓储](../../apps/nova-server/src/jobs/postgres-job-store.ts) · [Worker 调用方](../../apps/nova-server/src/jobs/job-host.ts)

## 可以缩减的列和索引

| 对象 | 建议 | 依据和验收条件 |
| --- | --- | --- |
| `jobs.schema_version` | 当前协议可删 1 列 | 入队默认写 1，领取时复制到记录，仓库内没有按此版本解析任务的 handler。若部署允许不同版本 Worker 同时消费有差异的 payload，应先实现相应解码。删除时同步修改 SQL 返回列、类型和测试夹具。 |
| `pending_inputs.consumed_at / removed_at` | 若不要求追查具体时刻，可删 2 列 | 正常消费和撤回时写入，状态、排序、幂等和恢复读取各自的业务列。仓内有测试直接断言 `consumedAt`，应改为验证消费事实、绑定的 run 和重复消费结果。若运维需要计算排队耗时，保留消费时刻。 |
| `skills.runner_id` | 删除 | 调用方传入 Runner 注册行 `runners.id`，接口按 UUID 校验。内置及平台来源可空。该列参与本地身份索引，也能一并缩短索引键。 |
| `model_configs.context_window / max_output` | `numeric(10,0)` 改为 `integer` | 接口上限为 10,000,000，当前映射反复做字符串和数字转换。可用数据库范围检查与接口对齐，验收两个边界值。价格列有小数，继续使用定点数。模型配置通常行数少，此项主要简化类型。 |
| `spec_task_attempts_spec_idx` | 候选删 1 个索引 | 历史索引和请求键唯一索引均以 `spec_id` 开头。先在有代表性的历史量下比较按 Spec 查找和删除的执行计划，再决定是否移除较窄的单列索引。 |

依据见[队列仓储](../../apps/nova-server/src/jobs/postgres-job-store.ts)、[输入消费](../../apps/nova-server/src/modules/runs/run.repository.ts)、[会话协议测试](../../apps/nova-server/tests/chat-protocol.integration.test.ts)、[模型参数校验](../../apps/nova-server/src/modules/model-config/model-config.schema.ts)、[Spec 尝试索引](../../apps/nova-server/database/schema/spec-task-attempt.table.ts)和[多列 B-tree 的前导列规则](https://www.postgresql.org/docs/15/indexes-multicolumn.html)。

会话、运行和输入 ID 已在主外观契约中使用 `cv_`、`rn_`、`pi_` 加 16 个 Base64URL 字符，对应数据库中的 12 字节随机值。继续缩短前缀只影响文本和 JSON 表示。将主键改成 16 位整数会显著限制容量；SSH 端口上限 65535 本身也超过 PostgreSQL `smallint` 的正数上限 32767。用户自增键、事件序号、修订及租约计数应按各自生命周期选型。[ID 契约](../../packages/agent-ui-contracts/src/product-ids.ts) · [数据库编码](../../apps/nova-server/database/schema/product-id.ts) · [数值类型](https://www.postgresql.org/docs/15/datatype-numeric.html)

## 需要补齐的约束和生命周期

- **使 Drizzle 定义与迁移库一致。** 从空库重放 21 个迁移后，数据库有 `runs_conversation_active_unique`、`pending_inputs_idempotency_unique`、`pending_inputs_conversation_sequence_unique` 和 `conversations_owner_updated_idx`，当前表声明缺少对应定义。Runner 设备和 Token 的两组 owner 组合键在数据库中是唯一约束，声明却是普通索引。应按目录中已有对象的名字、类型和谓词补声明，并核对生成 SQL，防止重复建索引或放松唯一性。验收需覆盖单会话一个活跃 run、输入幂等、序号冲突及同用户重复注册。[初始约束](../../apps/nova-server/database/migrations/0001_v1_surface.sql) · [聊天协议迁移](../../apps/nova-server/database/migrations/0006_chat_protocol.sql)
- **环境绑定增加二选一约束。** 项目绑定入口要求 Runner 和 SSH 恰选一个，库内两个引用都可为空。可加 `CHECK (num_nonnulls(runner_id, remote_connection_id) = 1)`；覆盖两者均空、均有值，以及两个合法单选场景。未绑定的项目可以没有绑定行。[绑定请求](../../apps/nova-server/src/modules/projects/project-binding.schema.ts) · [绑定仓储](../../apps/nova-server/src/modules/projects/project-binding.repository.ts)
- **Spec 删除与普通会话共用产物清理。** 普通会话先收集对象键、在事务内排入 `artifact.purge`，再删除 runs。Spec 删除直接删除 runs，外键会删除产物行，存储对象要等孤儿扫描且过保护期才有机会回收。建议复用同一清理入口，并测试带 ready 产物的 Spec 删除及事务回滚。[普通会话删除](../../apps/nova-server/src/modules/conversations/conversation.repository.ts) · [Spec 删除](../../apps/nova-server/src/modules/specs/spec.service.ts) · [清理任务](../../apps/nova-server/src/modules/artifacts/artifact.cleanup.ts)
- **为终态 jobs 定义保留期。** 当前服务会把成功任务和 payload 留在表中，仓内未找到清理入口。先按任务类型明确重复请求有效期及死信人工重试需求，再分批清理超过期限的成功行。否则删除幂等记录后，相同请求可以再次入队。以最长重试时间和真实行数决定是否值得增加清理索引。[队列写入及冲突处理](../../apps/nova-server/src/jobs/postgres-job-store.ts)
- **会话和 Spec 的关联收敛为一个来源。** `specs.conversation_id` 已唯一，`conversations.metadata.specId` 也参与禁用 Goal、限制模式和删除保护。可先将这些判断和 DTO 改为从唯一关联派生，再移除 JSON 镜像。补外键前核实 Spec 创建及成对删除顺序；创建、重开、执行、删除和普通会话热读都应验收。[Spec 服务](../../apps/nova-server/src/modules/specs/spec.service.ts) · [会话命令](../../apps/nova-server/src/modules/conversations/conversation.repository.ts)

## 逐表结论

本轮保留现有 22 张表。迁移 `0020` 已删除 `runner_operations`、冗余消息索引及若干可派生列，也将输入和唤醒任务中的重复 JSON 键移除。下表按当前结构评审。[已实施的精简](../../apps/nova-server/database/migrations/0020_simplify_persistence.sql)

| 表 | 列数 | 归属与结论 |
| --- | ---: | --- |
| `conversations` | 16 | 会话归属、游标及创建幂等的入口。保留指纹以识别同键不同请求，Spec 关联可收敛。 |
| `jobs` | 14 | 持久领取、重试、产物清理。优先修领取轮次与终态保留期，再减协议版本列。 |
| `messages` | 10 | 已提交消息和内容块。事件有清理窗口，历史消息需独立保存。 |
| `model_configs` | 18 | 模型能力、版本、价格和启用状态。缩窄两个整数域。 |
| `model_providers` | 12 | 连接、凭据与访问归属。一个提供商可供多条模型配置复用。 |
| `model_usages` | 14 | 运行结算和报表快照。缺失用量被写作零，`estimated` 保留当时的不完整标记。当前外键会随会话或 run 删除；若用于长期账单，须先独立定义保留期。 |
| `pending_inputs` | 13 | 用户输入、幂等、预留与消费。保留 `message_id` 以支持消息落库前预留，两个终态时间列见上文。 |
| `project_bindings` | 10 | 每一修订保存当时的环境。历史会话仍引用旧修订，建议补 Runner/SSH 二选一约束。 |
| `projects` | 6 | 项目名称、归属和软删除。恢复、过滤及项目列表仍需要独立身份。 |
| `remote_connections` | 16 | 可复用 SSH 连接、主机指纹、凭据和探测结果。端口保留可表示 65535 的整数。 |
| `run_artifacts` | 15 | 产物发布预留、对象引用和恢复事实。先修 Spec 删除时的对象回收。 |
| `runs` | 17 | 执行状态、租约和恢复基线。`checkpoint_metadata`、`projection` 及 `stream_state` 各有不同读写路径；保留分离以避免热路径加载完整历史。 |
| `runner_tokens` | 13 | 设备认证凭据的签发、轮换及撤销。轮换后还可撤销，`rotated_at` 与最后状态变更时间可不同。 |
| `runners` | 10 | 设备注册身份和最近心跳。设备与凭据轮换生命周期不同，补声明真实唯一约束。 |
| `session_commits` | 3 | 主键加增量批次，恢复时接在 checkpoint 基线之后。合表会令频繁的增量提交重写基线。 |
| `skill_versions` | 12 | 执行引用的不可变正文、资源及摘要。历史版本需独立于草稿。 |
| `skills` | 17 | 技能身份、草稿和发布指针。修正全局技能唯一性，并统一 Runner 引用类型。 |
| `spec_revisions` | 10 | 每版需求、设计、任务、证据与验收状态。修订被执行尝试固定引用。 |
| `spec_task_attempts` | 8 | 尝试、幂等键、固定修订和释放时刻。保留活跃尝试唯一限制，单列索引待测。 |
| `specs` | 7 | 项目内 Spec 身份、当前修订和唯一会话关联。可作为会话反查的唯一来源。 |
| `ui_events` | 6 | 每会话有序事件日志，供 SSE 重放和投影补齐。清理时要保护尚未物化的事件。 |
| `users` | 5 | 本地自增身份与外部登录标识映射，支持停用。两种标识具有不同生命周期。 |

老设计里仍有 `messages.attachments`、`runner_connections` 与无独立队列表的描述。当前附件位于消息内容块中，实际 Worker 领取 `jobs`。容量优化应先用代表性负载测量表、TOAST 和索引占用，再比较事件回放、任务堆积及技能重复版本治理的效果。[历史后端设计](nova-server.md) · [现行会话行为](../features/chat.md) · [运行时持久化](../architecture/runtime-performance.md)
