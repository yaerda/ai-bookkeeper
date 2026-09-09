import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import azureFunctions, { type HttpRequest, type InvocationContext } from "@azure/functions";
import {
  aiAdminAccountResolutionSql,
  aiAdminBodyLimit,
  aiAdminResolveAccounts,
  aiAdminResolveAccountsRegistration,
  createAiAdminResolveAccounts,
  type AiAdminAccountResolution,
  type AiAdminEndpointDependencies
} from "../src/functions/aiAdmin.js";
import type { Config } from "../src/shared/config.js";
import { alice, aliceId, bobId, assertStatus, InventoryTestDatabase, viewer, viewerId } from "./inventoryTestSupport.js";

const { HttpRequest: AzureHttpRequest } = azureFunctions;
const config: Config = {
  authIssuer: alice.issuer, authAudience: "test-audience", authScope: "sync.readwrite",
  authJwksUri: "https://issuer.example.test/keys",
  pgHost: "unused.example.test", pgDatabase: "unused", pgUser: "unused", pgPort: 5432
};
const db = new InventoryTestDatabase();
before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());

function fixture(overrides: Partial<AiAdminEndpointDependencies> = {}) {
  const logs: unknown[][] = [];
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const context = {
    error: (...values: unknown[]) => logs.push(values),
    warn: (...values: unknown[]) => logs.push(values)
  } as unknown as InvocationContext;
  const dependencies: AiAdminEndpointDependencies = {
    getConfig: () => config,
    query: async (settings, sql, values = []) => {
      assert.equal(settings.authIssuer, config.authIssuer);
      calls.push({ sql, values: structuredClone(values) });
      return db.transaction((client) => client.query(sql, values));
    },
    ...overrides
  };
  return { handler: createAiAdminResolveAccounts(dependencies), context, logs, calls };
}

function request(body: unknown, options: { query?: string; rawBody?: string; headers?: Record<string, string>; method?: string } = {}) {
  const method = options.method ?? "POST";
  return new AzureHttpRequest({
    method,
    url: `https://test-function.example.test/api/ai/admin/resolve-accounts${options.query ?? ""}`,
    headers: { "content-type": "application/json", ...options.headers },
    body: method === "GET" || method === "HEAD" ? undefined : { string: options.rawBody ?? JSON.stringify(body) }
  });
}

