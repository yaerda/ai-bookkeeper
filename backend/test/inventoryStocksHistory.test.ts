import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { inventoryGrantDurationMs } from "../src/shared/inventoryPrivacy.js";
import {
  aliceId, assertStatus, basicDraft, bobId, entryId, foreignLedgerId, inventoryFixture,
  inventoryRequest, InventoryTestDatabase, ledgerId, secondEntryId, type Account
} from "./inventoryTestSupport.js";
import { parseInventoryHistory, parseInventoryEntry, parseStockQuote } from "../../web/src/inventory/validation.js";
import { convertInventoryMinor, inventoryMinorUnits } from "../../web/src/inventory/money.js";

const db = new InventoryTestDatabase();
before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());
type Fixture = Awaited<ReturnType<typeof inventoryFixture>>;
const thirdId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const fourthId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const stock = { ...basicDraft, channelType: "BROKER", assetClass: "INVESTMENT", currency: "USD",
  balance: "999.00", position: { market: "US", symbol: "AAPL", shares: "2.5" } };

function write(f: Fixture, token: string, body: Record<string, unknown>, id = entryId, account: Account = "alice") {
  return f.handlers.inventoryEntryWrite(inventoryRequest("PUT", `inventory/entries/${id}?ledgerId=${ledgerId}`, {
    token, id, account, body
  }), f.context);
}
function confirm(f: Fixture, token: string, month: string, expectedRevision: number, id = entryId, account: Account = "alice") {
  return f.handlers.inventoryEntryConfirm(inventoryRequest("POST", `inventory/entries/${id}/confirm?ledgerId=${ledgerId}`, {
    token, id, account, body: { month, expectedRevision }
  }), f.context);
}
function read(f: Fixture, token: string, month: string) {
  return f.handlers.inventoryGet(inventoryRequest("GET", `inventory?ledgerId=${ledgerId}&month=${month}`, { token }), f.context);
}
function history(f: Fixture, token: string, month: string, account: Account = "alice", ledger = ledgerId) {
  return f.handlers.inventoryHistory(inventoryRequest("GET", `inventory/history?ledgerId=${ledger}&month=${month}&groupBy=CHANNEL`, { token, account }), f.context);
}
function remove(f: Fixture, token: string, id: string, month: string, expectedRevision: number) {
  return f.handlers.inventoryEntryWrite(inventoryRequest("DELETE", `inventory/entries/${id}?ledgerId=${ledgerId}`, {
    token, id, body: { month, expectedRevision }
  }), f.context);
}

