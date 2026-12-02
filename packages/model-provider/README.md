# Model Provider SDK

Generic model adapter for Nova, using the unchanged public Harness plugin and model contracts.

Only five connections are supported: `openai-chat`, `openai-compatible`, `openai-responses`, `anthropic`, `gemini`.
Vendor presets and legacy vendor conversion belong to the frontend. Shared JSON configuration contracts are exported from `@nova/agent-ui-contracts/model-provider`.

Configure `parameters`, `variants`, and an optional `variantId` on each model route. The selected variant is resolved before Harness execution, so model-specific IDs such as `xhigh` do not require extending Harness reasoning enums. An absent variant uses base parameters. Unknown variants fail before dispatch.

The adapter handles single-step streaming, tools, usage, continuation metadata, bounded transport and correlated safe errors. Provider-executed tools are rejected; Harness owns execution.

Run `pnpm --filter @nova/model-provider typecheck` and `pnpm --filter @nova/model-provider test`.
