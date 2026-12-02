# Provider 与模型配置

Provider 只保存连接方式、Base URL、凭据和默认请求参数。模型独立保存容量、价格、工具能力及推理档位。

## 代码边界

- `packages/harness` 保持本轮改造前的实现，Nova 不再使用其中的旧供应商模型插件。
- `packages/model-provider` 是独立协议 SDK，仅处理 OpenAI Chat、OpenAI Compatible Chat、OpenAI Responses、Anthropic Messages、Gemini。没有厂商模板、域名判断或厂商档位映射。
- `packages/agent-ui-contracts/src/model-provider.ts` 定义可同时用于前后端的纯配置契约。
- 前端从 `@nova/agent-ui-contracts/provider-templates` 使用 `providerTemplates`。服务端不导入该入口，也不再提供模板或厂商 adapter 目录接口。

模板只填入草稿，模板 ID 不写入 Provider。厂商差异最终表现为前端提交的 `options`、`body`、`headers` 与模型 `variants`，后端不根据厂商名推导或改写参数。

## 订阅模板

千问只提供 Token Plan 模板，使用 `https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1` 和 Token Plan 专属 Key。MiniMax 使用自家 Coding Plan / Token Plan 订阅模板，按官方当前接入说明选择 `https://api.minimax.cn/anthropic` 和订阅专属 Key；不提供这两家厂商的普通按量付费模板。

MiniMax 当前文档将订阅称为 M Plan。订阅通过专用 Key 识别，不能仅凭 Base URL 判断计费方式；模板中的提示明确要求使用订阅 Key，后端不包含厂商计费判断。

来源：[阿里云 Token Plan 接入](https://help.aliyun.com/zh/model-studio/use-chat-client-or-development-tool/)、[MiniMax 自家订阅接入](https://platform.minimax.cn/docs/m-plan/claude-code.md)。

## 模型参数

`options` 是所选协议 SDK 的 provider options；`body` 补充序列化后的 JSON 请求；`headers` 增加请求头。消息、模型名、工具、输出上限和鉴权头由运行时管理，不能覆盖。

合并顺序为 Provider 默认参数 → 模型默认参数 → 所选档位。对象递归合并、数组替换、请求头名称不区分大小写。`xhigh` 与 `max` 是独立 ID，只有模型声明的档位可选；默认选项不额外添加推理参数。

选择的档位在配置模型插件时解析，不通过 Harness 的全局 reasoningEffort 枚举传递。等待审批后恢复同一运行时继续使用固定的协议、地址、模型能力与参数快照。

上下文窗口和最大输出也由 `providerTemplates[].models` 按具体模型维护，单位均为 tokens。两个模型编辑器提供“套用模型模板”，明确选择后填入模型名与容量，仍可手动覆盖；连接参数与推理档位保留。模型管理台同时填入模板中已收录的输入、输出和缓存读取参考价；没有价格的模板保留当前价格。打开编辑器或切换 Provider 不会自动套用价格。

价格保存在模型模板的可选 `pricing` 中，包含币种、每百万 tokens 单位、来源及核对日期。当前仅收录 Qwen3.8 Flash 和 Max，按[千问 API 价格页](https://platform.qianwenai.com/pricing/api)的人民币原价分别填入 `0.8 / 2.7 / 0.1` 和 `12 / 36 / 1.5`（输入 / 输出 / 缓存读取），核对日期为 2026-12-02。这些数值用于 API 参考成本，Token Plan 套餐费用以套餐账单为准；模板仍使用 Token Plan 连接。个人模型没有结算价格编辑项，价格写入仍由模型管理台负责。

没有匹配模板的模型继续手动填写，也可查询 models.dev 参考信息；查询不会自动覆盖现有值，容量和 USD 参考价分别由用户点击填入。模板及参考目录均不做汇率换算，保存时应使用统一结算币种。

容量资料核对日期：2026-12-02。来源：[Qwen3.8 Flash](https://help.aliyun.com/zh/model-studio/qwen3-8-flash)、[Qwen3.8 Max](https://help.aliyun.com/zh/model-studio/qwen3-8-max)、[MiniMax Messages API](https://platform.minimax.cn/docs/api-reference/text-chat-anthropic.md)、[GPT-5.4](https://developers.openai.com/api/docs/models/gpt-5.4)、[Claude 模型概览](https://platform.claude.com/docs/en/models/overview)、[DeepSeek 模型规格](https://api-docs.deepseek.com/quick_start/pricing/)、[Gemini 3.8 Flash](https://aistudio.google.com/docs/models/gemini-3.8-flash)。上下文窗口与单次输出上限独立配置，1M 上下文不代表能一次输出 1M tokens；不同厂商的 1M 也可能对应不同的精确数值。

## 已有数据

上线前执行 `pnpm --filter @nova/nova-server db:migrate`，添加连接、参数与档位字段。既有 ID、密钥、所有权和价格保持不变。

旧 adapterId、reasoningFormat 和 thinkingLevels 列仅作为前端转换旧配置的元数据。后端不会把它们解释为厂商规则，也没有厂商参数自动迁移脚本。先在 Provider 编辑器确认连接方式，再打开对应模型编辑器核对、保存参数；前端将旧配置转成具体的协议参数。个人模型的旧本地配置在提交时执行同一转换。

未转换的模型以已有 wire protocol 的通用兼容入口运行，不开放未配置的推理档位。跨协议修改遇到参数冲突时，需要先清空不兼容参数，再切换连接方式并在模型编辑器中应用对应模板。