describe("protected server-valued broker positions", () => {
  it("normalizes quoted instruments, enforces roles and sends only public market/symbol/month to the provider", async () => {
    const f = await inventoryFixture(db);
    const owner = await f.unlock();
    const viewer = await f.unlock("viewer");
    const quote = (token: string, account: Account = "alice", ledger = ledgerId) => f.handlers.inventoryStockQuote(inventoryRequest(
      "GET", `inventory/stock-quote?ledgerId=${ledger}&month=2026-09&market=HK&symbol=700`, { token, account }
    ), f.context);
    assertStatus(await quote("x".repeat(43)), 423);
    assertStatus(await quote(owner, "alice", foreignLedgerId), 403);
    assert.equal(f.stockCalls.length, 0);
    const response = await quote(viewer, "viewer");
    assertStatus(response, 200);
    assert.equal(parseStockQuote(response.jsonBody, { market: "HK", symbol: "700", month: "2026-09" }).symbol, "00700");
    assert.deepEqual(f.stockCalls, [{ market: "HK", symbol: "00700", month: "2026-09" }]);
    assertStatus(await write(f, viewer, { ...stock, month: "2026-09", expectedRevision: 0 }, entryId, "viewer"), 403);
    assert.equal(f.stockCalls.length, 1);
    for (const bad of [
      { currency: "CNY" }, { channelType: "BANK" }, { assetClass: "DEPOSIT" },
      { position: { ...stock.position, quote: { unitPrice: "1" } } },
      { position: { ...stock.position, shares: 2.5 } }
    ]) assertStatus(await write(f, owner, { ...stock, ...bad, month: "2026-09", expectedRevision: 0 }), 400);
    const saved = await write(f, owner, { ...stock, month: "2026-09", expectedRevision: 0 });
    assertStatus(saved, 200);
    const entry = parseInventoryEntry(saved.jsonBody.entry, "2026-09");
    assert.equal(entry.balance, "250.63");
    assert.equal(entry.position?.quote.unitPrice, "100.25");
    assert.deepEqual(Object.keys(f.stockCalls.at(-1)!).sort(), ["market", "month", "symbol"]);
  });

  it("keeps legacy/manual clients compatible but never silently clears a stock row when position is omitted", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const { position: _position, ...legacy } = basicDraft;
    const manual = await write(f, token, { ...legacy, channelType: "BROKER", month: "2026-09", expectedRevision: 0 });
    assertStatus(manual, 200);
    assert.equal(manual.jsonBody.entry.position, null);
    const saved = await write(f, token, { ...stock, month: "2026-09", expectedRevision: manual.jsonBody.entry.revision });
    assertStatus(saved, 200);
    const staleClient = await write(f, token, { ...legacy, month: "2026-09", expectedRevision: saved.jsonBody.entry.revision });
    assertStatus(staleClient, 409);
    assert.equal(staleClient.jsonBody.error, "client_refresh_required");
    assert.equal(f.stockCalls.length, 1);
    const manualAgain = await write(f, token, {
      ...basicDraft, channelType: "BROKER", currency: "HKD", balance: "123.45",
      month: "2026-09", expectedRevision: saved.jsonBody.entry.revision, position: null
    });
    assertStatus(manualAgain, 200);
    assert.equal(manualAgain.jsonBody.entry.position, null);
    assert.equal(manualAgain.jsonBody.entry.balance, "123.45");
    assert.equal(manualAgain.jsonBody.entry.currency, "HKD");
    assert.equal((await db.database.query("select stock_market, stock_unit_price from inventory_entry")).rows[0].stock_market, null);
  });

  it("fetches outside database locks and rechecks expiry and revisions before the atomic snapshot write", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const original = f.dependencies.getStockQuote;
    f.dependencies.getStockQuote = async (request) => {
      assert.equal(db.outcomes.at(-1), "commit");
      const quote = await original(request);
      f.clock.now += inventoryGrantDurationMs;
      return quote;
    };
    assertStatus(await write(f, token, { ...stock, month: "2026-09", expectedRevision: 0 }), 423);
    assert.equal((await db.database.query("select * from inventory_entry")).rows.length, 0);
    const renewed = await f.unlock();
    f.dependencies.getStockQuote = async (request) => {
      const winner = await write(f, renewed, { ...basicDraft, month: "2026-09", expectedRevision: 0, balance: "500.00" });
      assertStatus(winner, 200);
      return original(request);
    };
    assertStatus(await write(f, renewed, { ...stock, month: "2026-09", expectedRevision: 0 }), 409);
    assert.equal((await read(f, renewed, "2026-09")).jsonBody.entries[0].balance, "500.00");
  });

  it("rejects wrong returned instruments and price work that completes after quote-read authorization expires", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const original = f.dependencies.getStockQuote;
    f.dependencies.getStockQuote = async (request) => ({ ...await original(request), symbol: "MSFT" });
    assertStatus(await write(f, token, { ...stock, month: "2026-09", expectedRevision: 0 }), 503);
    assert.equal((await db.database.query("select * from inventory_entry")).rows.length, 0);
    f.dependencies.getStockQuote = async (request) => {
      const quote = await original(request);
      f.clock.now += inventoryGrantDurationMs;
      return quote;
    };
    assertStatus(await f.handlers.inventoryStockQuote(inventoryRequest(
      "GET", `inventory/stock-quote?ledgerId=${ledgerId}&month=2026-09&market=US&symbol=AAPL`, { token }
    ), f.context), 423);
    assert.deepEqual(f.logs, []);
  });
});

