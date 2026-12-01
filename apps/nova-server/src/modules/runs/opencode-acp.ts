import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import type { Readable, Writable } from "node:stream";
import type { ClientChannel } from "ssh2";
import { z } from "zod";
import { jsonValueSchema, type JsonValue } from "@nova/agent-ui-contracts";
import { openCodeExecutable } from "./opencode-local.js";

const idSchema = z.union([z.string(), z.number().finite()]);
const frameSchema = z.object({
  jsonrpc: z.literal("2.0"),
  id: idSchema.optional(),
  method: z.string().optional(),
  params: jsonValueSchema.optional(),
  result: jsonValueSchema.optional(),
  error: z.object({ code: z.number(), message: z.string() }).passthrough().optional(),
});
export type AcpRequestId = z.infer<typeof idSchema>;
export class AcpError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

/** One process owns one channel. Requests are dispatched independently so permission waits cannot block cancel. */
export class OpenCodeAcp {
  private readonly child?: ChildProcessWithoutNullStreams;
  private readonly remote?: ClientChannel;
  private readonly input: Writable;
  private readonly output: Readable;
  private readonly pending = new Map<
    number,
    { resolve(value: JsonValue): void; reject(error: Error): void; timer?: NodeJS.Timeout }
  >();
  private nextId = 0;
  private failure?: Error;
  private buffer = "";
  private readonly decoder = new StringDecoder("utf8");
  private stderr = "";
  private readonly exited: Promise<void>;
  private queuedNotifications = 0;
  private readonly inboundRequests = new Set<AcpRequestId>();
  constructor(
    cwd: string | ClientChannel,
    private readonly onNotification: (method: string, params: JsonValue) => Promise<void>,
    private readonly onRequest: (id: AcpRequestId, method: string, params: JsonValue) => Promise<JsonValue>,
    command = openCodeExecutable(),
    args = ["acp"],
  ) {
    let processStream: ChildProcessWithoutNullStreams | ClientChannel;
    let stderr: Readable;
    if (typeof cwd === "string") {
      this.child = spawn(command, args, {
        cwd,
        windowsHide: true,
        stdio: "pipe",
        detached: process.platform !== "win32",
      });
      processStream = this.child;
      this.input = this.child.stdin;
      this.output = this.child.stdout;
      stderr = this.child.stderr;
    } else {
      this.remote = cwd;
      processStream = cwd;
      this.input = cwd;
      this.output = cwd;
      stderr = cwd.stderr;
      cwd.once("exit", (code: number | null) => {
        if (code === 127) this.fail(new AcpError("OPENCODE_NOT_INSTALLED"));
      });
    }
    this.exited = new Promise((resolve) => {
      processStream.once("close", () => {
        this.fail(new AcpError("OPENCODE_DISCONNECTED"));
        resolve();
      });
    });
    processStream.on("error", () => this.fail(new AcpError("OPENCODE_START_FAILED")));
    this.input.on("error", () => this.fail(new AcpError("OPENCODE_DISCONNECTED")));
    stderr.on("data", (chunk: Buffer) => {
      this.stderr = (this.stderr + chunk.toString("utf8")).slice(-16000);
    });
    this.output.on("data", (chunk: Buffer) => {
      try {
        this.buffer += this.decoder.write(chunk);
        if (Buffer.byteLength(this.buffer) > 8 * 1024 * 1024) throw new AcpError("ACP_FRAME_TOO_LARGE");
        let newline: number;
        while ((newline = this.buffer.indexOf("\n")) >= 0) {
          const line = this.buffer.slice(0, newline).trim();
          this.buffer = this.buffer.slice(newline + 1);
          if (line) this.receive(JSON.parse(line));
        }
      } catch {
        this.fail(new AcpError("ACP_INVALID_FRAME"));
      }
    });
  }
  get diagnostic() {
    return this.stderr;
  }
  private fail(error: Error) {
    if (this.failure) return;
    this.failure = error;
    for (const request of this.pending.values()) {
      clearTimeout(request.timer);
      request.reject(error);
    }
    this.pending.clear();
    this.input.end();
  }
  private receive(value: unknown) {
    const frame = frameSchema.parse(value);
    if (frame.method) {
      if (frame.id !== undefined) {
        const id = frame.id;
        if (this.inboundRequests.has(id) || this.inboundRequests.size >= 100)
          throw new AcpError("ACP_DUPLICATE_OR_EXCESS_REQUEST");
        this.inboundRequests.add(id);
        void this.onRequest(id, frame.method, frame.params ?? null)
          .then(
            (result) => this.write({ jsonrpc: "2.0", id, result }),
            () => this.write({ jsonrpc: "2.0", id, error: { code: -32603, message: "Client request failed" } }),
          )
          .catch(() => undefined);
      } else {
        if (++this.queuedNotifications > 4096) throw new AcpError("ACP_UPDATE_QUEUE_LIMIT");
        if (this.queuedNotifications >= 64) this.output.pause();
        void this.onNotification(frame.method, frame.params ?? null)
          .catch((error: unknown) => {
            this.fail(error instanceof Error ? error : new AcpError("ACP_UPDATE_FAILED"));
          })
          .finally(() => {
            if (--this.queuedNotifications < 64) this.output.resume();
          });
      }
      return;
    }
    if (typeof frame.id !== "number") throw new AcpError("ACP_UNEXPECTED_RESPONSE");
    const pending = this.pending.get(frame.id);
    if (!pending) throw new AcpError("ACP_UNEXPECTED_RESPONSE");
    this.pending.delete(frame.id);
    clearTimeout(pending.timer);
    if (frame.error) pending.reject(new AcpError("ACP_RPC_" + frame.error.code));
    else if (frame.result !== undefined) pending.resolve(frame.result);
    else pending.reject(new AcpError("ACP_INVALID_RESPONSE"));
  }
  private write(value: JsonValue) {
    if (this.failure) throw this.failure;
    this.input.write(JSON.stringify(value) + "\n");
  }
  request(method: string, params: JsonValue, timeoutMs = 15000): Promise<JsonValue> {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const request: { resolve(value: JsonValue): void; reject(error: Error): void; timer?: NodeJS.Timeout } = {
        resolve,
        reject,
      };
      if (timeoutMs) request.timer = setTimeout(() => this.fail(new AcpError("ACP_REQUEST_TIMEOUT")), timeoutMs);
      this.pending.set(id, request);
      try {
        this.write({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        this.fail(error instanceof Error ? error : new AcpError("ACP_WRITE_FAILED"));
      }
    });
  }
  notify(method: string, params: JsonValue) {
    this.write({ jsonrpc: "2.0", method, params });
  }
  async close() {
    this.input.end();
    const timer = setTimeout(() => {
      if (this.remote) {
        this.remote.close();
        return;
      }
      const child = this.child;
      const pid = child?.pid;
      if (!pid) return;
      if (process.platform === "win32") {
        execFile("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, timeout: 5000 }, () =>
          child.kill(),
        );
      } else {
        try {
          process.kill(-pid, "SIGKILL");
        } catch {
          child.kill("SIGKILL");
        }
      }
    }, 3000);
    try {
      await this.exited;
    } finally {
      clearTimeout(timer);
    }
  }
}
