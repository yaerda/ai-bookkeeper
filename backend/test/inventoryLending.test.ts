import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  assertStatus, basicDraft, entryId, foreignLedgerId, inventoryFixture, inventoryRequest,
  InventoryTestDatabase, ledgerId, secondEntryId, type Account
} from "./inventoryTestSupport.js";
import { inventoryGrantDurationMs } from "../src/shared/inventoryPrivacy.js";
import { parseInventoryHistory, parseInventorySnapshot } from "../../web/src/inventory/validation.js";
import { inventoryGroups, summarizeInventoryGroups } from "../../web/src/inventory/calculations.js";
import { assetTrendPoints } from "../../web/src/inventory/history.js";
import { INVENTORY_ASSET_CLASSES, INVENTORY_CHANNELS } from "../../web/src/inventory/types.js";

const db = new InventoryTestDatabase();
before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());
type Fixture = Awaited<ReturnType<typeof inventoryFixture>>;
const thirdId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const borrowing = { ...basicDraft, assetClass: "LENDING", lendingDirection: "BORROWED", note: "Monthly lending note" };

function write(f: Fixture, token: string, body: Record<string, unknown>, id = entryId, account: Account = "alice") {
  return f.handlers.inventoryEntryWrite(inventoryRequest("PUT", `inventory/entries/${id}?ledgerId=${ledgerId}`, {
    token, id, account, body
  }), f.context);
}

function read(f: Fixture, token: string, month: string) {
  return f.handlers.inventoryGet(inventoryRequest("GET", `inventory?ledgerId=${ledgerId}&month=${month}`, { token }), f.context);
}

function history(f: Fixture, token: string, month: string) {
  return f.handlers.inventoryHistory(inventoryRequest(
    "GET", `inventory/history?ledgerId=${ledgerId}&month=${month}&groupBy=CHANNEL`, { token }
  ), f.context);
}