describe("explicit confirmation never reprices monthly history", () => {
  it("carries and confirms the old stock price, value and every provenance field without a provider call", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const initial = await write(f, token, { ...stock, month: "2026-05", expectedRevision: 0 });
    assertStatus(initial, 200);
    const original = initial.jsonBody.entry;
    assert.equal(original.position.quote.kind, "MONTH_END");
    assert.equal(f.stockCalls.length, 1);
    const beforeRows = (await db.database.query("select count(*)::int as count from inventory_entry")).rows[0].count;
    const june = await read(f, token, "2026-06");
    assertStatus(june, 200);
    assert.deepEqual(june.jsonBody.entries[0], { ...original, month: "2026-06", carried: true });
    assert.equal((await db.database.query("select count(*)::int as count from inventory_entry")).rows[0].count, beforeRows);
    f.dependencies.getStockQuote = async () => { throw new Error("Confirm must never contact a price provider"); };
    const confirmed = await confirm(f, token, "2026-06", original.revision);
    assertStatus(confirmed, 200);
    const entry = parseInventoryEntry(confirmed.jsonBody.entry, "2026-06");
    assert.equal(entry.sourceMonth, "2026-06");
    assert.equal(entry.carried, false);
    assert.ok(entry.revision > original.revision);
    assert.equal(entry.balance, original.balance);
    assert.deepEqual(entry.position, original.position);
    assert.equal(entry.position?.quote.month, "2026-05");
    assert.deepEqual((await read(f, token, "2026-05")).jsonBody.entries[0], original);
    assert.equal((await read(f, token, "2026-07")).jsonBody.entries[0].sourceMonth, "2026-06");
    assertStatus(await confirm(f, token, "2026-06", original.revision), 409);
    assert.equal(f.stockCalls.length, 1);
  });

  it("keeps past confirmations fixed when later explicit stock updates use new prices", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const may = await write(f, token, { ...stock, month: "2026-05", expectedRevision: 0 });
    assertStatus(may, 200);
    const june = await confirm(f, token, "2026-06", may.jsonBody.entry.revision);
    assertStatus(june, 200);
    const provider = f.dependencies.getStockQuote;
    f.dependencies.getStockQuote = async (request) => ({ ...await provider(request), unitPrice: "200.5" });
    const july = await write(f, token, { ...stock, month: "2026-07", expectedRevision: june.jsonBody.entry.revision });
    assertStatus(july, 200);
    assert.equal(july.jsonBody.entry.balance, "501.25");
    assert.deepEqual((await read(f, token, "2026-05")).jsonBody.entries[0], may.jsonBody.entry);
    assert.deepEqual((await read(f, token, "2026-06")).jsonBody.entries[0], june.jsonBody.entry);
    const result = await history(f, token, "2026-08");
    assertStatus(result, 200);
    const totals = result.jsonBody.points.filter((point: { month: string }) => point.month >= "2026-05")
      .map((point: { groups: Array<{ total: string }> }) => point.groups[0].total);
    assert.deepEqual(totals, ["250.63", "250.63", "501.25", "501.25"]);
  });

  it("allows unchanged archived references, keeps tombstones, and denies viewer confirmations", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const profile = await f.handlers.inventoryPeopleCreate(inventoryRequest(
      "POST", `inventory/people?ledgerId=${ledgerId}`, { token, body: { name: "Historical relative" } }
    ), f.context);
    assertStatus(profile, 200);
    const personId = profile.jsonBody.person.id;
    const saved = await write(f, token, { ...stock, personId, month: "2026-05", expectedRevision: 0 });
    assertStatus(saved, 200);
    await db.database.query("update inventory_person set active = false where ledger_id = $1", [ledgerId]);
    const viewer = await f.unlock("viewer");
    assertStatus(await confirm(f, viewer, "2026-06", saved.jsonBody.entry.revision, entryId, "viewer"), 403);
    const confirmed = await confirm(f, token, "2026-06", saved.jsonBody.entry.revision);
    assertStatus(confirmed, 200);
    assert.equal(confirmed.jsonBody.entry.personId, personId);
    assertStatus(await remove(f, token, entryId, "2026-07", confirmed.jsonBody.entry.revision), 200);
    assert.deepEqual((await read(f, token, "2026-08")).jsonBody.entries, []);
    assertStatus(await confirm(f, token, "2026-08", confirmed.jsonBody.entry.revision), 409);
    assert.equal((await read(f, token, "2026-05")).jsonBody.entries[0].balance, "250.63");
  });
});

