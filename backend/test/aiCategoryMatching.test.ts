import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, beforeEach, describe, it } from "node:test";
import type { PoolClient } from "pg";
import { createAiHandlers } from "../src/functions/ai.js";
import { createAiCategoryMatchingHandler, type AiCategoryMatchingDependencies } from "../src/functions/aiCategoryMatching.js";
import type { AiCategoryMatchResponse, AiCategoryProviderInput } from "../src/shared/aiCategoryModels.js";
import { AiError } from "../src/shared/aiErrors.js";
import { createAiQuotaReservation, type AiQuotaInput } from "../src/shared/aiQuota.js";
import { createCategory, importCategories, listCategories } from "../src/shared/categoryService.js";
import { DEFAULT_CATEGORIES } from "../src/shared/categoryModels.js";
import {
  alice, aliceId, assertStatus, bob, bobId, foreignLedgerId, inventoryFixture, inventoryRequest,
  InventoryTestDatabase, ledgerId, otherOwnedLedgerId, outsiderId, viewerId, type Account
} from "./inventoryTestSupport.js";
import { categoryMatchRequest, categoryStreamRequest, syntheticCategoryCatalog } from "./aiCategoryTestSupport.js";
import { extractionRequest, MemoryAiQuotaStore, modelOutput, testAiConfig } from "./aiTestSupport.js";

const db = new InventoryTestDatabase();
before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());

