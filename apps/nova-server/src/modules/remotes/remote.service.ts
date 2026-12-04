import { posix } from "node:path";
import type { ClientChannel, Stats } from "ssh2";
import { DomainError } from "../../shared/domain-error.js";
import { createCredentialCipher } from "../../shared/credential-cipher.js";
import type { RemoteRepository, RemoteConnectionRow } from "./remote.repository.js";
import type { RemoteConnectionInput, RemoteConnectionPatch } from "./remote.schema.js";
import {
  canonicalRemotePath,
  ensureRemoteDirectory,
  inspectRemoteRoot,
  readRemoteDirectory,
  summarizeRemoteFile,
  withSftp,
  withSsh,
  readRemoteText,
  writeRemoteText,
  type SshCredentials,
} from "./ssh-client.js";

export class RemoteConnectionService {
  private readonly cipher: ReturnType<typeof createCredentialCipher>;
  constructor(
    private readonly repository: RemoteRepository,
    encryptionKey?: string,
  ) {
    this.cipher = createCredentialCipher(encryptionKey);
  }
  async list(owner: string) {
    return (await this.repository.list(owner)).map(toDto);
  }
  async require(id: string, owner: string) {
    const row = await this.repository.get(id, owner);
    if (!row) throw new DomainError("NOT_FOUND", "SSH connection not found");
    return row;
  }
  /** 加载连接并强制主机指纹已验证; details 保留各调用方原有的错误 reason。 */
  private async requireVerified(id: string, owner: string, details?: Record<string, unknown>) {
    const row = await this.require(id, owner);
    if (!row.hostFingerprint) throw new DomainError("CONFLICT", "Verify the SSH host first", details);
    return row;
  }
  async create(input: RemoteConnectionInput, owner: string) {
    const { credential, passphrase, ...fields } = input;
    return toDto(
      await this.repository.create({
        ...fields,
        ownerUserId: owner,
        credentialCiphertext: this.cipher.encrypt(credential),
        passphraseCiphertext: passphrase ? this.cipher.encrypt(passphrase) : null,
      }),
    );
  }
  async update(id: string, owner: string, input: RemoteConnectionPatch) {
    const current = await this.require(id, owner);
    const { credential, passphrase, ...fields } = input;
    if (!credential && input.authMethod !== current.authMethod)
      throw new DomainError("VALIDATION_ERROR", "New credentials required when changing authentication");
    const hostChanged = current.hostname !== input.hostname || current.port !== input.port;
    let passphraseCiphertext: string | null | undefined;
    if (passphrase !== undefined) passphraseCiphertext = passphrase ? this.cipher.encrypt(passphrase) : null;
    const row = await this.repository.update(id, owner, {
      ...fields,
      ...(credential ? { credentialCiphertext: this.cipher.encrypt(credential) } : {}),
      ...(passphraseCiphertext !== undefined ? { passphraseCiphertext } : {}),
      ...(hostChanged ? { hostFingerprint: null } : {}),
      lastCheckedAt: null,
      lastError: null,
    });
    if (!row) throw new DomainError("NOT_FOUND", "SSH connection not found");
    return toDto(row);
  }
  async remove(id: string, owner: string) {
    if (!(await this.repository.remove(id, owner))) throw new DomainError("NOT_FOUND", "SSH connection not found");
  }
  async test(id: string, owner: string, fingerprint?: string) {
    const row = await this.require(id, owner);
    try {
      const credentials = this.credentials(row, fingerprint);
      const rootPath = await withSftp(credentials, (sftp) => inspectRemoteRoot(sftp, row.rootPath));
      const trusted = credentials.fingerprint!;
      await this.repository.update(id, owner, {
        rootPath,
        hostFingerprint: trusted,
        lastCheckedAt: new Date(),
        lastError: null,
      });
      return { status: "verified" as const, fingerprint: trusted, rootPath };
    } catch (error) {
      if (error instanceof DomainError && error.details?.reason === "SSH_HOST_KEY_UNTRUSTED")
        return { status: "trust_required" as const, fingerprint: String(error.details.fingerprint) };
      await this.repository.update(id, owner, {
        lastError: error instanceof DomainError ? String(error.details?.reason ?? error.code) : "SSH_CONNECTION_FAILED",
      });
      throw error;
    }
  }
  async getEnvironment(id: string, owner: string) {
    const row = await this.require(id, owner);
    if (!row.hostFingerprint || !row.lastCheckedAt)
      throw new DomainError("CONFLICT", "Verify the SSH connection first", { reason: "SSH_VERIFICATION_REQUIRED" });
    return { id: row.id, name: row.name, rootPath: row.rootPath, workspaceId: `ssh:${row.id}` };
  }
  async files(id: string, owner: string, path = "/") {
    const row = await this.requireVerified(id, owner, { reason: "SSH_VERIFICATION_REQUIRED" });
    return withSftp(this.credentials(row), async (sftp) => {
      const canonical = await canonicalRemotePath(sftp, row.rootPath, path);
      const entries = await readRemoteDirectory(sftp, canonical);
      return {
        root: "/",
        path: canonical,
        parent: canonical === "/" ? null : posix.dirname(canonical),
        entries: entries
          .filter(
            (entry) =>
              entry.filename !== "." &&
              entry.filename !== ".." &&
              [0o040000, 0o100000].includes((entry.attrs.mode ?? 0) & 0o170000),
          )
          .slice(0, 500)
          .map((entry) => ({
            name: entry.filename,
            path: posix.join(canonical, entry.filename),
            kind: ((entry.attrs.mode ?? 0) & 0o170000) === 0o040000 ? ("directory" as const) : ("file" as const),
          })),
      };
    });
  }
  async readText(id: string, owner: string, path: string, signal?: AbortSignal) {
    const row = await this.requireVerified(id, owner);
    return withSftp(
      this.credentials(row),
      async (sftp) => {
        return readRemoteText(sftp, await canonicalRemotePath(sftp, row.rootPath, path));
      },
      signal,
    );
  }
  async writeText(
    id: string,
    owner: string,
    path: string,
    content: string,
    expectedSha256?: string,
    signal?: AbortSignal,
  ) {
    const row = await this.requireVerified(id, owner);
    return withSftp(
      this.credentials(row),
      async (sftp) => writeRemoteText(sftp, row.rootPath, path, content, expectedSha256),
      signal,
    );
  }
  /**
   * 写 Nova 托管的远程配置文件：路径相对远程用户主目录（如 `.config/opencode/opencode.json`），
   * 逐级创建父目录并整文件覆盖；新文件 0600，已存在的文件保留原权限。
   */
  async writeManagedFile(
    id: string,
    owner: string,
    path: string,
    content: string,
    signal?: AbortSignal,
  ) {
    if (posix.isAbsolute(path) || path.split("/").includes("..") || /[\x00-\x1f]/.test(path))
      throw new DomainError("VALIDATION_ERROR", "Managed file path must stay under the remote home");
    const row = await this.requireVerified(id, owner);
    return withSftp(
      this.credentials(row),
      async (sftp) => {
        // OpenSSH 的 SFTP REALPATH 不展开 "~"（会按字面量拼到 home 下）；sftp-server 的初始目录就是用户主目录，用 "." 解析。
        const home = await new Promise<string>((resolve, reject) =>
          sftp.realpath(".", (error, value) =>
            error
              ? reject(new DomainError("CONFLICT", "Could not resolve the remote home directory"))
              : resolve(value),
          ),
        );
        const target = posix.join(home, path);
        await ensureRemoteDirectory(sftp, posix.dirname(target));
        const existing = await new Promise<Stats | null>((resolve, reject) =>
          sftp.lstat(target, (error, value) => {
            if (error && (error as Error & { code?: number }).code !== 2)
              reject(new DomainError("CONFLICT", "Cannot inspect destination"));
            else resolve(error ? null : value);
          }),
        );
        if (existing && !existing.isFile())
          throw new DomainError("FORBIDDEN", "Managed config destination must be a regular file");
        return writeRemoteText(
          sftp,
          row.rootPath,
          target,
          content,
          existing ? (await readRemoteText(sftp, target)).sha256 : undefined,
        );
      },
      signal,
    );
  }
  async withCommand<T>(
    id: string,
    owner: string,
    cwd: string,
    executable: string,
    args: string[],
    operation: (channel: ClientChannel, canonicalCwd: string) => Promise<T>,
    signal?: AbortSignal,
    timeoutMs = 120_000,
  ): Promise<T> {
    const row = await this.requireVerified(id, owner);
    const listing = await this.files(id, owner, cwd);
    const quote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
    const command = "cd -- " + quote(listing.path) + " && exec " + [executable, ...args].map(quote).join(" ");
    return withSsh(
      this.credentials(row),
      (client) =>
        new Promise<T>((resolve, reject) => {
          client.exec(command, (error, channel) => {
            if (error) {
              reject(new DomainError("CONFLICT", "Could not start the remote command"));
              return;
            }
            void operation(channel, listing.path).then(resolve, reject);
          });
        }),
      signal,
      timeoutMs,
    );
  }
  async execute(
    id: string,
    owner: string,
    cwd: string,
    executable: string,
    args: string[],
    signal?: AbortSignal,
    timeoutMs = 120_000,
  ) {
    let dispatched = false;
    let stdout = "";
    let stderr = "";
    let truncated = false;
    return this.withCommand(
      id,
      owner,
      cwd,
      executable,
      args,
      (channel) =>
        new Promise<{ exitCode: number; stdout: string; stderr: string; truncated: boolean }>((resolve, reject) => {
          dispatched = true;
          const append = (previous: string, data: Buffer) => {
            const full = previous + data.toString("utf8");
            if (Buffer.byteLength(full) > 65536) {
              truncated = true;
              return Buffer.from(full).subarray(0, 65536).toString("utf8");
            }
            return full;
          };
          channel.on("data", (chunk: Buffer) => {
            stdout = append(stdout, chunk);
          });
          channel.stderr.on("data", (chunk: Buffer) => {
            stderr = append(stderr, chunk);
          });
          channel.once("error", (error: Error) => reject(error));
          channel.once("close", (code: number | undefined) => {
            if (code === undefined) reject(new Error("Remote command closed without an exit status"));
            else resolve({ exitCode: code, stdout, stderr, truncated });
          });
        }),
      signal,
      timeoutMs,
    ).catch((error: unknown) => {
      if (dispatched) {
        const timedOut = error instanceof DomainError && error.details?.reason === "SSH_TIMEOUT";
        const causeMessage = error instanceof Error ? error.message : "unknown SSH error";
        let reason: unknown = "SSH_COMMAND_INTERRUPTED";
        if (timedOut) reason = "SSH_TIMEOUT";
        else if (signal?.aborted) reason = signal.reason;
        throw new DomainError(
          "CONFLICT",
          timedOut ? "Remote command timed out." : `Remote command interrupted: ${causeMessage}`,
          {
            reason,
            stdout,
            stderr,
            truncated,
          },
          { cause: error },
        );
      }
      throw error;
    });
  }
  private credentials(row: RemoteConnectionRow, fingerprint?: string): SshCredentials {
    return {
      hostname: row.hostname,
      port: row.port,
      username: row.username,
      rootPath: row.rootPath,
      authMethod: row.authMethod,
      credential: this.cipher.decrypt(row.credentialCiphertext),
      ...(row.passphraseCiphertext ? { passphrase: this.cipher.decrypt(row.passphraseCiphertext) } : {}),
      ...((fingerprint ?? row.hostFingerprint) ? { fingerprint: (fingerprint ?? row.hostFingerprint)! } : {}),
    };
  }
  async summaries(id: string, owner: string, paths: string[]) {
    const row = await this.requireVerified(id, owner);
    return withSftp(this.credentials(row), async (sftp) => {
      const items: Awaited<ReturnType<typeof summarizeRemoteFile>>[] = [];
      let total = 0;
      for (const path of paths) {
        const canonical = await canonicalRemotePath(sftp, row.rootPath, path);
        const item = await summarizeRemoteFile(sftp, canonical);
        total += item.size;
        if (total > 20 * 1024 * 1024)
          throw new DomainError("VALIDATION_ERROR", "Remote attachments cannot exceed 20 MiB in total");
        items.push(item);
      }
      return { items };
    });
  }
}
/** 连接状态按探测结果优先级取:有错误即 offline,检查过且无错误为 verified,否则 unverified。 */
function connectionStatus(row: RemoteConnectionRow): "offline" | "verified" | "unverified" {
  if (row.lastError) return "offline";
  if (row.lastCheckedAt) return "verified";
  return "unverified";
}
function toDto(row: RemoteConnectionRow) {
  return {
    id: row.id,
    name: row.name,
    hostname: row.hostname,
    port: row.port,
    username: row.username,
    rootPath: row.rootPath,
    authMethod: row.authMethod,
    hostFingerprint: row.hostFingerprint,
    status: connectionStatus(row),
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
