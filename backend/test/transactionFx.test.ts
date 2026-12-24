import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { createTransactionFxHandler } from "../src/functions/transactionFx.js";
import { createDatedFxService } from "../src/shared/inventoryFx.js";
import { InventoryError } from "../src/shared/inventoryErrors.js";
import { parseTransactionRates } from "../../web/src/transactionCurrency.js";
import { assertStatus, foreignLedgerId, inventoryFixture, inventoryRequest, InventoryTestDatabase, ledgerId, viewerId } from "./inventoryTestSupport.js";

const db = new InventoryTestDatabase();
before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());
const quote = { base: "CNY" as const, source: "Synthetic FX", requestedDate: "2026-10-16", date: "2026-10-15", rates: { CNY: "1", HKD: "2", USD: "0.5" } };

describe("normal ledger-authorized daily FX", () => {
  it("uses exact requested days, coalesces future-day provider calls, and never sends private data upstream", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const service = createDatedFxService({
      now: () => Date.parse("2026-10-16T08:00:00Z"),
      fetch: async (url, init) => {
        calls.push({ url: String(url), init });
        return Response.json({ base: "CNY", date: String(url).match(/\d{4}-\d{2}-\d{2}/)![0], rates: { HKD: 2, USD: 0.5 } });
      }
    });
    const historical = await service("2026-09-12");
    assert.equal(historical.requestedDate, "2026-09-12");
    assert.equal(calls[0].url, "https://api.frankfurter.dev/v1/2026-09-12?base=CNY&symbols=HKD,USD");
    const [first, second] = await Promise.all([service("2026-12-01"), service("2027-01-01")]);
    assert.equal(calls.length, 2);
    assert.equal(first.requestedDate, "2026-12-01");
    assert.equal(second.requestedDate, "2027-01-01");
    assert.equal(first.date, "2026-10-16");
    assert.equal(parseTransactionRates(first, "2026-12-01").date, "2026-10-16");
    for (const call of calls) {
      assert.deepEqual(call.init?.headers, { Accept: "application/json" });
      assert.equal(call.init?.body, undefined);
    }
    for (const date of ["2026-02-30", "2026-10", "2026-10-16?token=x", "2201-01-01"]) await assert.rejects(() => service(date));
  });

  it("works for owners and viewers without inventory privacy configuration or an inventory grant", async () => {
    const f = await inventoryFixture(db, false);
    let calls = 0;
    const handler = createTransactionFxHandler({
      authenticate: (request) => f.dependencies.authenticate(request.headers.get("authorization"), f.dependencies.getConfig()),
      transaction: (operation) => db.transaction(operation),
      getRates: async (date) => { calls++; assert.equal(date, "2026-10-16"); return quote; }
    });
    for (const account of ["alice", "viewer"] as const) {
      const response = await handler(inventoryRequest("GET", `transactions/fx?ledgerId=${ledgerId}&date=2026-10-16`, { account }), f.context);
      assertStatus(response, 200);
      assert.deepEqual(parseTransactionRates(response.jsonBody, "2026-10-16"), quote);
    }
    assert.equal(calls, 2);
    assert.equal((await db.database.query("select count(*)::int as count from user_privacy")).rows[0].count, 0);
    assertStatus(await handler(inventoryRequest("GET", `transactions/fx?ledgerId=${foreignLedgerId}&date=2026-10-16`), f.context), 403);
    assertStatus(await handler(inventoryRequest("GET", `transactions/fx?ledgerId=${ledgerId}&date=2026-10-16`, { account: "unauthenticated" }), f.context), 401);
    for (const query of ["date=2026-02-30", "date=2026-10-16&date=2026-10-15", "date=2026-10-16&amount=100"]) {
      assertStatus(await handler(inventoryRequest("GET", `transactions/fx?ledgerId=${ledgerId}&${query}`), f.context), 400);
    }
    assert.equal(calls, 2);
  });

  it("rechecks ledger access after a quote and exposes upstream failure without a 1:1 fallback", async () => {
    const f = await inventoryFixture(db, false);
    const handler = createTransactionFxHandler({
      authenticate: (request) => f.dependencies.authenticate(request.headers.get("authorization"), f.dependencies.getConfig()),
      transaction: (operation) => db.transaction(operation),
      getRates: async () => {
        await db.database.query("delete from ledger_member where ledger_id = $1 and member_id = $2", [ledgerId, viewerId]);
        return quote;
      }
    });
    assertStatus(await handler(inventoryRequest("GET", `transactions/fx?ledgerId=${ledgerId}&date=2026-10-16`, { account: "viewer" }), f.context), 403);
    const failing = createTransactionFxHandler({
      authenticate: (request) => f.dependencies.authenticate(request.headers.get("authorization"), f.dependencies.getConfig()),
      transaction: (operation) => db.transaction(operation),
      getRates: async () => { throw new InventoryError(503, "fx_unavailable", "Synthetic provider failure"); }
    });
    const response = await failing(inventoryRequest("GET", `transactions/fx?ledgerId=${ledgerId}&date=2026-10-16`), f.context);
    assertStatus(response, 503);
    assert.equal(response.jsonBody.error, "fx_unavailable");
    assert.equal(response.jsonBody.rates, undefined);
  });
});