describe("host-admin-only account metadata resolution", () => {
  it("registers exactly the master-key-gated POST handler, with no JWT/function/anonymous fallback", () => {
    assert.equal(aiAdminResolveAccountsRegistration.authLevel, "admin");
    assert.deepEqual(aiAdminResolveAccountsRegistration.methods, ["POST"]);
    assert.equal(aiAdminResolveAccountsRegistration.route, "ai/admin/resolve-accounts");
    assert.equal(aiAdminResolveAccountsRegistration.handler, aiAdminResolveAccounts);
    assert.equal(Object.isFrozen(aiAdminResolveAccountsRegistration), true);
  });

  it("normalizes inputs and returns missing and ambiguous matches explicitly with only canonical IDs/public names", async () => {
    const f = fixture();
    await db.database.query(
      "insert into account_profile (user_id, display_name) values ($1, $2)", [aliceId, "Public test display"]
    );
    const emails = [alice.email, viewer.email, "missing@example.test"];
    const response = await f.handler(request({ emails: emails.map((email) => `  ${email.toUpperCase()}  `) }), f.context);
    assertStatus(response, 200);
    assert.deepEqual(response.jsonBody, {
      results: [
        { email: alice.email, accounts: [{ accountId: aliceId, displayName: "Public test display" }, { accountId: bobId, displayName: null }] },
        { email: viewer.email, accounts: [{ accountId: viewerId, displayName: null }] },
        { email: "missing@example.test", accounts: [] }
      ]
    });
    assert.equal(f.calls.length, 1);
    assert.deepEqual(f.calls[0], { sql: aiAdminAccountResolutionSql, values: [emails, config.authIssuer] });
    assert.equal(db.calls.length, 1);
    assert.match(db.calls[0].text, /^select distinct /i);
    assert.deepEqual(f.logs, []);
  });

  it("excludes other-issuer and unbound app accounts instead of guessing or linking identities", async () => {
    const f = fixture();
    await db.database.query("update auth_principal set issuer = $1 where user_id = $2", ["https://other-issuer.example.test", bobId]);
    await db.database.query("delete from auth_principal where user_id = $1", [viewerId]);
    const response = await f.handler(request({ emails: [alice.email, viewer.email] }), f.context);
    assertStatus(response, 200);
    assert.deepEqual(response.jsonBody, {
      results: [
        { email: alice.email, accounts: [{ accountId: aliceId, displayName: null }] },
        { email: viewer.email, accounts: [] }
      ]
    });
    const principalCount = await db.database.query<{ count: number }>("select count(*)::integer as count from auth_principal where user_id = $1", [viewerId]);
    assert.equal(principalCount.rows[0].count, 0, "Resolution must not provision or bind an account");
    assert.equal(db.calls.length, 1);
  });

  it("uses one fixed parameterized SELECT over only the three authorized metadata tables", async () => {
    const f = fixture();
    assertStatus(await f.handler(request({ emails: ["operator+test@example.test"] }), f.context), 200);
    const { sql, values } = f.calls[0];
    assert.equal(sql, aiAdminAccountResolutionSql);
    assert.match(sql, /join auth_principal ap on ap\.user_id = u\.id and ap\.issuer = \$2/);
    assert.match(sql, /left join account_profile p on p\.user_id = u\.id/);
    assert.match(sql, /u\.normalized_email = any\(\$1::text\[\]\)/);
    assert.match(sql, /limit 101$/);
    assert.doesNotMatch(sql, /ledger|inventory|privacy|passcode|token|subject|insert|update|delete|grant|alter|create|select\s+\*/i);
    assert.equal(sql.includes("operator+test@example.test"), false);
    assert.deepEqual(values, [["operator+test@example.test"], config.authIssuer]);
  });

  it("rejects invalid, duplicate, excess or injected inputs before any SQL and without logging values", async () => {
    const f = fixture();
    for (const body of [
      {}, null, [], { emails: [] }, { emails: "a@example.test" }, { emails: [null] },
      { emails: Array.from({ length: 11 }, (_, index) => `account${index}@example.test`) },
      { emails: ["bad-address"] }, { emails: ["name@"] }, { emails: ["name@example.test\r\nInjected: header"] },
      { emails: [`${"x".repeat(255)}@example.test`] },
      { emails: ["same@example.test", " SAME@EXAMPLE.TEST "] },
      { emails: [alice.email], issuer: "https://other-issuer.example.test" },
      { emails: [alice.email], sql: "select private records" },
      { emails: [alice.email], accountId: bobId },
      { emails: [alice.email], grant: true }
    ]) {
      const response = await f.handler(request(body), f.context);
      assertStatus(response, 400);
      assert.deepEqual(response.jsonBody, {
        error: "invalid_request", message: "Submit only an emails array containing one to ten distinct, valid email addresses."
      });
    }
    for (const query of ["?issuer=other", "?emails=someone", "?code=synthetic-not-a-real-key"]) {
      assertStatus(await f.handler(request({ emails: [alice.email] }, { query }), f.context), 400);
    }
    assertStatus(await f.handler(request({}, { rawBody: "{" }), f.context), 400);
    assertStatus(await f.handler(request({}, { method: "GET" }), f.context), 400);
    assertStatus(await f.handler(request({}, { headers: { "content-type": "text/plain" } }), f.context), 400);
    assertStatus(await f.handler(request({}, { headers: { "content-encoding": "gzip" } }), f.context), 400);
    assert.equal(f.calls.length + db.calls.length, 0);
    assert.deepEqual(f.logs, []);
  });

  it("accepts at most ten distinct normalized addresses and preserves requested result order", async () => {
    const f = fixture();
    const emails = Array.from({ length: 10 }, (_, index) => `account${9 - index}@example.test`);
    const response = await f.handler(request({ emails }), f.context);
    assertStatus(response, 200);
    assert.deepEqual(response.jsonBody, { results: emails.map((email) => ({ email, accounts: [] })) });
    assert.equal(f.calls.length, 1);
  });

  it("bounds raw reads before parsing with absent/false Content-Length and cancels stalled bodies", async () => {
    const f = fixture({ requestTimeoutMs: 10 });
    for (const headers of [{}, { "content-length": "1" }, { "content-length": String(aiAdminBodyLimit + 1) }]) {
      const response = await f.handler(request({}, { rawBody: " ".repeat(aiAdminBodyLimit + 1), headers }), f.context);
      assertStatus(response, 413);
    }
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
    const stalled = {
      method: "POST", query: new URLSearchParams(),
      headers: new Headers({ "content-type": "application/json" }), body: stream
    } as unknown as HttpRequest;
    assertStatus(await f.handler(stalled, f.context), 400);
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(cancelled, true);
    assert.equal(stream.locked, false);
    assert.equal(f.calls.length, 0);
    assert.deepEqual(f.logs, []);
  });

  it("returns only complete bounded matches, never a truncated set that could look unique", async () => {
    const rows = Array.from({ length: 101 }, () => ({
      email: alice.email, account_id: aliceId, display_name: "Synthetic public name"
    }));
    const f = fixture({
      query: async () => ({ rows, rowCount: rows.length, command: "SELECT", oid: 0, fields: [] }) as never
    });
    const response = await f.handler(request({ emails: [alice.email] }), f.context);
    assertStatus(response, 503);
    assert.equal((response.jsonBody as { error: string }).error, "account_resolution_limit_exceeded");
    assert.equal("results" in (response.jsonBody as object), false);
    assert.deepEqual(f.logs, []);
  });

  it("deduplicates canonical IDs defensively and sanitizes SQL/config/invalid-row failures", async () => {
    const row = { email: alice.email, account_id: aliceId, display_name: null };
    const deduplicated = fixture({
      query: async () => ({ rows: [row, row], rowCount: 2, command: "SELECT", oid: 0, fields: [] }) as never
    });
    const response = await deduplicated.handler(request({ emails: [alice.email] }), deduplicated.context);
    assertStatus(response, 200);
    assert.equal((response.jsonBody as AiAdminAccountResolution).results[0].accounts.length, 1);
    for (const override of [
      { query: async () => { throw new Error("private email/body/profile values must not leak"); } },
      { getConfig: () => { throw new Error("private configuration detail"); } },
      { getConfig: () => ({ ...config, authIssuer: "" }) },
      { query: async () => ({ rows: [{ ...row, email: "unrequested@example.test" }] }) as never },
      { query: async () => ({ rows: [{ ...row, account_id: "not-a-uuid" }] }) as never }
    ]) {
      const f = fixture(override);
      const failure = await f.handler(request({ emails: [alice.email] }), f.context);
      assertStatus(failure, 503);
      assert.doesNotMatch(JSON.stringify(failure.jsonBody), /private|unrequested|not-a-uuid|shared@example/);
      assert.deepEqual(f.logs, [["AI account metadata resolution failed"]]);
    }
  });
});
