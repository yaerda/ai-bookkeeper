import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import { createAiHandlers, type AiEndpointDependencies } from "../src/functions/ai.js";
import { AiError } from "../src/shared/aiErrors.js";
import type { AiAccess, AiExtraction } from "../src/shared/aiModels.js";
import type { AiProviderInput } from "../src/shared/aiProvider.js";
import { createAiQuotaReservation } from "../src/shared/aiQuota.js";
import { createCategory } from "../src/shared/categoryService.js";
import { updatePrivacySettings } from "../src/shared/privacyService.js";
import {
  alice, aliceId, assertStatus, bobId, foreignLedgerId, inventoryFixture, inventoryRequest,
  InventoryTestDatabase, ledgerId, otherOwnedLedgerId, outsiderId, viewerId, type Account
} from "./inventoryTestSupport.js";
import {
  extractionRequest, MemoryAiQuotaStore, modelItem, modelOutput, testAiConfig
} from "./aiTestSupport.js";

const db = new InventoryTestDatabase();
before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());

async function fixture(privacy = false) {
  const base = await inventoryFixture(db, privacy);
  const state = { config: testAiConfig({ AI_ALLOWED_LEDGER_IDS: ledgerId }), output: modelOutput() as unknown };
  const store = new MemoryAiQuotaStore();
  const reserve = createAiQuotaReservation({ store, now: base.runtime.now, pause: async () => undefined });
  const providerCalls: AiProviderInput[] = [];
  const dependencies: AiEndpointDependencies = {
    getConfig: base.dependencies.getConfig,
    authenticate: base.dependencies.authenticate,
    transaction: base.dependencies.transaction,
    getAiConfig: () => state.config,
    reserveQuota: (_config, input) => reserve(input),
    extract: async (_config, input) => { providerCalls.push(structuredClone(input)); return state.output; },
    createId: randomUUID
  };
  return { ...base, state, store, providerCalls, dependencies, handlers: createAiHandlers(dependencies) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

function access(f: Fixture, account: Account = "alice", ledger = ledgerId) {
  return f.handlers.aiAccess(inventoryRequest("GET", `ai/access?ledgerId=${ledger}`, { account }), f.context);
}
function extract(
  f: Fixture,
  options: { account?: Account; ledger?: string; token?: string; requestId?: string; body?: unknown } = {}
) {
  return f.handlers.aiExtract(inventoryRequest("POST", `ai/ocr/extract?ledgerId=${options.ledger ?? ledgerId}`, {
    account: options.account, token: options.token,
    body: options.body ?? extractionRequest(options.requestId ?? randomUUID())
  }), f.context);
}

describe("AI HTTP authorization and explicit operator grants", () => {
  it("authenticates first, requires one explicit ledger UUID, and sanitizes failures", async () => {
    const f = await fixture();
    for (const [handler, method] of [[f.handlers.aiAccess, "GET"], [f.handlers.aiExtract, "POST"]] as const) {
      assertStatus(await handler(inventoryRequest(method, "ai/access?ledgerId=invalid", {
        account: "unauthenticated", rawBody: method === "POST" ? "{" : undefined
      }), f.context), 401);
      for (const query of ["", "?ledgerId=invalid", `?ledgerId=${ledgerId}&ledgerId=${ledgerId}`,
        `?ledgerId=${ledgerId}&accountId=${bobId}`]) {
        assertStatus(await handler(inventoryRequest(method, `ai/access${query}`), f.context), 400);
      }
    }
    assert.equal(db.calls.length, 0);
    assert.equal(f.providerCalls.length + f.store.batches.length, 0);
    assert.equal(JSON.stringify(f.logs).includes("private authentication failure"), false);
    const fail = createAiHandlers({
      ...f.dependencies, transaction: async () => { throw new Error("private SQL values and credentials"); }
    });
    const response = await fail.aiAccess(inventoryRequest("GET", `ai/access?ledgerId=${ledgerId}`), f.context);
    assertStatus(response, 503);
    assert.doesNotMatch(JSON.stringify(response.jsonBody), /private|SQL|credentials/);
    assert.deepEqual(f.logs.at(-1), ["AI request failed"]);
  });

  it("advertises canonical account/ledger IDs with default no grants and no paid or private-data reads", async () => {
    const f = await fixture(true);
    f.state.config = testAiConfig();
    db.calls.length = 0;
    for (const [account, id, role] of [["alice", aliceId, "OWNER"], ["bob", bobId, "EDITOR"], ["viewer", viewerId, "VIEWER"]] as const) {
      const response = await access(f, account);
      assertStatus(response, 200);
      const payload = response.jsonBody as AiAccess;
      assert.equal(payload.accountId, id);
      assert.equal(payload.ledgerId, ledgerId);
      assert.equal(payload.role, role);
      assert.equal(payload.allowed, false);
      assert.deepEqual(payload.grants, { account: false, ledger: false });
      assert.equal(payload.blockedReason, account === "viewer" ? "READ_ONLY" : "NOT_GRANTED");
    }
    assertStatus(await access(f, "outsider"), 403);
    assert.equal(f.providerCalls.length + f.store.batches.length, 0);
    assert.equal(db.calls.some((call) => /from (ledger_transaction|user_privacy|inventory_privacy_grant)/.test(call.text)), false);
  });

  it("covers account, ledger, both and neither for owners/editors/viewers/nonmembers, even with malformed images", async () => {
    const f = await fixture();
    for (const [account, id] of [["alice", aliceId], ["bob", bobId], ["viewer", viewerId], ["outsider", outsiderId]] as const) {
      for (const [accountGrant, ledgerGrant] of [[false, false], [true, false], [false, true], [true, true]]) {
        f.state.config = testAiConfig({
          AI_ALLOWED_ACCOUNT_IDS: accountGrant ? id : "",
          AI_ALLOWED_LEDGER_IDS: ledgerGrant ? ledgerId : ""
        });
        const allowed = (account === "alice" || account === "bob") && (accountGrant || ledgerGrant);
        const response = await access(f, account);
        assertStatus(response, account === "outsider" ? 403 : 200);
        if (account !== "outsider") assert.equal((response.jsonBody as AiAccess).allowed, allowed);
        assertStatus(await extract(f, { account, body: allowed ? undefined : { deliberately: "malformed" } }), allowed ? 200 : 403);
      }
    }
    assert.equal(f.providerCalls.length, 6);
  });

  it("account grants cover all of that caller's writable ledgers, never an owner's other members/nonmembers", async () => {
    const f = await fixture();
    f.state.config = testAiConfig({ AI_ALLOWED_ACCOUNT_IDS: aliceId });
    assertStatus(await extract(f), 200);
    assertStatus(await extract(f, { ledger: otherOwnedLedgerId }), 200);
    assertStatus(await extract(f, { account: "bob" }), 403);
    assertStatus(await extract(f, { ledger: foreignLedgerId }), 403);
    f.state.config = testAiConfig({ AI_ALLOWED_ACCOUNT_IDS: bobId });
    assertStatus(await extract(f, { account: "bob" }), 200);
    assertStatus(await extract(f, { account: "bob", ledger: foreignLedgerId }), 200);
    assertStatus(await extract(f, { account: "bob", ledger: otherOwnedLedgerId }), 403);
  });

  it("disables AI only on invalid configuration and never reserves quota before authorization/input validation", async () => {
    const f = await fixture();
    for (const [config, reason] of [
      [testAiConfig({ AI_ENABLED: "false" }), "SERVICE_DISABLED"],
      [testAiConfig({ AI_ALLOWED_LEDGER_IDS: "*" }), "SERVICE_UNCONFIGURED"]
    ] as const) {
      f.state.config = config;
      const response = await access(f);
      assertStatus(response, 200);
      assert.equal((response.jsonBody as AiAccess).blockedReason, reason);
      assertStatus(await extract(f, { body: { invalid: true } }), 503);
    }
    f.state.config = testAiConfig({ AI_ALLOWED_LEDGER_IDS: ledgerId });
    assertStatus(await extract(f, { body: { ...extractionRequest(), image: { mimeType: "image/png", data: "AB==" } } }), 400);
    assert.equal(f.providerCalls.length + f.store.batches.length, 0);
  });
});

describe("AI extraction is independent of the income-display passcode", () => {
  it("allows authorized owners/editors without an inventory grant and never reads or unlocks income privacy", async () => {
    const f = await fixture(true);
    db.calls.length = 0;
    assertStatus(await extract(f, { body: { invalid: "image" } }), 400);
    assert.equal(f.providerCalls.length + f.store.batches.length, 0);
    assert.equal(db.calls.some((call) => /from ledger_category/.test(call.text)), false);
    assertStatus(await extract(f), 200);
    assertStatus(await extract(f, { account: "bob" }), 200);
    assertStatus(await extract(f, { token: "ignored-legacy-display-token" }), 200);
    assert.equal(db.calls.some((call) => /user_privacy|inventory_privacy_grant/.test(call.text)), false);
    const settings = await db.database.query<{ require_for_income: boolean; has_passcode: boolean }>(
      "select require_for_income, passcode_hash is not null as has_passcode from user_privacy where user_id = $1", [aliceId]
    );
    assert.deepEqual(settings.rows[0], { require_for_income: true, has_passcode: true });
    const grants = await db.database.query<{ count: number }>("select count(*)::integer as count from inventory_privacy_grant");
    assert.equal(grants.rows[0].count, 0);
    const response = await access(f, "viewer");
    assertStatus(response, 200);
    assert.equal((response.jsonBody as AiAccess).blockedReason, "READ_ONLY");
  });

  it("does not impose the income display deadline after quota waits", async () => {
    const f = await fixture(true);
    const token = await f.unlock();
    f.handlers = createAiHandlers({
      ...f.dependencies, reserveQuota: async (config, input) => {
        await f.dependencies.reserveQuota(config, input);
        f.clock.now += 5 * 60_000;
      }
    });
    assertStatus(await extract(f, { token }), 200);
    assert.equal(f.providerCalls.length, 1);
    assert.equal(f.store.rows.size, 4, "An attempt is never automatically refunded");
  });

  it("keeps OCR available when unrelated display grants expire or income settings change", async () => {
    for (const mutation of ["expire", "revoke", "version", "clear"]) {
      await db.reset();
      const f = await fixture(true);
      const token = await f.unlock();
      f.handlers = createAiHandlers({
        ...f.dependencies, extract: async (config, input) => {
          const result = await f.dependencies.extract(config, input);
          if (mutation === "expire") f.clock.now += 5 * 60_000;
          if (mutation === "revoke") await db.database.query("delete from inventory_privacy_grant where user_id = $1", [aliceId]);
          if (mutation === "version") await db.database.query("update user_privacy set version = version + 1 where user_id = $1", [aliceId]);
          if (mutation === "clear") await db.database.query("update user_privacy set require_for_income = false where user_id = $1", [aliceId]);
          return result;
        }
      });
      const response = await extract(f, { token });
      assertStatus(response, 200);
      assert.ok((response.jsonBody as AiExtraction).items.length > 0);
      assert.equal(f.providerCalls.length, 1);
    }
  });

  it("does not add a photo passcode when income privacy becomes enabled during model work", async () => {
    const f = await fixture();
    f.handlers = createAiHandlers({
      ...f.dependencies, extract: async (config, input) => {
        const result = await f.dependencies.extract(config, input);
        await db.transaction((client) => updatePrivacySettings(client, alice, {
          version: 0, newPasscode: "2468", requireOnLogin: false, requireForIncome: true
        }, f.fast.runtime));
        return result;
      }
    });
    assertStatus(await extract(f), 200);
  });

  it("does not couple a slow final catalog lookup to the income display deadline", async () => {
    const f = await fixture(true);
    const token = await f.unlock();
    f.handlers = createAiHandlers({
      ...f.dependencies, extract: async (config, input) => {
        const output = await f.dependencies.extract(config, input);
        db.afterQuery = (sql) => {
          if (/order by type, sort_order, name, id/.test(sql)) {
            f.clock.now += 5 * 60_000;
            db.afterQuery = undefined;
          }
        };
        return output;
      }
    });
    assertStatus(await extract(f, { token }), 200);
    assert.equal(f.providerCalls.length, 1);
  });
});

describe("complete, memory-only extraction drafts and late authorization", () => {
  it("uses real current-ledger categories, stable unique UUIDs, and no financial transaction writes", async () => {
    const f = await fixture();
    const custom = await db.transaction((client) => createCategory(client, alice, {
      name: "食材", type: "EXPENSE", icon: "food", color: "#112233", sortOrder: 100
    }, ledgerId));
    f.state.output = modelOutput([modelItem({ categoryName: "食材" }), modelItem({ amount: "1", categoryName: "not in this ledger" })]);
    db.calls.length = 0;
    const response = await extract(f);
    assertStatus(response, 200);
    const result = response.jsonBody as AiExtraction;
    assert.equal(result.items[0].categoryId, custom.category.id);
    assert.equal(result.items[1].categoryId, null);
    assert.equal(result.items[1].categoryName, null);
    assert.ok(result.items[1].warnings.includes("CATEGORY_REQUIRES_REVIEW"));
    assert.equal(new Set(result.items.map((item) => item.id)).size, result.items.length);
    assert.equal((await db.database.query<{ count: number }>("select count(*)::integer as count from ledger_transaction")).rows[0].count, 0);
    assert.equal(db.calls.some((call) => /^(insert into|update|delete from) (ledger_transaction|inventory_entry|user_privacy)/.test(call.text)), false);
    assert.ok(f.providerCalls[0].categories.some((category) => category.name === "食材"));
    assert.equal(JSON.stringify(f.providerCalls).includes(aliceId), false);
    assert.equal(JSON.stringify(f.providerCalls).includes(bobId), false);
    assert.deepEqual(f.logs, []);
    assert.doesNotMatch(JSON.stringify([...f.store.rows.values()]), /Test cafe|食材|12\.50|Lunch|image|prompt/);
  });

  it("rechecks role, ledger membership/deletion, account/ledger grants and enabled config after model work", async () => {
    for (const mutation of ["viewer", "nonmember", "deleted", "grants", "disabled", "unconfigured"]) {
      await db.reset();
      const f = await fixture();
      f.handlers = createAiHandlers({
        ...f.dependencies, extract: async (config, input) => {
          const output = await f.dependencies.extract(config, input);
          if (mutation === "viewer") await db.database.query("update ledger_member set role = 'VIEWER' where member_id = $1", [bobId]);
          if (mutation === "nonmember") await db.database.query("delete from ledger_member where member_id = $1", [bobId]);
          if (mutation === "deleted") await db.database.query("update family_ledger set deleted_at = now() where id = $1", [ledgerId]);
          if (mutation === "grants") f.state.config = testAiConfig();
          if (mutation === "disabled") f.state.config = testAiConfig({ AI_ENABLED: "false" });
          if (mutation === "unconfigured") f.state.config = testAiConfig({ AI_OPENAI_ENDPOINT: "" });
          return output;
        }
      });
      const response = await extract(f, { account: "bob" });
      assertStatus(response, ["disabled", "unconfigured"].includes(mutation) ? 503 : 403);
      assert.doesNotMatch(JSON.stringify(response.jsonBody), /Test cafe|12\.50|Lunch/);
      assert.equal(f.providerCalls.length, 1);
    }
  });

  it("rechecks JWT expiry after the model and re-maps categories against the final catalog", async () => {
    const f = await fixture();
    let authCalls = 0;
    f.handlers = createAiHandlers({
      ...f.dependencies, authenticate: async (...args) => {
        if (++authCalls > 1) throw new Error("JWT expired without logging it");
        return f.dependencies.authenticate(...args);
      }
    });
    assertStatus(await extract(f), 401);
    assert.equal(f.providerCalls.length, 1);
    f.handlers = createAiHandlers({
      ...f.dependencies, extract: async (config, input) => {
        const output = await f.dependencies.extract(config, input);
        await db.database.query("update ledger_category set name = 'Renamed category' where ledger_id = $1 and name = '餐饮'", [ledgerId]);
        return output;
      }
    });
    const response = await extract(f);
    assertStatus(response, 200);
    // listCategories may re-seed a default name, but only its current ledger ID can be returned.
    const categoryId = (response.jsonBody as AiExtraction).items[0].categoryId;
    const category = await db.database.query<{ name: string; ledger_id: string }>("select name, ledger_id from ledger_category where id = $1", [categoryId]);
    assert.equal(category.rows[0].name, "餐饮");
    assert.equal(category.rows[0].ledger_id, ledgerId);
  });

  it("reserves before inference, rejects duplicate request IDs, and keeps failed attempts counted", async () => {
    const f = await fixture();
    const requestId = randomUUID();
    assertStatus(await extract(f, { requestId }), 200);
    const replay = await extract(f, { requestId });
    assertStatus(replay, 409);
    assert.equal((replay.jsonBody as { error: string }).error, "request_already_submitted");
    assert.equal(f.providerCalls.length, 1);
    const failedId = randomUUID();
    f.handlers = createAiHandlers({
      ...f.dependencies, extract: async () => { throw new AiError(503, "ai_unavailable", "No complete draft."); }
    });
    assertStatus(await extract(f, { requestId: failedId }), 503);
    assertStatus(await extract(f, { requestId: failedId }), 409);
    assert.equal([...f.store.rows.values()].find((row) => row.rowKey.endsWith(":global"))?.count, 2);
  });

  it("returns 429 with Retry-After and never calls the model if atomic quota checking fails", async () => {
    const f = await fixture();
    f.state.config = testAiConfig({ AI_ALLOWED_LEDGER_IDS: ledgerId, AI_PER_ACCOUNT_DAILY: "1" });
    assertStatus(await extract(f), 200);
    const quota = await extract(f);
    assertStatus(quota, 429);
    assert.ok(Number(new Headers(quota.headers).get("retry-after")) > 0);
    assert.equal(f.providerCalls.length, 1);
    f.handlers = createAiHandlers({
      ...f.dependencies, reserveQuota: async () => { throw new Error("private storage failure"); }
    });
    const failed = await extract(f);
    assertStatus(failed, 503);
    assert.equal(f.providerCalls.length, 1);
    assert.doesNotMatch(JSON.stringify(failed.jsonBody), /private|storage failure/);
    assert.deepEqual(f.logs, [["AI request failed"]]);
  });
});
