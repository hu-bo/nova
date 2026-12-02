// @vitest-environment jsdom
import { act, createElement, type ComponentProps, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  CreateModel,
  CreateProvider,
  Model,
  Provider,
  ProviderConnection,
  UpdateProvider,
} from "../src/api/client.js";

// Keep these tests on form state and request payloads; the UI library owns its own interaction tests.
vi.mock("@heroui/react", async () => {
  const { Children, isValidElement } = await import("react");
  const Content = ({ children }: { children?: ReactNode }) => children;
  const Empty = () => null;
  const Select = Object.assign(
    (props: {
      children?: ReactNode;
      selectedKey?: string | null;
      onSelectionChange?: (key: string) => void;
      isDisabled?: boolean;
      "aria-label"?: string;
    }) => {
      const options: { value: string; label: string }[] = [];
      function collect(children: ReactNode) {
        Children.forEach(children, (child) => {
          if (!isValidElement<{ children?: ReactNode; id?: string; textValue?: string }>(child)) return;
          if (child.props.id && child.props.textValue) {
            options.push({ value: child.props.id, label: child.props.textValue });
          } else collect(child.props.children);
        });
      }
      collect(props.children);
      return (
        <select
          aria-label={props["aria-label"]}
          value={props.selectedKey ?? ""}
          disabled={props.isDisabled}
          onChange={(event) => props.onSelectionChange?.(event.target.value)}
        >
          <option value="">请选择</option>
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      );
    },
    { Trigger: Content, Value: Content, Indicator: Empty, Popover: Content },
  );
  return {
    Select,
    ListBox: Object.assign(Content, { Item: Object.assign(Content, { Indicator: Empty }), ItemIndicator: Empty }),
  };
});
vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: ReactNode }) => (open ? children : null),
  dialogFooterClass: "",
}));
vi.mock("@/components/ui/button", () => ({
  Button: ({
    children,
    type,
    isDisabled,
    onPress,
  }: {
    children: ReactNode;
    type?: ComponentProps<"button">["type"];
    isDisabled?: boolean;
    onPress?: () => void;
  }) => (
    <button type={type} disabled={isDisabled} onClick={onPress}>
      {children}
    </button>
  ),
}));
vi.mock("@/components/ui/form", () => ({
  FieldLabel: ({ label, error, children }: { label: string; error?: string; children: ReactNode }) => (
    <label>
      {label}
      {children}
      {error && <span role="alert">{error}</span>}
    </label>
  ),
  Input: (props: ComponentProps<"input">) => <input {...props} />,
  fieldInputClass: "",
}));
vi.mock("@/components/ui/feedback", () => ({
  ErrorState: () => <div role="alert">目录加载失败</div>,
  LoadingState: () => <div>正在加载</div>,
  EmptyState: ({ title }: { title: string }) => <div>{title}</div>,
}));
vi.mock("../src/api/api-notify.js", () => ({ notifyApiFailure: vi.fn() }));

import { ModelForm } from "../src/features/models/components/model-form.js";
import { UpstreamModelsDialog } from "../src/features/models/components/upstream-models-dialog.js";
import { ProviderForm } from "../src/features/providers/components/provider-form.js";

const connections: ProviderConnection[] = [
  { id: "openai-compatible", label: "OpenAI Compatible", defaultBaseURL: "https://api.openai.com/v1" },
  { id: "anthropic", label: "Anthropic Messages", defaultBaseURL: "https://api.anthropic.com/v1" },
];
const provider: Provider = {
  id: "00000000-0000-4000-8000-000000000001",
  adapterId: null,
  connectionType: "openai-compatible",
  parameters: {},
  protocol: "openai",
  name: "DeepSeek gateway",
  baseUrl: "https://gateway.example/v1",
  credentialMasked: "****",
  enabled: true,
  isPublic: true,
  ownerId: null,
  createdAt: "2026-11-12T00:00:00.000Z",
  updatedAt: "2026-11-12T00:00:00.000Z",
};
const legacyProvider: Provider = {
  ...provider,
  id: "00000000-0000-4000-8000-000000000002",
  adapterId: null,
  name: "Legacy gateway",
};
const qianwenProvider: Provider = {
  ...provider,
  id: "00000000-0000-4000-8000-000000000004",
  adapterId: "qianwen",
  name: "千问平台",
  baseUrl: "https://maas.qianwenaiapi.com/compatible-mode/v1",
};
const model: Model = {
  id: "00000000-0000-4000-8000-000000000003",
  publicName: "reasoning-model",
  providerId: provider.id,
  providerName: provider.name,
  upstreamName: "deepseek-reasoner",
  contextWindow: 1_000_000,
  variants: [{ id: "xhigh", parameters: { body: { enable_thinking: true, reasoning_effort: "xhigh" } } }],
  parameters: {},
  supportsTools: true,
  maxOutput: 8192,
  thinkingLevels: ["xhigh"],
  reasoningFormat: "deepseek",
  parallelToolCalls: true,
  inputModalities: ["text"],
  enabled: true,
  priceIn: "0",
  priceOut: "0",
  priceCacheRead: "0",
  createdAt: "2026-11-12T00:00:00.000Z",
  updatedAt: "2026-11-12T00:00:00.000Z",
};