describe("signed monthly lending snapshots", () => {
  it("keeps unsigned balances and directions while all Web and history totals use the signed net", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const draft = { ...borrowing, month: "2026-09", expectedRevision: 0 };
    assertStatus(await write(f, token, { ...draft, balance: "100.00" }), 200);
    assertStatus(await write(f, token, { ...draft, lendingDirection: "LENT", channelType: "OTHER", balance: "40.00" }, secondEntryId), 200);
    assertStatus(await write(f, token, { ...basicDraft, month: "2026-09", expectedRevision: 0, balance: "80.00" }, thirdId), 200);
    const response = await read(f, token, "2026-09");
    assertStatus(response, 200);
    const snapshot = parseInventorySnapshot(response.jsonBody, ledgerId, "2026-09");
    assert.equal(snapshot.entries.find((entry) => entry.id === entryId)!.balance, "100.00");
    for (const grouping of ["PERSON", "CHANNEL", "ASSET_CLASS"] as const) {
      assert.equal(summarizeInventoryGroups(inventoryGroups(snapshot.entries, snapshot.people, grouping, "CNY", null)).totals.CNY, 2000n);
    }
    const before = (await db.database.query("select to_jsonb(e) as value from inventory_entry e order by month, entry_id")).rows;
    const trendResponse = await history(f, token, "2026-09");
    assertStatus(trendResponse, 200);
    const trend = assetTrendPoints(parseInventoryHistory(trendResponse.jsonBody, ledgerId, "2026-09"), {
      personId: "ALL", assetClasses: INVENTORY_ASSET_CLASSES, channels: INVENTORY_CHANNELS, currency: "CNY", original: false
    }, new Map()).at(-1)!;
    assert.equal(trend.value, 2000n);
    assert.deepEqual(trend.channels.map((channel) => [channel.channelType, channel.value]), [["BANK", -2000n], ["OTHER", 4000n]]);
    assert.deepEqual((await db.database.query("select to_jsonb(e) as value from inventory_entry e order by month, entry_id")).rows, before);
    assert.equal(f.stockCalls.length, 0);
  });

  it("carries, confirms, changes direction and removes only the selected month without rewriting earlier signs or notes", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const saved = await write(f, token, { ...borrowing, month: "2026-07", expectedRevision: 0, balance: "100.00" });
    assertStatus(saved, 200);
    const inherited = await read(f, token, "2026-08");
    assertStatus(inherited, 200);
    assert.deepEqual(inherited.jsonBody.entries[0], { ...saved.jsonBody.entry, month: "2026-08", carried: true });
    const confirmed = await f.handlers.inventoryEntryConfirm(inventoryRequest(
      "POST", `inventory/entries/${entryId}/confirm?ledgerId=${ledgerId}`, {
        token, id: entryId, body: { month: "2026-08", expectedRevision: saved.jsonBody.entry.revision }
      }
    ), f.context);
    assertStatus(confirmed, 200);
    assert.equal(confirmed.jsonBody.entry.lendingDirection, "BORROWED");
    assert.equal(confirmed.jsonBody.entry.note, borrowing.note);
    const lent = await write(f, token, {
      ...borrowing, month: "2026-09", lendingDirection: "LENT", expectedRevision: confirmed.jsonBody.entry.revision
    });
    assertStatus(lent, 200);
    assertStatus(await f.handlers.inventoryEntryWrite(inventoryRequest(
      "DELETE", `inventory/entries/${entryId}?ledgerId=${ledgerId}`, {
        token, id: entryId, body: { month: "2026-10", expectedRevision: lent.jsonBody.entry.revision }
      }
    ), f.context), 200);
    assert.equal((await read(f, token, "2026-07")).jsonBody.entries[0].lendingDirection, "BORROWED");
    assert.equal((await read(f, token, "2026-08")).jsonBody.entries[0].lendingDirection, "BORROWED");
    assert.equal((await read(f, token, "2026-09")).jsonBody.entries[0].lendingDirection, "LENT");
    assert.deepEqual((await read(f, token, "2026-11")).jsonBody.entries, []);
    const response = await history(f, token, "2026-10");
    assertStatus(response, 200);
    const points = assetTrendPoints(parseInventoryHistory(response.jsonBody, ledgerId, "2026-10"), {
      personId: "ALL", assetClasses: ["LENDING"], channels: INVENTORY_CHANNELS, currency: "CNY", original: false
    }, new Map());
    assert.deepEqual(points.slice(-4).map((point) => point.value), [-10000n, -10000n, 10000n, 0n]);
  });

  it("rounds signed foreign entries individually even when native balances cancel to zero", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const draft = { ...borrowing, month: "2026-09", expectedRevision: 0, currency: "USD", balance: "0.01" };
    assertStatus(await write(f, token, draft), 200);
    assertStatus(await write(f, token, draft, secondEntryId), 200);
    assertStatus(await write(f, token, { ...draft, lendingDirection: "LENT", balance: "0.02" }, thirdId), 200);
    const response = await history(f, token, "2026-09");
    assertStatus(response, 200);
    const data = parseInventoryHistory(response.jsonBody, ledgerId, "2026-09");
    assert.deepEqual(data.points.at(-1)!.groups[0].values, ["-0.01", "-0.01", "0.02"]);
    assert.equal(data.points.at(-1)!.groups[0].total, "0.00");
    const rates = {
      base: "CNY" as const, source: "Synthetic FX", requestedDate: "2026-09-06", date: "2026-09-04",
      rates: { CNY: "1", HKD: "1.1683", USD: "0.14901" }
    };
    const selection = { personId: "ALL", assetClasses: INVENTORY_ASSET_CLASSES, channels: INVENTORY_CHANNELS, currency: "CNY" as const, original: false };
    assert.equal(assetTrendPoints(data, selection, new Map()).at(-1)!.value, null);
    assert.equal(assetTrendPoints(data, selection, new Map([["2026-09", rates]])).at(-1)!.value, -1n);
    const snapshot = parseInventorySnapshot((await read(f, token, "2026-09")).jsonBody, ledgerId, "2026-09");
    assert.equal(inventoryGroups(snapshot.entries, snapshot.people, "CHANNEL", "CNY", rates)[0].totals.CNY, -1n);
  });

  it("rejects invalid signs, old-client direction loss, unauthorized writes and expired reads", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const draft = { ...borrowing, month: "2026-09", expectedRevision: 0 };
    for (const input of [
      { ...draft, balance: "-100.00" }, { ...draft, lendingDirection: null },
      { ...draft, lendingDirection: "INVALID" }, { ...draft, assetClass: "DEPOSIT" },
      { ...draft, channelType: "INSURANCE" }
    ]) assertStatus(await write(f, token, input), 400);
    const saved = await write(f, token, draft);
    assertStatus(saved, 200);
    assertStatus(await write(f, token, {
      ...basicDraft, month: "2026-09", expectedRevision: saved.jsonBody.entry.revision
    }), 409);
    const viewer = await f.unlock("viewer");
    assertStatus(await write(f, viewer, { ...draft, expectedRevision: saved.jsonBody.entry.revision }, entryId, "viewer"), 403);
    assertStatus(await f.handlers.inventoryHistory(inventoryRequest(
      "GET", `inventory/history?ledgerId=${foreignLedgerId}&month=2026-09&groupBy=CHANNEL`, { token }
    ), f.context), 403);
    assert.equal((await read(f, token, "2026-09")).jsonBody.entries[0].lendingDirection, "BORROWED");
    f.clock.now += inventoryGrantDurationMs;
    assertStatus(await history(f, token, "2026-09"), 423);
  });
});