async function fixture(privacy = false) {
  const base = await inventoryFixture(db, privacy);
  const state = {
    config: testAiConfig({ AI_ALLOWED_LEDGER_IDS: ledgerId }),
    output: undefined as unknown
  };
  const store = new MemoryAiQuotaStore();
  const reserve = createAiQuotaReservation({ store, now: base.runtime.now, pause: async () => undefined });
  const providerCalls: AiCategoryProviderInput[] = [];
  const providerConfigs: ReturnType<typeof testAiConfig>[] = [];
  const quotaCalls: AiQuotaInput[] = [];
  const dependencies: AiCategoryMatchingDependencies = {
    getConfig: base.dependencies.getConfig,
    authenticate: base.dependencies.authenticate,
    transaction: base.dependencies.transaction,
    listCategories,
    getAiConfig: () => state.config,
    reserveQuota: async (_config, input) => { quotaCalls.push(structuredClone(input)); await reserve(input); },
    match: async (config, input) => {
      providerCalls.push(structuredClone(input));
      providerConfigs.push(config);
      return state.output ?? {
        matches: input.sourceCategories.map(({ sourceId }) => ({ sourceId, categoryId: null, confidence: 0 }))
      };
    }
  };
  return { ...base, state, store, providerCalls, providerConfigs, quotaCalls, dependencies,
    handler: createAiCategoryMatchingHandler(dependencies) };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

function match(
  f: Fixture,
  options: { account?: Account | "unauthenticated"; ledger?: string; requestId?: string; body?: unknown; token?: string } = {}
) {
  return f.handler(inventoryRequest("POST", `ai/categories/match?ledgerId=${options.ledger ?? ledgerId}`, {
    account: options.account, token: options.token,
    body: options.body ?? categoryMatchRequest(options.requestId ?? randomUUID())
  }), f.context);
}

function noCatalogReads() {
  assert.equal(db.calls.some(({ text }) => /ledger_category|ledger_transaction/.test(text)), false);
}
function noPaidWork(f: Fixture) {
  assert.equal(f.providerCalls.length, 0);
  assert.equal(f.quotaCalls.length, 0);
  assert.equal(f.store.batches.length, 0);
}
function assertError(response: Awaited<ReturnType<typeof match>>, status: number, code: string) {
  assertStatus(response, status);
  assert.deepEqual(Object.keys(response.jsonBody as object).sort(), ["error", "message"]);
  assert.equal((response.jsonBody as { error: string }).error, code);
  assert.doesNotMatch(JSON.stringify(response.jsonBody), /must-not-leave|private|credentials|image extraction/i);
}

describe("AI category endpoint authorization, privacy and strict request validation", () => {
  it("authenticates and authorizes before reading a body/catalog and never trusts caller account or ledger fields", async () => {
    const f = await fixture();
    for (const account of ["unauthenticated", "outsider", "viewer"] as const) {
      const request = inventoryRequest("POST", `ai/categories/match?ledgerId=${ledgerId}`, { account });
      let reads = 0;
      Object.defineProperty(request, "body", { get() { reads++; throw new Error("must-not-read"); } });
      const response = await f.handler(request, f.context);
      assertError(response, account === "unauthenticated" ? 401 : 403, account === "unauthenticated" ? "unauthorized" : "forbidden");
      assert.equal(reads, 0);
    }
    for (const query of ["", "?ledgerId=invalid", `?ledgerId=${ledgerId}&ledgerId=${ledgerId}`,
      `?ledgerId=${ledgerId}&accountId=${bobId}`, `?ledgerId=${ledgerId}&unexpected=value`]) {
      assertError(await f.handler(inventoryRequest("POST", `ai/categories/match${query}`, {
        rawBody: "{"
      }), f.context), 400, "invalid_request");
    }
    assertError(await match(f, { ledger: foreignLedgerId }), 403, "forbidden");
    noCatalogReads();
    noPaidWork(f);
    assert.deepEqual(f.logs, []);
  });

  it("shares OWNER/EDITOR + caller account OR ledger grants, never permitting viewers or nonmembers", async () => {
    const f = await fixture();
    for (const [account, id] of [["alice", aliceId], ["bob", bobId], ["viewer", viewerId], ["outsider", outsiderId]] as const) {
      for (const [accountGrant, ledgerGrant] of [[false, false], [true, false], [false, true], [true, true]]) {
        f.state.config = testAiConfig({
          AI_ALLOWED_ACCOUNT_IDS: accountGrant ? id : "",
          AI_ALLOWED_LEDGER_IDS: ledgerGrant ? ledgerId : ""
        });
        const allowed = (account === "alice" || account === "bob") && (accountGrant || ledgerGrant);
        const beforeCalls = f.providerCalls.length;
        db.calls.length = 0;
        const response = await match(f, { account, body: allowed ? undefined : { transactions: ["must-not-leave"] } });
        assertStatus(response, allowed ? 200 : 403);
        assert.equal(f.providerCalls.length - beforeCalls, allowed ? 1 : 0);
        if (!allowed) noCatalogReads();
      }
    }
    assert.equal(f.providerCalls.length, 6);
    f.state.config = testAiConfig({ AI_ALLOWED_ACCOUNT_IDS: aliceId });
    assertStatus(await match(f, { ledger: otherOwnedLedgerId }), 200);
    assertError(await match(f, { account: "bob" }), 403, "not_granted");
    assertError(await match(f, { ledger: foreignLedgerId }), 403, "forbidden");
  });

  it("fails closed on disabled/unconfigured AI and sanitizes authentication/database exceptions", async () => {
    const f = await fixture();
    for (const [config, code] of [
      [testAiConfig({ AI_ENABLED: "false" }), "service_disabled"],
      [testAiConfig({ AI_OPENAI_ENDPOINT: "" }), "service_unconfigured"]
    ] as const) {
      f.state.config = config;
      assertError(await match(f, { body: { invalid: "must-not-leave" } }), 503, code);
    }
    f.state.config = testAiConfig({ AI_ALLOWED_LEDGER_IDS: ledgerId });
    noCatalogReads();
    noPaidWork(f);
    f.handler = createAiCategoryMatchingHandler({
      ...f.dependencies, getConfig: () => { throw new Error("private configuration"); }
    });
    assertError(await match(f), 401, "unauthorized");
    f.handler = createAiCategoryMatchingHandler({
      ...f.dependencies, transaction: async () => { throw new Error("private SQL values and credentials"); }
    });
    assertError(await match(f), 503, "ai_unavailable");
    assert.deepEqual(f.logs, [["AI category matching request failed"]]);
  });

  it("does not read/unlock income privacy or require an inventory grant", async () => {
    const f = await fixture(true);
    db.calls.length = 0;
    assertStatus(await match(f), 200);
    assertStatus(await match(f, { account: "bob", token: "ignored-legacy-display-grant" }), 200);
    assert.equal(db.calls.some(({ text }) => /user_privacy|inventory_privacy_grant/.test(text)), false);
    assert.equal((await db.database.query<{ count: number }>(
      "select count(*)::integer as count from inventory_privacy_grant"
    )).rows[0].count, 0);
    const settings = await db.database.query<{ require_for_income: boolean }>(
      "select require_for_income from user_privacy where user_id = $1", [aliceId]
    );
    assert.equal(settings.rows[0].require_for_income, true);
  });

  it("rejects transaction details/unknown fields, duplicate sources, bad types and source limits before catalog/quota", async () => {
    const f = await fixture();
    const good = categoryMatchRequest();
    const source = good.sourceCategories[0];
    for (const body of [
      { ...good, transactions: [{ amount: "must-not-leave", merchantName: "must-not-leave" }] },
      { ...good, image: "must-not-leave" },
      { ...good, ledgerId: ledgerId },
      { ...good, sourceCategories: [{ ...source, notes: "must-not-leave" }] },
      { ...good, sourceCategories: [{ ...source, type: "MIXED" }] },
      { ...good, sourceCategories: [{ ...source, sourceId: "non ASCII 中文" }] },
      { ...good, sourceCategories: [{ ...source, name: "x".repeat(101) }] },
      { ...good, sourceCategories: [] },
      { ...good, sourceCategories: [source, { ...source, name: "different" }] },
      { ...good, sourceCategories: [source, { ...source, sourceId: "unique", name: ` \t${source.name}\u3000` }] },
      { ...good, sourceCategories: Array.from({ length: 101 }, (_, index) => ({
        ...source, sourceId: `source_${index}`, name: `source ${index}`
      })) }
    ]) {
      assertError(await match(f, { body }), 400, "invalid_request");
    }
    noCatalogReads();
    noPaidWork(f);
  });

  it("rejects oversized, invalid UTF-8/JSON, compressed/invalid-type and stalled bodies without spending", async () => {
    const f = await fixture();
    for (const headers of [{}, { "content-length": "1" }, { "content-length": "65537" }]) {
      const stream = categoryStreamRequest([Buffer.alloc(65537, 32)], headers, ledgerId);
      assertError(await f.handler(stream.request, f.context), 413, "request_too_large");
      assert.equal(stream.cancelled(), true);
      assert.equal(stream.body.locked, false);
    }
    for (const [bytes, headers] of [
      [Buffer.from([0xff]), {}], [Buffer.from("{"), {}],
      [Buffer.from("{}"), { "content-type": "text/plain" }],
      [Buffer.from("{}"), { "content-encoding": "gzip" }]
    ] as const) {
      const stream = categoryStreamRequest([bytes], headers, ledgerId);
      assertError(await f.handler(stream.request, f.context), 400, "invalid_request");
    }
    f.state.config = { ...f.state.config, requestTimeoutMs: 10 };
    const stalled = categoryStreamRequest([], {}, ledgerId, () => new Promise(() => undefined));
    assertError(await f.handler(stalled.request, f.context), 400, "request_timeout");
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(stalled.cancelled(), true);
    assert.equal(stalled.body.locked, false);
    noCatalogReads();
    noPaidWork(f);
  });
});

describe("canonical full catalog and category-only model data", () => {
  it("matches custom categories from the complete default/custom/legacy catalog and returns exact current metadata", async () => {
    const f = await fixture();
    const expense = (await db.transaction((client) => createCategory(client, alice, {
      name: "家用电器", type: "EXPENSE", icon: "home", color: "#112233", sortOrder: 99
    }, ledgerId))).category;
    const income = (await db.transaction((client) => createCategory(client, alice, {
      name: "稿费", type: "INCOME", icon: "edit", color: "#223344", sortOrder: 101
    }, ledgerId))).category;
    const foreign = (await db.transaction((client) => createCategory(client, bob, {
      name: "foreign-only-category", type: "EXPENSE", icon: "tag", color: "#334455", sortOrder: 100
    }, foreignLedgerId))).category;
    const legacyPayload = {
      categoryName: "旧标签", type: "EXPENSE", categoryIcon: "tag", categoryColor: "#445566",
      amount: "31415.92", merchantName: "must-not-leave-merchant", description: "must-not-leave-description",
      date: "2026-01-01", filename: "must-not-leave.csv"
    };
    await db.database.query(
      "insert into ledger_transaction (owner_id, ledger_id, sync_id, payload) values ($1, $1, $2, $3::jsonb)",
      [aliceId, randomUUID(), JSON.stringify(legacyPayload)]
    );
    const body = categoryMatchRequest();
    f.state.output = {
      matches: [
        { sourceId: body.sourceCategories[1].sourceId, categoryId: income.id, confidence: 0.8 },
        { sourceId: body.sourceCategories[0].sourceId, categoryId: expense.id, confidence: 0.99 }
      ]
    };
    db.calls.length = 0;
    const response = await match(f, { body });
    assertStatus(response, 200);
    const output = response.jsonBody as AiCategoryMatchResponse;
    assert.deepEqual(Object.keys(output).sort(), ["catalog", "ledgerId", "matches", "requestId", "source"]);
    assert.equal(output.requestId, body.requestId);
    assert.equal(output.ledgerId, ledgerId);
    assert.equal(output.source, "AZURE_OPENAI");
    assert.deepEqual(output.matches, [
      { sourceId: body.sourceCategories[0].sourceId, categoryId: expense.id, confidence: 0.99 },
      { sourceId: body.sourceCategories[1].sourceId, categoryId: income.id, confidence: 0.8 }
    ]);
    assert.equal(output.catalog.length, DEFAULT_CATEGORIES.length + 3);
    assert.ok(output.catalog.some(({ name, isSystem }) => name === "旧标签" && !isSystem));
    assert.equal(output.catalog.some(({ id }) => id === foreign.id), false);
    for (const category of output.catalog) {
      assert.deepEqual(Object.keys(category).sort(), ["color", "icon", "id", "isSystem", "name", "sortOrder", "type"]);
    }
    assert.deepEqual(f.providerCalls[0], {
      sourceCategories: body.sourceCategories,
      catalog: output.catalog.map(({ id, name, type, isSystem }) => ({ id, name, type, isSystem }))
    });
    assert.doesNotMatch(JSON.stringify(f.providerCalls), /must-not-leave|31415\.92|2026-01-01|filename|description|image|foreign-only-category/);
    assert.equal(JSON.stringify(f.providerCalls).includes(aliceId), false);
    assert.equal(JSON.stringify(f.providerCalls).includes(bobId), false);
    assert.equal(JSON.stringify(f.providerCalls).includes(body.requestId), false);
    assert.equal(db.calls.some(({ text }) => /^(insert into|update|delete from) (ledger_transaction|inventory_entry|user_privacy)/.test(text)), false);
    assert.deepEqual((await db.database.query<{ payload: object }>("select payload from ledger_transaction")).rows.map(({ payload }) => payload), [legacyPayload]);
    assert.deepEqual(output.catalog, (await db.transaction((client) => listCategories(client, alice, ledgerId))).categories);
    assert.doesNotMatch(JSON.stringify([...f.store.rows.values()]), /家电|家用电器|稿酬|稿费|旧标签|must-not-leave|31415\.92/);
    assert.deepEqual(f.logs, []);
  });

  it("supports 500 canonical entries, not the photo endpoint's 200-entry cap or just system defaults", async () => {
    const f = await fixture();
    await db.transaction((client) => importCategories(client, alice, Array.from({ length: 484 }, (_, index) => ({
      name: `custom ${index}`, type: "EXPENSE", icon: "tag", color: "#112233", sortOrder: 1000 + index
    })), ledgerId));
    const response = await match(f);
    assertStatus(response, 200);
    assert.equal((response.jsonBody as AiCategoryMatchResponse).catalog.length, 500);
    assert.equal(f.providerCalls[0].catalog.length, 500);
    assert.equal(f.providerCalls[0].catalog.filter(({ isSystem }) => !isSystem).length, 484);
  });

  it("fails explicitly before quota if the complete catalog count or serialized model data is too large", async () => {
    const f = await fixture();
    for (const [count, name, status, code] of [
      [501, "category", 503, "category_limit_exceeded"],
      [300, "类".repeat(100), 413, "category_payload_too_large"]
    ] as const) {
      f.handler = createAiCategoryMatchingHandler({
        ...f.dependencies, listCategories: async () => ({
          categories: Array.from({ length: count }, (_, index) => ({ ...syntheticCategoryCatalog[0], id: index + 1, name }))
        })
      });
      assertError(await match(f), status, code);
    }
    noPaidWork(f);
  });

  it("rejects foreign/fabricated/wrong-type IDs, omitted/duplicate/extra sources and invalid confidence at the HTTP boundary", async () => {
    const f = await fixture();
    const body = categoryMatchRequest();
    const catalog = (await db.transaction((client) => listCategories(client, alice, ledgerId))).categories;
    const expense = catalog.find(({ type }) => type === "EXPENSE")!;
    const income = catalog.find(({ type }) => type === "INCOME")!;
    const foreign = (await db.transaction((client) => listCategories(client, bob, foreignLedgerId))).categories[0];
    const matches = [
      { sourceId: body.sourceCategories[0].sourceId, categoryId: expense.id, confidence: 0.79 },
      { sourceId: body.sourceCategories[1].sourceId, categoryId: null, confidence: 1 }
    ];
    f.state.output = { matches };
    const low = await match(f);
    assertStatus(low, 200);
    assert.deepEqual((low.jsonBody as AiCategoryMatchResponse).matches, [{ ...matches[0], categoryId: null }, matches[1]]);
    for (const output of [
      { matches: [{ ...matches[0], categoryId: foreign.id }, matches[1]] },
      { matches: [{ ...matches[0], categoryId: 999999 }, matches[1]] },
      { matches: [{ ...matches[0], categoryId: income.id }, matches[1]] },
      { matches: [{ ...matches[0], confidence: NaN }, matches[1]] },
      { matches: [{ ...matches[0], confidence: 2 }, matches[1]] },
      { matches: [matches[0]] }, { matches: [matches[0], matches[0]] },
      { matches: [...matches, { ...matches[0], sourceId: "extra" }] },
      { matches: [{ ...matches[0], sourceId: "unknown" }, matches[1]] },
      { matches, extra: "must-not-leave" }
    ]) {
      f.state.output = output;
      assertError(await match(f), 422, "category_matching_unreadable");
    }
    assert.equal(f.providerCalls.length, 11);
    assert.equal(f.quotaCalls.length, 11);
    assert.equal((await db.transaction((client) => listCategories(client, alice, ledgerId))).categories.length, catalog.length);
  });
});

describe("shared durable quota, failure accounting and no paid retry", () => {
  it("preserves 429 Retry-After, shares limits and fails closed when quota storage is unavailable", async () => {
    const f = await fixture();
    f.state.config = testAiConfig({ AI_ALLOWED_LEDGER_IDS: ledgerId, AI_PER_ACCOUNT_DAILY: "1" });
    assertStatus(await match(f), 200);
    const limited = await match(f);
    assertError(limited, 429, "daily_limit_reached");
    assert.equal(Number(new Headers(limited.headers).get("retry-after")), 16 * 60 * 60);
    assert.equal(f.providerCalls.length, 1);
    f.state.config = testAiConfig({ AI_ALLOWED_LEDGER_IDS: ledgerId });
    f.store.beforeCommit = () => { throw new Error("private quota storage details"); };
    assertError(await match(f), 503, "quota_unavailable");
    assert.equal(f.providerCalls.length, 1);
    assert.deepEqual(f.logs, []);
  });

  it("uses the same photo tombstones across endpoints, ledgers and UTC days", async () => {
    const f = await fixture();
    f.state.config = testAiConfig({ AI_ALLOWED_ACCOUNT_IDS: aliceId });
    let photoCalls = 0;
    const photo = createAiHandlers({
      ...f.dependencies,
      extract: async () => { photoCalls++; return modelOutput(); },
      createId: randomUUID
    });
    const firstId = randomUUID();
    assertStatus(await match(f, { requestId: firstId }), 200);
    assertError(await photo.aiExtract(inventoryRequest("POST", `ai/ocr/extract?ledgerId=${ledgerId}`, {
      body: extractionRequest(firstId)
    }), f.context), 409, "request_already_submitted");
    assert.equal(photoCalls, 0);
    const photoId = randomUUID();
    assertStatus(await photo.aiExtract(inventoryRequest("POST", `ai/ocr/extract?ledgerId=${ledgerId}`, {
      body: extractionRequest(photoId)
    }), f.context), 200);
    assertError(await match(f, { requestId: photoId }), 409, "request_already_submitted");
    f.clock.now += 86_400_000;
    assertError(await match(f, { requestId: firstId, ledger: otherOwnedLedgerId }), 409, "request_already_submitted");
    assert.equal(f.providerCalls.length, 1);
    assert.equal(photoCalls, 1);
    assert.equal(f.store.batches.length, 2);
    assert.equal([...f.store.rows.values()].find(({ rowKey }) => rowKey.endsWith(":global"))?.count, 2);
  });

  it("counts malformed/provider-failed attempts once and never automatically retries or refunds", async () => {
    const f = await fixture();
    const invalidId = randomUUID();
    f.state.output = { matches: [] };
    assertError(await match(f, { requestId: invalidId }), 422, "category_matching_unreadable");
    assertError(await match(f, { requestId: invalidId }), 409, "request_already_submitted");
    assert.equal(f.providerCalls.length, 1);
    const failedId = randomUUID();
    f.handler = createAiCategoryMatchingHandler({
      ...f.dependencies, match: async (config, input) => {
        await f.dependencies.match(config, input);
        throw new Error("private provider output and credentials");
      }
    });
    assertError(await match(f, { requestId: failedId }), 503, "ai_unavailable");
    assertError(await match(f, { requestId: failedId }), 409, "request_already_submitted");
    assert.equal(f.providerCalls.length, 2);
    assert.equal(f.store.batches.length, 2);
    assert.equal([...f.store.rows.values()].find(({ rowKey }) => rowKey.endsWith(":global"))?.count, 2);
    assert.deepEqual(f.logs, [["AI category matching request failed"]]);
  });
});

const accessChanges = ["viewer", "nonmember", "deleted", "ledger-grant", "account-grant", "disabled", "unconfigured", "account"] as const;
type AccessChange = typeof accessChanges[number];
function changeError(change: AccessChange) {
  return change === "disabled" ? [503, "service_disabled"] as const
    : change === "unconfigured" ? [503, "service_unconfigured"] as const
      : change.endsWith("grant") ? [403, "not_granted"] as const : [403, "forbidden"] as const;
}
async function changeAccess(f: Fixture, change: AccessChange, client?: PoolClient) {
  const query = (sql: string, values: unknown[]) => client ? client.query(sql, values) : db.database.query(sql, values);
  if (change === "viewer") await query("update ledger_member set role = 'VIEWER' where member_id = $1", [bobId]);
  if (change === "nonmember") await query("delete from ledger_member where member_id = $1", [bobId]);
  if (change === "deleted") await query("update family_ledger set deleted_at = now() where id = $1", [ledgerId]);
  if (change.endsWith("grant")) f.state.config = testAiConfig();
  if (change === "disabled") f.state.config = { ...f.state.config, enabled: false };
  if (change === "unconfigured") f.state.config = { ...f.state.config, configured: false };
  if (change === "account") {
    await query("delete from auth_principal where user_id = $1", [aliceId]);
    await query("update auth_principal set user_id = $1 where issuer = $2 and subject = $3",
      [aliceId, bob.issuer, bob.subject]);
  }
}
function accountGrant(f: Fixture, change: AccessChange) {
  if (change === "account-grant") f.state.config = testAiConfig({ AI_ALLOWED_ACCOUNT_IDS: bobId });
}

describe("live authorization/configuration across asynchronous boundaries", () => {
  it("rechecks role, membership, ledger, both grant paths and account identity after the bounded upload, before any spend", async () => {
    for (const change of accessChanges) {
      await db.reset();
      const f = await fixture();
      accountGrant(f, change);
      const request = categoryStreamRequest([Buffer.from(JSON.stringify(categoryMatchRequest()))],
        { authorization: "Bearer bob" }, ledgerId, () => changeAccess(f, change));
      assertError(await f.handler(request.request, f.context), ...changeError(change));
      noCatalogReads();
      noPaidWork(f);
    }
  });

  it("rechecks after reservation and never sends category data when access/config was revoked during quota work", async () => {
    for (const change of accessChanges) {
      await db.reset();
      const f = await fixture();
      accountGrant(f, change);
      f.handler = createAiCategoryMatchingHandler({
        ...f.dependencies, reserveQuota: async (config, input) => {
          await f.dependencies.reserveQuota(config, input);
          await changeAccess(f, change);
        }
      });
      assertError(await match(f, { account: "bob" }), ...changeError(change));
      assert.equal(f.quotaCalls.length, 1);
      assert.equal(f.store.batches.length, 1);
      assert.equal(f.providerCalls.length, 0);
    }
  });

  it("never releases model results after role/member/ledger/account/grant/config changes during inference", async () => {
    for (const change of accessChanges) {
      await db.reset();
      const f = await fixture();
      accountGrant(f, change);
      f.handler = createAiCategoryMatchingHandler({
        ...f.dependencies, match: async (config, input) => {
          const result = await f.dependencies.match(config, input);
          await changeAccess(f, change);
          return result;
        }
      });
      assertError(await match(f, { account: "bob" }), ...changeError(change));
      assert.equal(f.providerCalls.length, 1);
      assert.equal(f.quotaCalls.length, 1);
      assert.deepEqual(f.logs, []);
    }
  });

  it("rechecks permissions/config after each awaited catalog lookup, including the final response lookup", async () => {
    for (const catalogCall of [1, 2, 3]) {
      for (const change of ["viewer", "ledger-grant"] as const) {
        await db.reset();
        const f = await fixture();
        let reads = 0;
        f.handler = createAiCategoryMatchingHandler({
          ...f.dependencies, listCategories: async (client, identity, selected) => {
            const result = await listCategories(client, identity, selected);
            if (++reads === catalogCall) await changeAccess(f, change, client);
            return result;
          }
        });
        assertError(await match(f, { account: "bob" }), ...changeError(change));
        assert.equal(f.quotaCalls.length, catalogCall === 1 ? 0 : 1);
        assert.equal(f.providerCalls.length, catalogCall === 3 ? 1 : 0);
      }
    }
  });

  it("rechecks the latest configuration after transaction completion and uses fresh model limits", async () => {
    for (const transactionCall of [2, 3, 4]) {
      await db.reset();
      const f = await fixture();
      let transactions = 0;
      f.handler = createAiCategoryMatchingHandler({
        ...f.dependencies, transaction: async (config, operation) => {
          const result = await f.dependencies.transaction(config, operation);
          if (++transactions === transactionCall) f.state.config = testAiConfig();
          return result;
        }
      });
      assertError(await match(f), 403, "not_granted");
      assert.equal(f.quotaCalls.length, transactionCall === 2 ? 0 : 1);
      assert.equal(f.providerCalls.length, transactionCall === 4 ? 1 : 0);
    }
    await db.reset();
    const f = await fixture();
    f.handler = createAiCategoryMatchingHandler({
      ...f.dependencies, reserveQuota: async (config, input) => {
        await f.dependencies.reserveQuota(config, input);
        f.state.config = { ...f.state.config, outputTokens: 1234, modelTimeoutMs: 5678, maxResponseBytes: 16384 };
      }
    });
    assertStatus(await match(f), 200);
    assert.equal(f.providerConfigs[0].outputTokens, 1234);
    assert.equal(f.providerConfigs[0].modelTimeoutMs, 5678);
    assert.equal(f.providerConfigs[0].maxResponseBytes, 16384);
  });

  it("reauthenticates the same issuer/subject after upload, quota and model work, not just a valid new identity", async () => {
    for (const call of [2, 3, 4]) {
      for (const change of ["expired", "issuer", "subject"]) {
        await db.reset();
        const f = await fixture();
        let calls = 0;
        f.handler = createAiCategoryMatchingHandler({
          ...f.dependencies, authenticate: async (...args) => {
            const identity = await f.dependencies.authenticate(...args);
            if (++calls !== call) return identity;
            if (change === "expired") throw new Error("private expired token");
            return { ...identity, [change]: "must-not-leave-changed-identity" };
          }
        });
        assertError(await match(f), 401, "unauthorized");
        assert.equal(f.quotaCalls.length, call === 2 ? 0 : 1);
        assert.equal(f.providerCalls.length, call === 4 ? 1 : 0);
        assert.deepEqual(f.logs, []);
      }
    }
  });
});

describe("catalog semantic stability without stale or automatically retried results", () => {
  it("rejects additions/removals/renames/retyping/ID/system changes during quota or model work", async () => {
    for (const phase of ["quota", "model"]) {
      for (const change of ["add", "remove", "name", "type", "id", "isSystem"]) {
        await db.reset();
        const f = await fixture();
        const category = (await db.transaction((client) => createCategory(client, alice, {
          name: "custom-original", type: "EXPENSE", icon: "tag", color: "#112233", sortOrder: 100
        }, ledgerId))).category;
        const mutate = async () => {
          if (change === "add") await db.database.query(
            "insert into ledger_category (ledger_id, name, type, icon, color) values ($1, 'external-addition', 'EXPENSE', 'tag', '#223344')",
            [ledgerId]
          );
          if (change === "remove") await db.database.query("delete from ledger_category where id = $1", [category.id]);
          if (change === "name") await db.database.query("update ledger_category set name = 'external-rename' where id = $1", [category.id]);
          if (change === "type") await db.database.query("update ledger_category set type = 'INCOME' where id = $1", [category.id]);
          if (change === "id") await db.database.query("update ledger_category set id = DEFAULT where id = $1", [category.id]);
          if (change === "isSystem") await db.database.query("update ledger_category set is_system = true where id = $1", [category.id]);
        };
        f.handler = createAiCategoryMatchingHandler({
          ...f.dependencies,
          reserveQuota: async (config, input) => {
            await f.dependencies.reserveQuota(config, input);
            if (phase === "quota") await mutate();
          },
          match: async (config, input) => {
            const result = await f.dependencies.match(config, input);
            if (phase === "model") await mutate();
            return result;
          }
        });
        const requestId = randomUUID();
        assertError(await match(f, { requestId }), 409, "category_catalog_changed");
        assert.equal(f.providerCalls.length, phase === "model" ? 1 : 0);
        assert.equal(f.quotaCalls.length, 1);
        assert.equal(f.store.batches.length, 1);
        assertError(await match(f, { requestId }), 409, "request_already_submitted");
        assert.equal(f.providerCalls.length, phase === "model" ? 1 : 0);
      }
    }
  });

  it("returns post-revalidation icon/color/sort metadata, allowing catalog reordering but not semantic changes", async () => {
    const f = await fixture();
    const category = (await db.transaction((client) => createCategory(client, alice, {
      name: "家用电器", type: "EXPENSE", icon: "old", color: "#112233", sortOrder: 100
    }, ledgerId))).category;
    const body = categoryMatchRequest();
    f.state.output = {
      matches: [
        { sourceId: body.sourceCategories[0].sourceId, categoryId: category.id, confidence: 0.99 },
        { sourceId: body.sourceCategories[1].sourceId, categoryId: null, confidence: 0 }
      ]
    };
    f.handler = createAiCategoryMatchingHandler({
      ...f.dependencies, match: async (config, input) => {
        const result = await f.dependencies.match(config, input);
        await db.database.query("update ledger_category set icon = 'new', color = '#445566', sort_order = 0 where id = $1", [category.id]);
        return result;
      }
    });
    const response = await match(f, { body });
    assertStatus(response, 200);
    const result = response.jsonBody as AiCategoryMatchResponse;
    assert.equal(result.matches[0].categoryId, category.id);
    assert.deepEqual(result.catalog.find(({ id }) => id === category.id), {
      ...category, icon: "new", color: "#445566", sortOrder: 0
    });
    assert.deepEqual(result.catalog, (await db.transaction((client) => listCategories(client, alice, ledgerId))).categories);
    assert.equal(f.providerCalls.length, 1);
  });
});
