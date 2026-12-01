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
  ProviderAdapter,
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

const adapters: ProviderAdapter[] = [
  {
    id: "deepseek",
    label: "DeepSeek",
    protocol: "openai",
    reasoningFormat: "deepseek",
    defaultBaseURL: "https://api.deepseek.com/v1",
    thinkingLevels: ["off", "high"],
  },
  {
    id: "anthropic",
    label: "Anthropic",
    protocol: "anthropic",
    reasoningFormat: "anthropic",
    defaultBaseURL: "https://api.anthropic.com/v1",
    thinkingLevels: ["off", "low", "high"],
  },
  {
    id: "qianwen",
    label: "Qianwen (OpenAI)",
    protocol: "openai",
    reasoningFormat: "qwen",
    defaultBaseURL: "https://maas.qianwenaiapi.com/compatible-mode/v1",
    thinkingLevels: ["off", "low", "medium", "high", "max"],
  },
  {
    id: "openai-compatible",
    label: "OpenAI Compatible",
    protocol: "openai",
    reasoningFormat: "openai",
    defaultBaseURL: "https://api.openai.com/v1",
    thinkingLevels: ["off", "low", "medium", "high", "max"],
  },
];
const provider: Provider = {
  id: "00000000-0000-4000-8000-000000000001",
  adapterId: "deepseek",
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
  contextWindow: 128000,
  maxOutput: 8192,
  thinkingLevels: ["high"],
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
    const element = container.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(element, value);
    element.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("model capability submissions", () => {
  it("lets the adapter derive reasoning format when editing a standard provider model", async () => {
    const save = vi.fn<(input: CreateModel) => Promise<void>>(async () => {});
    await mount(
      <ModelForm
        open
        model={model}
        providers={[provider]}
        adapters={adapters}
        pending={false}
        onClose={() => {}}
        onSubmit={save}
      />,
    );
    await submit();
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]![0]).toMatchObject({ providerId: provider.id, thinkingLevels: ["high"] });
    expect(save.mock.calls[0]![0]).not.toHaveProperty("reasoningFormat");
  });

  it("preserves an existing legacy model's continuation format", async () => {
    const save = vi.fn<(input: CreateModel) => Promise<void>>(async () => {});
    await mount(
      <ModelForm
        open
        model={{ ...model, providerId: legacyProvider.id }}
        providers={[legacyProvider]}
        adapters={adapters}
        pending={false}
        onClose={() => {}}
        onSubmit={save}
      />,
    );
    await submit();
    expect(save.mock.calls[0]![0]).toMatchObject({
      providerId: legacyProvider.id,
      thinkingLevels: ["high"],
      reasoningFormat: "deepseek",
    });
  });

  it("preserves levels and derives the new protocol's format when switching to a custom provider", async () => {
    const save = vi.fn<(input: CreateModel) => Promise<void>>(async () => {});
    await mount(
      <ModelForm
        open
        model={model}
        providers={[provider, legacyProvider]}
        adapters={adapters}
        pending={false}
        onClose={() => {}}
        onSubmit={save}
      />,
    );
    await select("Provider", legacyProvider.id);
    await submit();
    expect(save.mock.calls[0]![0]).toMatchObject({
      providerId: legacyProvider.id,
      thinkingLevels: ["high"],
      reasoningFormat: "openai",
    });
  });

  it.each([
    legacyProvider,
    { ...legacyProvider, adapterId: "openai-compatible" as const, name: "Compatible gateway" },
    { ...legacyProvider, protocol: "anthropic" as const, name: "Custom Anthropic" },
  ])("accepts manually entered reasoning levels for $name", async (customProvider) => {
    const save = vi.fn<(input: CreateModel) => Promise<void>>(async () => {});
    await mount(
      <ModelForm
        open
        model={{ ...model, providerId: customProvider.id, thinkingLevels: [], reasoningFormat: "none" }}
        providers={[customProvider]}
        adapters={adapters}
        pending={false}
        onClose={() => {}}
        onSubmit={save}
      />,
    );
    expect(container.textContent).not.toContain("此连接未启用");
    expect(container.querySelector<HTMLInputElement>('input[name="thinkingLevels"]')?.placeholder).toBe(
      "low,medium,high",
    );
    await enter("thinkingLevels", "low,");
    expect(container.querySelector<HTMLInputElement>('input[name="thinkingLevels"]')!.value).toBe("low,");
    await enter("thinkingLevels", "low, medium，high");
    await submit();
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]![0]).toMatchObject({ thinkingLevels: ["low", "medium", "high"] });
    if (!customProvider.adapterId) {
      expect(save.mock.calls[0]![0].reasoningFormat).toBe(customProvider.protocol);
    }
  });

  it("lets a custom model clear reasoning levels and reports invalid input next to the field", async () => {
    const save = vi.fn<(input: CreateModel) => Promise<void>>(async () => {});
    await mount(
      <ModelForm
        open
        model={{ ...model, providerId: legacyProvider.id }}
        providers={[legacyProvider]}
        adapters={adapters}
        pending={false}
        onClose={() => {}}
        onSubmit={save}
      />,
    );
    expect(container.querySelector<HTMLInputElement>('input[name="thinkingLevels"]')!.value).toBe("high");
    await enter("thinkingLevels", "unknown");
    await submit();
    expect(save).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')?.textContent).toContain("等级须为");
    await enter("thinkingLevels", "");
    await submit();
    expect(save.mock.calls[0]![0]).toMatchObject({ thinkingLevels: [], reasoningFormat: "none" });
  });

  it("filters manually entered levels when switching back to a standard provider", async () => {
    const save = vi.fn<(input: CreateModel) => Promise<void>>(async () => {});
    await mount(
      <ModelForm
        open
        model={{ ...model, providerId: legacyProvider.id }}
        providers={[legacyProvider, provider]}
        adapters={adapters}
        pending={false}
        onClose={() => {}}
        onSubmit={save}
      />,
    );
    await enter("thinkingLevels", "low,high");
    await select("Provider", provider.id);
    expect(container.querySelector('input[name="thinkingLevels"][type="text"]')).toBeNull();
    expect(container.querySelector<HTMLInputElement>('input[name="thinkingLevels"][value="high"]')?.checked).toBe(true);
    await submit();
    expect(save.mock.calls[0]![0]).toMatchObject({ providerId: provider.id, thinkingLevels: ["high"] });
    expect(save.mock.calls[0]![0]).not.toHaveProperty("reasoningFormat");
  });
});

