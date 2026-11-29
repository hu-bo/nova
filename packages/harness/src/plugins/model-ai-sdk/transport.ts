import { createHash } from "node:crypto";
import { FrameworkError } from "../../contracts/errors.js";

export interface AiSdkModelLogger {
  child(bindings: Record<string, unknown>): AiSdkModelLogger;
  info(bindings: Record<string, unknown>, message: string): void;
  warn(bindings: Record<string, unknown>, message: string): void;
  error(bindings: Record<string, unknown>, message: string): void;
}

export interface AiSdkModelOptions {
  fetch?: typeof globalThis.fetch;
  resolveImageUrl?: (uri: string) => Promise<string>;
  logger?: AiSdkModelLogger;
  requestTimeoutMs?: number;
}

/**
 * 连接层原因：undici 把真实失败放在 cause（`ConnectTimeoutError`、`ERR_TLS_CERT_ALTNAME_INVALID`、`ECONNRESET` …）。
 * 只取错误名和错误码，不取文案：注入的 fetch 实现可能把 URL（含 query 里的凭据）拼进 message，而错误码已足够区分 DNS、拒连、TLS 与重置。
 */
function transportReason(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause : error;
  if (!(cause instanceof Error)) return "TransportError";
  const code = "code" in cause && typeof cause.code === "string" ? cause.code : undefined;
  return code ? `${cause.name} (${code})` : cause.name;
}

/** Observe HTTP without exposing request text, credentials or query parameters; error bodies are forwarded for provider classification. */
export function modelTransport(
  options: AiSdkModelOptions,
  log: AiSdkModelLogger | undefined,
  startedAt: number,
  diagnostics: { readChunks: number; responseBytes: number; reachedEof: boolean },
): typeof globalThis.fetch {
  return async (input, init) => {
    const endpoint = new URL(input instanceof Request ? input.url : String(input));
    const serialized = typeof init?.body === "string" ? init.body : "";
    const requestLog = log?.child({
      providerOrigin: endpoint.origin,
      providerPath: endpoint.pathname,
      requestBytes: Buffer.byteLength(serialized),
      requestHash: createHash("sha256").update(serialized).digest("hex"),
    });
    requestLog?.info({}, "Model request started");
    let response: Response;
    try {
      response = await (options.fetch ?? globalThis.fetch)(input, { ...init, redirect: "error" });
    } catch (error) {
      requestLog?.error(
        { elapsedMs: Date.now() - startedAt, transportError: transportReason(error) },
        "Model request failed before response",
      );
      throw new FrameworkError("MODEL_TRANSPORT", "Model transport failed.");
    }
    requestLog?.info(
      {
        httpStatus: response.status,
        contentType: response.headers.get("content-type"),
        contentEncoding: response.headers.get("content-encoding"),
        upstreamRequestId: (response.headers.get("x-request-id") ?? response.headers.get("request-id"))?.slice(0, 200),
        elapsedMs: Date.now() - startedAt,
      },
      "Model response received",
    );
    // Let the SDK classify HTTP errors; keep a bounded body so the provider error text survives parsing.
    if (!response.ok) {
      let text: string;
      try {
        text = await response.text();
      } catch {
        text = "";
      }
      return new Response(text.slice(0, 8192), { status: response.status, statusText: response.statusText });
    }
    if (!response.body) throw new FrameworkError("MODEL_PROTOCOL", "Model response has no stream.");
    const body = response.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          diagnostics.readChunks++;
          diagnostics.responseBytes += chunk.byteLength;
          if (diagnostics.responseBytes > 8 * 1024 * 1024)
            throw new FrameworkError("MODEL_OUTPUT_LIMIT", "Model output exceeded its limit.");
          controller.enqueue(chunk);
        },
        flush() {
          diagnostics.reachedEof = true;
        },
      }),
    );
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
  };
}
