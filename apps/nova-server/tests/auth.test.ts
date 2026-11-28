import assert from "node:assert/strict";
import test from "node:test";
import Fastify from "fastify";
import fp from "fastify-plugin";
import { randomUUID } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { Pool } from "pg";
import { createDatabase, users } from "../database/index.js";
import { loadConfig } from "../src/config.js";
import { createAuthServiceClient } from "../src/modules/identity/auth-service.js";
import { createIdentityRepository } from "../src/modules/identity/identity.repository.js";
import { createCasdoorIdentityVerifier } from "../src/modules/identity/identity.service.js";
import { identityPlugin } from "../src/modules/identity/index.js";
import { createProjectRepository } from "../src/modules/projects/project.repository.js";
import { requirePrincipal, requireRole } from "../src/shared/authorization.js";
import { registerErrorHandlers } from "../src/plugins/errors.js";

const config = loadConfig({
  DATABASE_URL: "postgresql://unused/unused",
  AUTH_MODE: "casdoor",
  AUTH_SERVICE_TOKEN_TRANSPORT: "header",
});
const alice = { id: "stable-alice", name: "alice", displayName: "Alice", roles: [{ name: "admin", isEnabled: false }] };
const response = (user: object = alice) => new Response(JSON.stringify({ user }));

test("Auth Service sends Bearer by default selection and explicit query compatibility without fallback", async () => {
  for (const mode of ["header", "query"] as const) {
    const auth = createAuthServiceClient({ ...config, AUTH_SERVICE_TOKEN_TRANSPORT: mode }, async (input, init) => {
      const url = new URL(String(input));
      assert.equal(url.pathname, "/api/me");
      assert.equal(url.searchParams.get("token"), mode === "query" ? "secret" : null);
      assert.equal(new Headers(init?.headers).get("authorization"), mode === "header" ? "Bearer secret" : null);
      assert.equal(init?.redirect, "error");
      return response();
    });
    assert.deepEqual(await auth.verify("secret"), { identityId: alice.id, displayName: "Alice", roles: [] });
  }
});

test("Auth Service maps rejected/disabled credentials to 401 and dependency failures to safe 503", async () => {
  for (const status of [401, 403, 500, 503]) {
    const auth = createAuthServiceClient(config, async () => new Response("secret provider body", { status }));
    await assert.rejects(auth.verify("secret"), { code: status < 500 ? "UNAUTHORIZED" : "SERVICE_UNAVAILABLE" });
  }
  for (const fetchImpl of [
    async () => {
      throw new Error("https://provider/me?token=secret");
    },
    async () => new Response("invalid json"),
    async () => new Response(JSON.stringify({ user: { id: "alice" } })),
  ]) {
    await assert.rejects(createAuthServiceClient(config, fetchImpl).verify("secret"), (error: unknown) => {
      assert.equal((error as { code: string }).code, "SERVICE_UNAVAILABLE");
      assert.doesNotMatch(String(error), /secret|provider/);
      assert.equal((error as Error).cause, undefined);
      return true;
    });
  }
  for (const flags of [{ isForbidden: true }, { isDeleted: true }])
    await assert.rejects(
      createAuthServiceClient(config, async () => response({ ...alice, ...flags })).verify("token"),
      { code: "UNAUTHORIZED" },
    );
});

test("verified roles and stable local projection define the principal, preserving local suspension", async () => {
  const auth = createAuthServiceClient(config, async () =>
    response({ ...alice, isGlobalAdmin: true, roles: [{ name: "member", isEnabled: true }] }),
  );
  let active = true;
  const id = 9007199254740993n;
  const identities: string[] = [];
  const verifier = createCasdoorIdentityVerifier(auth, {
    async upsert(identity) {
      identities.push(identity.identityId);
      return { id, active };
    },
  });
  const principals = await Promise.all([verifier.verifyAccessToken("one"), verifier.verifyAccessToken("two")]);
  assert.deepEqual(principals[0], { identityId: alice.id, localUserId: id.toString(), roles: ["member", "admin"] });
  assert.equal(principals[1]?.localUserId, id.toString());
  assert.deepEqual(identities, [alice.id, alice.id]);
  active = false;
  await assert.rejects(verifier.verifyAccessToken("one"), { code: "UNAUTHORIZED" });
});

const testDatabaseUrl = process.env.TEST_DATABASE_URL;