describe("provider catalog defaults", () => {
  it("keeps typed credentials and a custom endpoint when the catalog arrives and the provider changes", async () => {
    const save = vi.fn<(input: CreateProvider | UpdateProvider) => Promise<void>>(async () => {});
    let complete!: (response: Response) => void;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            complete = resolve;
          }),
      ),
    );
    await mount(<ProviderForm open provider={null} pending={false} onClose={() => {}} onSubmit={save} />);
    await enter("name", "My gateway");
    await enter("credential", "private-key");
    await enter("baseUrl", "https://custom.example/models/v1");
    await act(async () => {
      complete(new Response(JSON.stringify({ code: 200, data: adapters })));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(container.querySelector('select[aria-label="供应商"] option[value="anthropic"]')).not.toBeNull();
    await select("供应商", "anthropic");
    expect(container.querySelector<HTMLInputElement>('input[name="name"]')!.value).toBe("My gateway");
    expect(container.querySelector<HTMLInputElement>('input[name="credential"]')!.value).toBe("private-key");
    expect(container.querySelector<HTMLInputElement>('input[name="baseUrl"]')!.value).toBe(
      "https://custom.example/models/v1",
    );
    await submit();
    expect(save.mock.calls[0]![0]).toMatchObject({
      adapterId: "anthropic",
      name: "My gateway",
      credential: "private-key",
      baseUrl: "https://custom.example/models/v1",
    });
    expect(save.mock.calls[0]![0]).not.toHaveProperty("protocol");
  });

  it("changes an untouched default endpoint with the selected provider", async () => {
    client.setQueryData(["model-config", "provider-adapters"], adapters);
    await mount(<ProviderForm open provider={null} pending={false} onClose={() => {}} onSubmit={async () => {}} />);
    expect(container.querySelector<HTMLInputElement>('input[name="baseUrl"]')!.value).toBe(adapters[0]!.defaultBaseURL);
    await select("供应商", "anthropic");
    expect(container.querySelector<HTMLInputElement>('input[name="baseUrl"]')!.value).toBe(adapters[1]!.defaultBaseURL);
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
    client.setQueryData(["model-config", "provider-adapters"], adapters);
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
    client.setQueryData(["model-config", "provider-adapters"], adapters);
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ code: 404, message: "Provider credential not found" }), { status: 404 })),
    );
    await mount(<ProviderForm open provider={provider} pending={false} onClose={() => {}} onSubmit={async () => {}} />);

    await pressCopyButton();

    expect(writeText).not.toHaveBeenCalled();
    expect(container.querySelector('button[aria-label="复制当前密钥"]')?.textContent).toContain("复制密钥");
  });
});

describe("qianwen upstream import", () => {
  it("prefills the registration form from an upstream draft with adapter thinking levels", async () => {
    const save = vi.fn<(input: CreateModel) => Promise<void>>(async () => {});
    await mount(
      <ModelForm
        open
        model={null}
        draft={{ providerId: qianwenProvider.id, upstreamName: "qwen3.8-max", publicName: "qwen3.8-max" }}
        providers={[qianwenProvider]}
        adapters={adapters}
        pending={false}
        onClose={() => {}}
        onSubmit={save}
      />,
    );
    expect(container.querySelector<HTMLInputElement>('input[name="publicName"]')!.value).toBe("qwen3.8-max");
    expect(container.querySelector<HTMLInputElement>('input[name="upstreamName"]')!.value).toBe("qwen3.8-max");
    // qianwen adapter 暴露全部等级，供逐模型收窄。
    expect(container.querySelector('input[value="max"]')).not.toBeNull();
    await submit();
    expect(save).toHaveBeenCalledOnce();
    expect(save.mock.calls[0]![0]).toMatchObject({ providerId: qianwenProvider.id, upstreamName: "qwen3.8-max" });
    expect(save.mock.calls[0]![0]).not.toHaveProperty("reasoningFormat");
  });

  it("lists upstream models, marks registered ones and hands the pick over as a draft", async () => {
    const onPick = vi.fn<(draft: { providerId: string; upstreamName: string; publicName: string }) => void>();
    const fetchMock = vi.fn<(input: RequestInfo | URL) => Promise<Response>>(async () =>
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