describe("read-only chronological monthly history", () => {
  it("returns per-entry native values for exact Web FX parity, retaining zeros but excluding nulls and tombstones", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const draft = { ...basicDraft, currency: "USD", month: "2026-01", expectedRevision: 0 };
    const a = await write(f, token, { ...draft, balance: "0.01" });
    const b = await write(f, token, { ...draft, balance: "0.01" }, secondEntryId);
    const zero = await write(f, token, { ...draft, balance: "0.00" }, thirdId);
    const unvalued = await write(f, token, { ...draft, balance: null }, fourthId);
    for (const response of [a, b, zero, unvalued]) assertStatus(response, 200);
    const rates = {
      base: "CNY" as const, source: "Deterministic FX rounding fixture",
      requestedDate: "2026-01-31", date: "2026-01-30",
      rates: { CNY: "1", HKD: "1.1683", USD: "0.14901" }
    };
    const current = await read(f, token, "2026-01");
    assertStatus(current, 200);
    const currentTotal = current.jsonBody.entries
      .map((value: unknown) => parseInventoryEntry(value, "2026-01"))
      .reduce((sum: bigint, entry: ReturnType<typeof parseInventoryEntry>) => sum +
        (entry.balance === null ? 0n : convertInventoryMinor(inventoryMinorUnits(entry.balance), entry.currency, "CNY", rates)), 0n);

    const february = await confirm(f, token, "2026-02", a.jsonBody.entry.revision);
    assertStatus(february, 200);
    assertStatus(await remove(f, token, secondEntryId, "2026-02", b.jsonBody.entry.revision), 200);
    const reassigned = await write(f, token, {
      ...draft, month: "2026-03", expectedRevision: february.jsonBody.entry.revision,
      balance: "0.01", personId: `user:${bobId}`
    });
    assertStatus(reassigned, 200);
    assertStatus(await remove(f, token, entryId, "2026-04", reassigned.jsonBody.entry.revision), 200);
    assertStatus(await remove(f, token, thirdId, "2026-05", zero.jsonBody.entry.revision), 200);
    const before = (await db.database.query("select to_jsonb(e)::text as value from inventory_entry e order by month, entry_id")).rows;
    const response = await history(f, token, "2026-05");
    assertStatus(response, 200);
    const result = parseInventoryHistory(response.jsonBody, ledgerId, "2026-05");
    const january = result.points.find((point) => point.month === "2026-01")!.groups[0];
    assert.deepEqual(january.values, ["0.01", "0.01", "0.00"]);
    assert.deepEqual([january.total, january.count, january.unvalued], ["0.02", 4, 1]);
    const chartTotal = january.values.reduce((sum, value) =>
      sum + convertInventoryMinor(inventoryMinorUnits(value), january.currency, "CNY", rates), 0n);
    assert.equal(chartTotal, currentTotal);
    assert.equal(chartTotal, 14n);
    assert.equal(convertInventoryMinor(inventoryMinorUnits(january.total!), january.currency, "CNY", rates), 13n);
    assert.deepEqual(result.points.find((point) => point.month === "2026-02")!.groups[0].values, ["0.01", "0.00"]);
    const march = result.points.find((point) => point.month === "2026-03")!;
    assert.deepEqual(march.groups.find((group) => group.personId === `user:${aliceId}`)!.values, ["0.00"]);
    assert.deepEqual(march.groups.find((group) => group.personId === `user:${bobId}`)!.values, ["0.01"]);
    const april = result.points.find((point) => point.month === "2026-04")!;
    assert.ok(april.participants.includes(`user:${bobId}`));
    assert.equal(april.groups.some((group) => group.personId === `user:${bobId}`), false);
    const may = result.points.at(-1)!.groups[0];
    assert.deepEqual([may.total, may.values, may.count, may.unvalued], [null, [], 1, 1]);
    assert.deepEqual(result.points[0].participants, []);
    assert.deepEqual(result.points[0].groups, []);
    for (const point of result.points) for (const group of point.groups) {
      assert.equal(group.values.length, group.count - group.unvalued);
      assert.equal(group.confirmed + group.carried, group.count);
      const nativeSum = group.values.reduce((sum, value) => sum + inventoryMinorUnits(value), 0n);
      assert.equal(group.total === null ? null : inventoryMinorUnits(group.total),
        group.values.length === 0 ? null : nativeSum);
      assert.deepEqual(Object.keys(group).sort(), [
        "assetClass", "carried", "channelType", "confirmed", "count", "currency", "personId", "total", "unvalued", "values"
      ]);
    }
    assert.deepEqual((await db.database.query("select to_jsonb(e)::text as value from inventory_entry e order by month, entry_id")).rows, before);
    assert.equal(f.stockCalls.length, 0);
    assert.equal(f.fxCalls.length, 0);
  });

  it("generates unvisited months, exact multi-currency totals, pending counts and removed/reassigned participants", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const a = await write(f, token, { ...basicDraft, month: "2026-01", expectedRevision: 0, balance: "99999999999999.99" });
    const b = await write(f, token, { ...basicDraft, month: "2026-01", expectedRevision: 0, balance: "99999999999999.99" }, secondEntryId);
    const c = await write(f, token, { ...basicDraft, month: "2026-01", expectedRevision: 0, balance: null }, thirdId);
    const d = await write(f, token, { ...basicDraft, month: "2026-01", expectedRevision: 0, currency: "HKD", balance: "1.11" }, fourthId);
    for (const response of [a, b, c, d]) assertStatus(response, 200);
    assertStatus(await remove(f, token, secondEntryId, "2026-02", b.jsonBody.entry.revision), 200);
    assertStatus(await remove(f, token, entryId, "2026-03", a.jsonBody.entry.revision), 200);
    assertStatus(await remove(f, token, thirdId, "2026-03", c.jsonBody.entry.revision), 200);
    assertStatus(await write(f, token, {
      ...basicDraft, month: "2026-04", expectedRevision: d.jsonBody.entry.revision,
      personId: `user:${bobId}`, currency: "HKD", balance: "1.11"
    }, fourthId), 200);
    const before = (await db.database.query("select to_jsonb(e)::text as value from inventory_entry e order by month, entry_id")).rows;
    const response = await history(f, token, "2026-04");
    assertStatus(response, 200);
    const result = parseInventoryHistory(response.jsonBody, ledgerId, "2026-04");
    assert.equal(result.points.length, 12);
    assert.equal(result.points[0].month, "2025-05");
    assert.deepEqual(result.points[0].participants, []);
    assert.deepEqual(result.points[0].groups, []);
    const january = result.points.find((point) => point.month === "2026-01")!;
    const group = january.groups.find((group) => group.currency === "CNY")!;
    assert.equal(group.total, "199999999999999.98");
    assert.deepEqual([group.count, group.confirmed, group.carried, group.unvalued], [3, 3, 0, 1]);
    const february = result.points.find((point) => point.month === "2026-02")!;
    const feb = february.groups.find((group) => group.currency === "CNY")!;
    assert.deepEqual([feb.total, feb.count, feb.confirmed, feb.carried, feb.unvalued], ["99999999999999.99", 2, 0, 2, 1]);
    const march = result.points.find((point) => point.month === "2026-03")!;
    assert.equal(march.groups.some((group) => group.currency === "CNY"), false);
    assert.ok(march.participants.includes(`user:${aliceId}`));
    const april = result.points.at(-1)!;
    assert.deepEqual(april.participants, [`user:${aliceId}`, `user:${bobId}`]);
    assert.equal(april.groups[0].personId, `user:${bobId}`);
    assert.equal(april.groups[0].total, "1.11");
    assert.deepEqual((await db.database.query("select to_jsonb(e)::text as value from inventory_entry e order by month, entry_id")).rows, before);
    assert.equal(f.stockCalls.length, 0);
    assert.equal(f.fxCalls.length, 0);
    const aprilRevision = (await read(f, token, "2026-04")).jsonBody.entries[0].revision;
    assertStatus(await write(f, token, {
      ...basicDraft, month: "2026-05", expectedRevision: aprilRevision, currency: "HKD", balance: "1.11"
    }, fourthId), 200);
    await db.database.query("delete from ledger_member where ledger_id = $1 and member_id = $2", [ledgerId, bobId]);
    const may = await read(f, token, "2026-05");
    assertStatus(may, 200);
    assert.equal(may.jsonBody.people.find((person: { id: string }) => person.id === `user:${bobId}`).active, false);
  });

  it("distinguishes all-unvalued from zero, clips at 1900, respects grants/roles and materializes only explicit confirmations", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const viewer = await f.unlock("viewer");
    const absent = await history(f, token, "1900-02");
    assertStatus(absent, 200);
    assert.deepEqual(absent.jsonBody.points, [
      { month: "1900-01", participants: [], groups: [] }, { month: "1900-02", participants: [], groups: [] }
    ]);
    const saved = await write(f, token, { ...basicDraft, month: "2026-01", expectedRevision: 0, balance: null });
    assertStatus(saved, 200);
    const confirmed = await confirm(f, token, "2026-03", saved.jsonBody.entry.revision);
    assertStatus(confirmed, 200);
    assertStatus(await write(f, token, { ...basicDraft, month: "2026-03", expectedRevision: 0, balance: "0.00", currency: "USD" }, secondEntryId), 200);
    const response = await history(f, viewer, "2026-03", "viewer");
    assertStatus(response, 200);
    const points = response.jsonBody.points;
    const february = points.find((point: { month: string }) => point.month === "2026-02");
    assert.deepEqual(february.groups[0], {
      personId: `user:${aliceId}`, assetClass: "DEPOSIT", currency: "CNY", channelType: "BANK",
      total: null, values: [], count: 1, confirmed: 0, carried: 1, unvalued: 1
    });
    const march = points.at(-1);
    assert.equal(march.groups.find((group: { currency: string }) => group.currency === "USD").total, "0.00");
    assert.equal(march.groups.find((group: { currency: string }) => group.currency === "CNY").confirmed, 1);
    assertStatus(await history(f, token, "2026-03", "alice", foreignLedgerId), 403);
    assertStatus(await history(f, "z".repeat(43), "2026-03"), 423);
    f.clock.now += inventoryGrantDurationMs;
    assertStatus(await history(f, token, "2026-03"), 423);
  });

  it("opts into channel-type history without changing the legacy aggregate contract", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const draft = { ...basicDraft, month: "2026-01", expectedRevision: 0 };
    const bank = await write(f, token, { ...draft, balance: "0.01" });
    assertStatus(bank, 200);
    assertStatus(await write(f, token, { ...draft, balance: "0.02", channelName: "Second bank" }, secondEntryId), 200);
    assertStatus(await write(f, token, { ...draft, channelType: "WECHAT", channelName: "Wallet", balance: "0.03" }, thirdId), 200);
    assertStatus(await write(f, token, {
      ...draft, month: "2026-02", expectedRevision: bank.jsonBody.entry.revision,
      channelType: "ALIPAY", channelName: "Moved account", balance: "0.04"
    }), 200);
    const before = (await db.database.query("select to_jsonb(e)::text as value from inventory_entry e order by month, entry_id")).rows;
    const response = await history(f, token, "2026-02");
    assertStatus(response, 200);
    const result = parseInventoryHistory(response.jsonBody, ledgerId, "2026-02");
    const january = result.points.at(-2)!.groups;
    assert.deepEqual(january.map((group) => [group.channelType, group.total, group.count]), [
      ["BANK", "0.03", 2], ["WECHAT", "0.03", 1]
    ]);
    assert.deepEqual(result.points.at(-1)!.groups.map((group) =>
      [group.channelType, group.total, group.confirmed, group.carried]), [
      ["ALIPAY", "0.04", 1, 0], ["BANK", "0.02", 0, 1], ["WECHAT", "0.03", 0, 1]
    ]);
    const legacy = await f.handlers.inventoryHistory(inventoryRequest(
      "GET", `inventory/history?ledgerId=${ledgerId}&month=2026-02`, { token }
    ), f.context);
    assertStatus(legacy, 200);
    assert.equal(Object.hasOwn(legacy.jsonBody, "groupBy"), false);
    assert.deepEqual(legacy.jsonBody.points.at(-1).groups, [{
      personId: `user:${aliceId}`, assetClass: "DEPOSIT", currency: "CNY",
      total: "0.09", values: ["0.04", "0.02", "0.03"], count: 3, confirmed: 1, carried: 2, unvalued: 0
    }]);
    for (const query of ["groupBy=PERSON", "groupBy=CHANNEL&groupBy=CHANNEL", "groupBy=CHANNEL&extra=true"]) {
      assertStatus(await f.handlers.inventoryHistory(inventoryRequest(
        "GET", `inventory/history?ledgerId=${ledgerId}&month=2026-02&${query}`, { token }
      ), f.context), 400);
    }
    assert.deepEqual((await db.database.query("select to_jsonb(e)::text as value from inventory_entry e order by month, entry_id")).rows, before);
    assert.equal(f.stockCalls.length, 0);
    assert.equal(f.fxCalls.length, 0);
  });
});