test("fresh migrations use auto-incrementing user IDs for resource ownership", { skip: !testDatabaseUrl }, async (t) => {
  if (!testDatabaseUrl) return;
  const admin = new Pool({ connectionString: testDatabaseUrl });
  const schemaName = "nova_users_id_test_" + randomUUID().replaceAll("-", "");
  const scopedUrl = new URL(testDatabaseUrl);
  scopedUrl.searchParams.set("options", `-c search_path=${schemaName}`);
  const pool = new Pool({ connectionString: scopedUrl.toString() });
  t.after(async () => {
    try {
      await pool.end();
      await admin.query(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`);
    } finally {
      await admin.end();
    }
  });
  await admin.query(`CREATE SCHEMA "${schemaName}"`);

  const directory = new URL("../database/migrations/", import.meta.url);
  const migrations = (await readdir(directory)).filter((file) => file.endsWith(".sql")).sort();
  for (const file of migrations)
    await pool.query((await readFile(new URL(file, directory), "utf8")).replaceAll('"public".', ""));

  const db = createDatabase(pool);
  const auth = createAuthServiceClient(config, async (_input, init) => {
    const token = new Headers(init?.headers).get("authorization");
    if (token === "Bearer alice") return response();
    if (token === "Bearer renamed-alice") return response({ ...alice, displayName: "Alice updated" });
    return response({ id: "stable-bob", name: "bob" });
  });
  const verifier = createCasdoorIdentityVerifier(auth, createIdentityRepository(db));
  const [aliceUser, concurrent] = await Promise.all([verifier.verifyAccessToken("alice"), verifier.verifyAccessToken("alice")]);
  const bobUser = await verifier.verifyAccessToken("bob");
  const [aliceRow, bobRow] = await db.select().from(users).orderBy(users.id);
  assert.ok(aliceRow && bobRow && aliceRow.id > 0n && bobRow.id > aliceRow.id);
  assert.equal(aliceUser.localUserId, aliceRow.id.toString());
  assert.equal(concurrent.localUserId, aliceUser.localUserId);
  assert.equal(bobUser.localUserId, bobRow.id.toString());
  assert.equal(aliceRow.displayName, "Alice");
  assert.equal((await verifier.verifyAccessToken("renamed-alice")).localUserId, aliceUser.localUserId);
  assert.equal((await db.query.users.findFirst({ where: (user, { eq }) => eq(user.id, aliceRow.id) }))?.displayName, "Alice updated");

  const projects = createProjectRepository(db);
  const project = await projects.create({ ownerUserId: aliceUser.localUserId, name: "Alice's project" });
  assert.equal((await projects.findById({ id: project.id, ownerUserId: aliceUser.localUserId }))?.id, project.id);
  assert.equal(await projects.findById({ id: project.id, ownerUserId: bobUser.localUserId }), undefined);
  await assert.rejects(pool.query('SELECT "owner_id" FROM "users"'), { code: "42703" });
});

test("Fastify keeps public health available, rejects invalid identity and preserves upstream 503", async (t) => {
  const app = Fastify({ logger: false });
  registerErrorHandlers(app);
  let upstream = () => response();
  t.mock.method(globalThis, "fetch", async () => upstream());
  // Exercise the real plugin and repository query chain without a network database.
  const id = 1n;
  await app.register(
    fp(
      async (app) => {
        app.decorate("db", {
          select: () => ({ from: () => ({ where: async () => [] }) }),
          insert: () => ({
            values: () => ({ onConflictDoUpdate: () => ({ returning: async () => [{ id, active: true }] }) }),
          }),
        } as never);
      },
      { name: "database" },
    ),
  );
  await app.register(identityPlugin, config);
  app.get("/health", async () => ({ ok: true }));
  app.get("/private", async (request) => requirePrincipal(request));
  app.get("/admin", async (request) => requireRole(request, "admin"));
  t.after(() => app.close());
  assert.equal((await app.inject("/health")).statusCode, 200);
  for (const authorization of [undefined, "Basic secret", "Bearer "])
    assert.equal(
      (await app.inject({ url: "/private", headers: authorization ? { authorization } : {} })).statusCode,
      401,
    );
  const success = await app.inject({ url: "/private", headers: { authorization: "Bearer valid" } });
  assert.equal(success.json().localUserId, id.toString());
  assert.equal((await app.inject({ url: "/admin", headers: { authorization: "Bearer member" } })).statusCode, 403);
  upstream = () => new Response("no", { status: 401 });
  assert.equal((await app.inject({ url: "/private", headers: { authorization: "Bearer rejected" } })).statusCode, 401);
  upstream = () => new Response("down", { status: 503 });
  const failure = await app.inject({ url: "/private", headers: { authorization: "Bearer valid" } });
  assert.equal(failure.statusCode, 503);
  assert.equal(failure.json().code, 503);
});

test("Auth Service timeout is bounded and reported as 503", async () => {
  const auth = createAuthServiceClient(
    { ...config, AUTH_SERVICE_TIMEOUT_MS: 15 },
    async (_url, init) =>
      new Promise<Response>((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("timeout was not propagated")), 1000);
        init?.signal?.addEventListener(
          "abort",
          () => {
            clearTimeout(timer);
            reject(new Error("aborted"));
          },
          { once: true },
        );
      }),
  );
  await assert.rejects(auth.verify("private-token"), { code: "SERVICE_UNAVAILABLE" });
});

test("production rejects dev bypass and accepts previous endpoint configuration", () => {
  assert.equal(loadConfig({ DATABASE_URL: "postgresql://unused/unused" }).AUTH_MODE, "casdoor");
  assert.throws(() =>
    loadConfig({ DATABASE_URL: "postgresql://unused/unused", NODE_ENV: "production", AUTH_MODE: "dev" }),
  );
  assert.equal(
    loadConfig({
      DATABASE_URL: "postgresql://unused/unused",
      AUTH_MODE: "casdoor",
      CASDOOR_ENDPOINT: "https://legacy.example",
    }).AUTH_SERVICE_URL,
    "https://legacy.example",
  );
  assert.equal(
    loadConfig({
      DATABASE_URL: "postgresql://unused/unused",
      AUTH_SERVICE_URL: "https://current.example",
      CASDOOR_ENDPOINT: "https://legacy.example",
    }).AUTH_SERVICE_URL,
    "https://current.example",
  );
});