let root: Root;
let container: HTMLDivElement;
let client: QueryClient;
beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(["model-config", "connections"], connections);
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear();
  container.remove();
  vi.unstubAllGlobals();
});
async function mount(element: ReactNode) {
  await act(async () => root.render(createElement(QueryClientProvider, { client }, element)));
}
async function submit() {
  await act(async () => {
    container.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}
async function select(label: string, value: string) {
  await act(async () => {
    const element = container.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!;
    element.value = value;
    element.dispatchEvent(new Event("change", { bubbles: true }));
  });
}
async function enter(name: string, value: string) {
  await act(async () => {
    const element = container.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`)!;
    const prototype =
      element instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function press(text: string) {
  await act(async () => {
    [...container.querySelectorAll("button")].find((button) => button.textContent === text)!.click();
  });
}

describe("model capability submissions", () => {
  it.each([
    { modelId: "qwen3.8-flash", priceIn: "0.8", priceOut: "2.7", priceCacheRead: "0.1" },
    { modelId: "qwen3.8-max", priceIn: "12", priceOut: "36", priceCacheRead: "1.5" },
  ])(
    "prefills capacity and prices for $modelId and saves manual overrides with existing parameters",
    async (preset) => {
      const save = vi.fn<(input: CreateModel) => Promise<void>>(async () => {});
      await mount(
        <ModelForm open model={model} providers={[provider]} pending={false} onClose={() => {}} onSubmit={save} />,
      );
      expect(container.querySelector('option[value="openai/gpt-5.4"]')).toBeNull();
      await select("套用模型模板", `qianwen-token-plan/${preset.modelId}`);
      expect(container.querySelector<HTMLInputElement>('[name="upstreamName"]')!.value).toBe(preset.modelId);
      expect(container.querySelector<HTMLInputElement>('[name="contextWindow"]')!.value).toBe("1000000");
      expect(container.querySelector<HTMLInputElement>('[name="maxOutput"]')!.value).toBe("131072");
      expect(container.querySelector<HTMLInputElement>('[name="priceIn"]')!.value).toBe(preset.priceIn);
      expect(container.querySelector<HTMLInputElement>('[name="priceOut"]')!.value).toBe(preset.priceOut);
      expect(container.querySelector<HTMLInputElement>('[name="priceCacheRead"]')!.value).toBe(preset.priceCacheRead);
      expect(container.textContent).toContain("CNY / 百万 tokens");
      expect(container.querySelector('a[href="https://platform.qianwenai.com/pricing/api"]')).not.toBeNull();
      await enter("contextWindow", "900000");
      await enter("maxOutput", "65536");
      await enter("priceIn", "1.23");
      await enter("priceOut", "4.56");
      await enter("priceCacheRead", "0.12");
      await submit();
      expect(save).toHaveBeenCalledOnce();
      expect(save.mock.calls[0]![0]).toMatchObject({
        publicName: model.publicName,
        providerId: model.providerId,
        upstreamName: preset.modelId,
        contextWindow: 900000,
        maxOutput: 65536,
        variants: model.variants,
        parameters: { options: {}, body: {}, headers: {} },
        priceIn: "1.23",
        priceOut: "4.56",
        priceCacheRead: "0.12",
      });
    },
  );

  it("preserves parameters and prices when switching providers and applying a template without pricing", async () => {
    const save = vi.fn<(input: CreateModel) => Promise<void>>(async () => {});
    await mount(
      <ModelForm
        open
        model={{ ...model, priceIn: "7", priceOut: "9", priceCacheRead: "2" }}
        providers={[provider, legacyProvider]}
        pending={false}
        onClose={() => {}}
        onSubmit={save}
      />,
    );
    await select("Provider", legacyProvider.id);
    await select("套用模型模板", "deepseek/deepseek-flash");
    await submit();
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]![0]).toMatchObject({
      providerId: legacyProvider.id,
      contextWindow: 1_000_000,
      variants: model.variants,
      priceIn: "7",
      priceOut: "9",
      priceCacheRead: "2",
      supportsTools: true,
    });
    expect(save.mock.calls[0]![0]).not.toHaveProperty("reasoningFormat");
  });

  it("keeps an invalid variant draft visible and permits explicitly removing the variant", async () => {
    const save = vi.fn<(input: CreateModel) => Promise<void>>(async () => {});
    await mount(
      <ModelForm open model={model} providers={[provider]} pending={false} onClose={() => {}} onSubmit={save} />,
    );
    await enter("variants.0.parameters", "bad json");
    await submit();
    expect(save).not.toHaveBeenCalled();
    expect(container.textContent).toContain("请输入有效的 JSON 对象");
    expect(container.querySelector<HTMLTextAreaElement>('[name="variants.0.parameters"]')!.value).toBe("bad json");
    await press("移除");
    await submit();
    expect(save.mock.calls[0]![0]).toMatchObject({ variants: [] });
  });

  it("queries reference metadata without overwriting prices until explicitly requested", async () => {
    vi.stubGlobal("fetch", async () =>
      Response.json({
        code: 200,
        data: [
          {
            source: "models.dev",
            providerId: "alibaba",
            modelId: model.upstreamName,
            name: "Qwen",
            currency: "USD",
            priceUnit: "per-million-tokens",
            fetchedAt: "2026-11-30T00:00:00Z",
            contextWindow: 2_000_000,
            maxOutput: 16384,
            priceIn: "0.3",
            priceOut: "0.8",
            priceCacheRead: "0.03",
          },
        ],
      }),
    );
    await mount(
      <ModelForm
        open
        model={model}
        providers={[provider]}
        pending={false}
        onClose={() => {}}
        onSubmit={async () => {}}
      />,
    );
    await press("查询模型元数据");
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container.textContent).toContain("alibaba");
    expect(container.querySelector<HTMLInputElement>('[name="priceIn"]')!.value).toBe("0");
    await press("填入容量与能力");
    expect(container.querySelector<HTMLInputElement>('[name="contextWindow"]')!.value).toBe("2000000");
    expect(container.querySelector<HTMLInputElement>('[name="priceIn"]')!.value).toBe("0");
    await press("填入 USD 参考价");
    expect(container.querySelector<HTMLInputElement>('[name="priceIn"]')!.value).toBe("0.3");
  });
});

describe("provider templates and connections", () => {
  it.each([
    {
      id: "qianwen-token-plan",
      label: "千问 Token Plan",
      baseUrl: "https://token-plan.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
      connection: "anthropic",
    },
    {
      id: "minimax-coding-plan",
      label: "MiniMax Coding Plan / Token Plan",
      baseUrl: "https://api.minimax.cn/anthropic",
      connection: "openai-compatible",
    },
  ])("prefills subscription template $id and submits editable connection configuration", async (template) => {
    const save = vi.fn<(input: CreateProvider | UpdateProvider) => Promise<void>>(async () => {});
    await mount(<ProviderForm open provider={null} pending={false} onClose={() => {}} onSubmit={save} />);
    await select("套用模板", template.id);
    expect(container.querySelector<HTMLInputElement>('[name="baseUrl"]')!.value).toBe(template.baseUrl);
    await enter("credential", "private-key");
    await enter("baseUrl", "https://custom.example/models/v1");
    await select("连接方式", template.connection);
    expect(container.querySelector<HTMLInputElement>('[name="baseUrl"]')!.value).toBe(
      "https://custom.example/models/v1",
    );
    await submit();
    expect(save.mock.calls[0]![0]).toMatchObject({
      connectionType: template.connection,
      name: template.label,
      credential: "private-key",
      baseUrl: "https://custom.example/models/v1",
    });
    expect(save.mock.calls[0]![0]).not.toHaveProperty("adapterId");
    expect(save.mock.calls[0]![0]).not.toHaveProperty("templateId");
  });

  it("changes an untouched default endpoint and preserves the stored credential when editing", async () => {
    const save = vi.fn<(input: CreateProvider | UpdateProvider) => Promise<void>>(async () => {});
    await mount(
      <ProviderForm
        open
        provider={{ ...provider, baseUrl: connections[0]!.defaultBaseURL }}
        pending={false}
        onClose={() => {}}
        onSubmit={save}
      />,
    );
    await select("连接方式", "anthropic");
    expect(container.querySelector<HTMLInputElement>('[name="baseUrl"]')!.value).toBe(connections[1]!.defaultBaseURL);
    await submit();
    expect(save.mock.calls[0]![0]).toMatchObject({ connectionType: "anthropic" });
    expect(save.mock.calls[0]![0]).not.toHaveProperty("credential");
  });
});

describe("provider credential copy", () => {
  async function pressCopyButton() {
    await act(async () => {
      container.querySelector<HTMLButtonElement>('button[aria-label="复制当前密钥"]')!.click();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }

  it("reveals the stored secret on demand and writes the plaintext to the clipboard", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const fetchMock = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async () => {
      return new Response(JSON.stringify({ code: 200, message: "ok", data: { credential: "sk-live-secret" } }));
    });
    vi.stubGlobal("fetch", fetchMock);
    await mount(<ProviderForm open provider={provider} pending={false} onClose={() => {}} onSubmit={async () => {}} />);

    await pressCopyButton();

    expect(String(fetchMock.mock.calls[0]![0])).toContain(`/providers/${provider.id}/credential`);
    expect(writeText).toHaveBeenCalledWith("sk-live-secret");
    // 复制成功后按钮回显"已复制"，而不是把掩码当作值。
    expect(container.querySelector('button[aria-label="复制当前密钥"]')?.textContent).toContain("已复制");
  });

  it("does not touch the clipboard when the reveal request fails", async () => {
    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(JSON.stringify({ code: 404, message: "Provider credential not found" }), { status: 404 }),
      ),
    );
    await mount(<ProviderForm open provider={provider} pending={false} onClose={() => {}} onSubmit={async () => {}} />);

    await pressCopyButton();

    expect(writeText).not.toHaveBeenCalled();
    expect(container.querySelector('button[aria-label="复制当前密钥"]')?.textContent).toContain("复制密钥");
  });
});

describe("upstream import", () => {
  it("prefills a registration draft without assuming vendor capacity or variants", async () => {
    const save = vi.fn<(input: CreateModel) => Promise<void>>(async () => {});
    await mount(
      <ModelForm
        open
        model={null}
        draft={{ providerId: qianwenProvider.id, upstreamName: "qwen3.8-max", publicName: "qwen3.8-max" }}
        providers={[qianwenProvider]}
        pending={false}
        onClose={() => {}}
        onSubmit={save}
      />,
    );
    expect(container.querySelector<HTMLInputElement>('input[name="publicName"]')!.value).toBe("qwen3.8-max");
    expect(container.querySelector<HTMLInputElement>('input[name="upstreamName"]')!.value).toBe("qwen3.8-max");
    expect(container.querySelector('[name="variants.0.id"]')).toBeNull();
    await submit();
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]![0]).toMatchObject({
      providerId: qianwenProvider.id,
      upstreamName: "qwen3.8-max",
      variants: [],
    });
    expect(save.mock.calls[0]![0]).not.toHaveProperty("reasoningFormat");
  });

  it("lists upstream models, marks registered ones and hands the pick over as a draft", async () => {
    const onPick = vi.fn<(draft: { providerId: string; upstreamName: string; publicName: string }) => void>();
    const fetchMock = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(
      async () =>
        new Response(
          JSON.stringify({
            code: 200,
            data: [
              { name: "qwen3.8-max", ownedBy: "qianwen" },
              { name: "qwen-plus", ownedBy: null },
            ],
          }),
        ),
    );
    vi.stubGlobal("fetch", fetchMock);
    await mount(
      <UpstreamModelsDialog
        open
        providers={[qianwenProvider, legacyProvider]}
        models={[{ ...model, providerId: qianwenProvider.id, upstreamName: "qwen-plus" }]}
        onClose={() => {}}
        onPick={onPick}
      />,
    );
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(String(fetchMock.mock.calls[0]![0])).toContain(`/providers/${qianwenProvider.id}/upstream-models`);
    expect(container.textContent).toContain("已注册");
    const pickButtons = [...container.querySelectorAll("button")].filter((button) => button.textContent === "选择");
    expect(pickButtons).toHaveLength(1);
    await act(async () => {
      pickButtons[0]!.click();
    });
    expect(onPick).toHaveBeenCalledWith({
      providerId: qianwenProvider.id,
      upstreamName: "qwen3.8-max",
      publicName: "qwen3.8-max",
    });
  });
});
