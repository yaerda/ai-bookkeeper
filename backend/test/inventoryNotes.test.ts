import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import {
  aliceId, assertStatus, basicDraft, entryId, foreignLedgerId, inventoryFixture,
  inventoryRequest, InventoryTestDatabase, ledgerId, secondEntryId, type Account
} from "./inventoryTestSupport.js";

const db = new InventoryTestDatabase();
before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());
type Fixture = Awaited<ReturnType<typeof inventoryFixture>>;
interface ScopeOptions {
  account?: Account | "unauthenticated";
  ledger?: string;
  id?: string;
}
const stock = {
  ...basicDraft, channelType: "BROKER", assetClass: "INVESTMENT", currency: "USD",
  position: { market: "US", symbol: "AAPL", shares: "2.5" }
};

function save(f: Fixture, token: string | null, input: Record<string, unknown> = {}, options: ScopeOptions = {}) {
  const id = options.id ?? entryId;
  return f.handlers.inventoryEntryWrite(inventoryRequest(
    "PUT", `inventory/entries/${id}?ledgerId=${options.ledger ?? ledgerId}`, {
      token, id, account: options.account,
      body: { ...basicDraft, month: "2026-09", expectedRevision: 0, ...input }
    }
  ), f.context);
}
function read(f: Fixture, token: string, month = "2026-09", options: ScopeOptions = {}) {
  return f.handlers.inventoryGet(inventoryRequest(
    "GET", `inventory?ledgerId=${options.ledger ?? ledgerId}&month=${month}`,
    { token, account: options.account }
  ), f.context);
}
function confirm(f: Fixture, token: string, month: string, expectedRevision: number, options: ScopeOptions = {}) {
  const id = options.id ?? entryId;
  return f.handlers.inventoryEntryConfirm(inventoryRequest(
    "POST", `inventory/entries/${id}/confirm?ledgerId=${options.ledger ?? ledgerId}`,
    { token, id, account: options.account, body: { month, expectedRevision } }
  ), f.context);
}
function remove(f: Fixture, token: string, month: string, expectedRevision: number) {
  return f.handlers.inventoryEntryWrite(inventoryRequest(
    "DELETE", `inventory/entries/${entryId}?ledgerId=${ledgerId}`,
    { token, id: entryId, body: { month, expectedRevision } }
  ), f.context);
}

describe("monthly inventory entry notes", () => {
  it("saves, reads and updates canonical Unicode notes, with explicit null on new legacy entries", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const note = "存款　Ａ  e\u0301\t😀\r\n  下月复核";
    const created = await save(f, token, { note: ` \t${note}\n\u3000` });
    assertStatus(created, 200);
    assert.equal(created.jsonBody.entry.note, note);
    assert.equal(created.jsonBody.entry.balance, basicDraft.balance);
    const legacy = await save(f, token, {}, { id: secondEntryId });
    assertStatus(legacy, 200);
    assert.equal(Object.hasOwn(legacy.jsonBody.entry, "note"), true);
    assert.equal(legacy.jsonBody.entry.note, null);
    const fetched = await read(f, token);
    assertStatus(fetched, 200);
    assert.deepEqual(fetched.jsonBody.entries.map((entry: { note: string | null }) => entry.note), [note, null]);
    const updated = await save(f, token, { expectedRevision: created.jsonBody.entry.revision, note: "Reviewed ✅" });
    assertStatus(updated, 200);
    assert.equal(updated.jsonBody.entry.note, "Reviewed ✅");
    assert.equal(updated.jsonBody.entry.balance, basicDraft.balance);
    assert.ok(updated.jsonBody.entry.revision > created.jsonBody.entry.revision);
    assert.deepEqual((await db.database.query("select note from inventory_entry order by entry_id")).rows, [
      { note: "Reviewed ✅" }, { note: null }
    ]);
    assert.deepEqual((await read(f, token)).jsonBody.entries[0], updated.jsonBody.entry);
    assert.deepEqual(f.logs, []);
    assert.deepEqual(f.stockCalls, []);
    assert.deepEqual(f.fxCalls, []);
  });

  it("preserves the effective note on omitted same-month and inherited edits without rewriting earlier months", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const original = await save(f, token, { month: "2026-08", note: "August note" });
    assertStatus(original, 200);
    const august = await save(f, token, {
      month: "2026-08", expectedRevision: original.jsonBody.entry.revision, balance: "125.00"
    });
    assertStatus(august, 200);
    assert.equal(august.jsonBody.entry.note, "August note");
    const inherited = await read(f, token);
    assertStatus(inherited, 200);
    assert.deepEqual(inherited.jsonBody.entries[0], { ...august.jsonBody.entry, month: "2026-09", carried: true });
    assert.equal((await db.database.query("select count(*)::int as count from inventory_entry")).rows[0].count, 1);
    const september = await save(f, token, {
      expectedRevision: august.jsonBody.entry.revision, balance: "150.00"
    });
    assertStatus(september, 200);
    assert.equal(september.jsonBody.entry.note, "August note");
    assert.equal(september.jsonBody.entry.sourceMonth, "2026-09");
    assert.deepEqual((await read(f, token, "2026-08")).jsonBody.entries[0], august.jsonBody.entry);
    const corrected = await save(f, token, {
      month: "2026-08", expectedRevision: august.jsonBody.entry.revision, note: "Corrected August"
    });
    assertStatus(corrected, 200);
    assert.deepEqual((await read(f, token)).jsonBody.entries[0], september.jsonBody.entry);
    assert.equal((await read(f, token, "2026-10")).jsonBody.entries[0].note, "August note");
  });

  for (const [label, note] of [
    ["null", null], ["empty", ""], ["whitespace-only", " \t\r\n\u00a0\u3000\ufeff "]
  ] as const) {
    it(`treats ${label} as an explicit clear that carries forward but leaves already-confirmed months alone`, async () => {
      const f = await inventoryFixture(db);
      const token = await f.unlock();
      const august = await save(f, token, { month: "2026-08", note: "Keep in August" });
      assertStatus(august, 200);
      const november = await confirm(f, token, "2026-11", august.jsonBody.entry.revision);
      assertStatus(november, 200);
      const cleared = await save(f, token, { expectedRevision: august.jsonBody.entry.revision, note });
      assertStatus(cleared, 200);
      assert.equal(cleared.jsonBody.entry.note, null);
      const carried = (await read(f, token, "2026-10")).jsonBody.entries[0];
      assert.equal(carried.note, null);
      assert.equal(carried.carried, true);
      const oldClient = await save(f, token, {
        month: "2026-10", expectedRevision: cleared.jsonBody.entry.revision, balance: "125.00"
      });
      assertStatus(oldClient, 200);
      assert.equal(oldClient.jsonBody.entry.note, null);
      const confirmed = await confirm(f, token, "2026-10", oldClient.jsonBody.entry.revision);
      assertStatus(confirmed, 200);
      assert.equal(confirmed.jsonBody.entry.note, null);
      assert.deepEqual((await read(f, token, "2026-08")).jsonBody.entries[0], august.jsonBody.entry);
      assert.deepEqual((await read(f, token, "2026-11")).jsonBody.entries[0], november.jsonBody.entry);
      assert.equal((await read(f, token, "2026-12")).jsonBody.entries[0].note, "Keep in August");
      assert.deepEqual((await db.database.query(
        "select to_char(month, 'YYYY-MM') as month, note from inventory_entry order by month"
      )).rows, [
        { month: "2026-08", note: "Keep in August" }, { month: "2026-09", note: null },
        { month: "2026-10", note: null }, { month: "2026-11", note: "Keep in August" }
      ]);
    });
  }

  it("copies notes on unchanged confirmation and rejects retries without altering frozen snapshots", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const august = await save(f, token, { month: "2026-08", note: "Confirmed note" });
    assertStatus(august, 200);
    const confirmed = await confirm(f, token, "2026-09", august.jsonBody.entry.revision);
    assertStatus(confirmed, 200);
    assert.equal(confirmed.jsonBody.entry.note, "Confirmed note");
    assert.equal(confirmed.jsonBody.entry.carried, false);
    assert.equal(confirmed.jsonBody.entry.balance, august.jsonBody.entry.balance);
    assertStatus(await confirm(f, token, "2026-09", august.jsonBody.entry.revision), 409);
    const correction = await save(f, token, {
      month: "2026-08", expectedRevision: august.jsonBody.entry.revision, note: "Earlier correction"
    });
    assertStatus(correction, 200);
    assert.deepEqual((await read(f, token)).jsonBody.entries[0], confirmed.jsonBody.entry);
    assert.equal((await read(f, token, "2026-10")).jsonBody.entries[0].note, "Confirmed note");
    assert.deepEqual(f.stockCalls, []);
  });

  it("keeps notes in month-specific tombstones and in later explicit snapshots that reappear", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const august = await save(f, token, { month: "2026-08", note: "Earlier note" });
    assertStatus(august, 200);
    const november = await save(f, token, {
      month: "2026-11", expectedRevision: august.jsonBody.entry.revision, note: "Later note"
    });
    assertStatus(november, 200);
    assertStatus(await remove(f, token, "2026-09", august.jsonBody.entry.revision), 200);
    assert.deepEqual((await read(f, token, "2026-08")).jsonBody.entries[0], august.jsonBody.entry);
    assert.deepEqual((await read(f, token)).jsonBody.entries, []);
    assert.deepEqual((await read(f, token, "2026-10")).jsonBody.entries, []);
    assert.deepEqual((await read(f, token, "2026-11")).jsonBody.entries[0], november.jsonBody.entry);
    assert.deepEqual((await db.database.query(
      "select to_char(month, 'YYYY-MM') as month, removed, note from inventory_entry order by month"
    )).rows, [
      { month: "2026-08", removed: false, note: "Earlier note" },
      { month: "2026-09", removed: true, note: "Earlier note" },
      { month: "2026-11", removed: false, note: "Later note" }
    ]);
    const tombstone = (await db.database.query(
      "select revision::text from inventory_entry where removed"
    )).rows[0];
    assertStatus(await save(f, token, { expectedRevision: Number(tombstone.revision), note: null }), 409);
    assertStatus(await save(f, token, { note: "New attempt" }), 409);
    assertStatus(await confirm(f, token, "2026-09", Number(tombstone.revision)), 409);
    assertStatus(await remove(f, token, "2026-09", august.jsonBody.entry.revision), 409);
    assertStatus(await remove(f, token, "2026-11", november.jsonBody.entry.revision), 200);
    assert.deepEqual((await read(f, token, "2026-12")).jsonBody.entries, []);
    assert.equal((await db.database.query(
      "select note from inventory_entry where month = '2026-11-01' and removed"
    )).rows[0].note, "Later note");
  });

  it("preserves notes across stock carry, confirmation, repricing and an explicit switch to manual valuation", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const may = await save(f, token, { ...stock, month: "2026-05", note: "Private stock note" });
    assertStatus(may, 200);
    assert.equal(may.jsonBody.entry.balance, "250.63");
    assert.equal((await read(f, token, "2026-06")).jsonBody.entries[0].note, "Private stock note");
    const june = await confirm(f, token, "2026-06", may.jsonBody.entry.revision);
    assertStatus(june, 200);
    assert.equal(june.jsonBody.entry.note, "Private stock note");
    assert.deepEqual(june.jsonBody.entry.position, may.jsonBody.entry.position);
    assert.equal(f.stockCalls.length, 1);
    const provider = f.dependencies.getStockQuote;
    f.dependencies.getStockQuote = async (request) => ({ ...await provider(request), unitPrice: "200.5" });
    const july = await save(f, token, {
      ...stock, month: "2026-07", expectedRevision: june.jsonBody.entry.revision
    });
    assertStatus(july, 200);
    assert.equal(july.jsonBody.entry.note, "Private stock note");
    assert.equal(july.jsonBody.entry.balance, "501.25");
    const manual = await save(f, token, {
      month: "2026-07", expectedRevision: july.jsonBody.entry.revision, balance: "99.00"
    });
    assertStatus(manual, 200);
    assert.equal(manual.jsonBody.entry.note, "Private stock note");
    assert.equal(manual.jsonBody.entry.position, null);
    assert.equal(manual.jsonBody.entry.balance, "99.00");
    assert.deepEqual((await read(f, token, "2026-05")).jsonBody.entries[0], may.jsonBody.entry);
    assert.deepEqual((await read(f, token, "2026-06")).jsonBody.entries[0], june.jsonBody.entry);
    assert.deepEqual(f.stockCalls, [
      { market: "US", symbol: "AAPL", month: "2026-05" },
      { market: "US", symbol: "AAPL", month: "2026-07" }
    ]);
  });

  it("rejects malformed notes before database or quote-provider work and never logs their contents", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const before = db.calls.length;
    for (const note of [
      1, false, [], {}, "x".repeat(301), "😀".repeat(151), " ".repeat(301),
      "private\u0000note", "\u000b", "private\u001fnote", "private\u007fnote", "private\u0085note",
      "private\ud800note", "private\udfffnote"
    ]) {
      const response = await save(f, token, { ...stock, note });
      assertStatus(response, 400);
      assert.equal(response.jsonBody.error, "invalid_request");
      assert.equal(JSON.stringify(response.jsonBody).includes("private"), false);
    }
    assert.equal(db.calls.length, before);
    assert.deepEqual(f.stockCalls, []);
    assert.deepEqual(f.logs, []);
    assert.deepEqual((await db.database.query("select note from inventory_entry")).rows, []);
  });

  it("keeps existing role/grant checks and stale-write conflicts for both explicit and omitted notes", async () => {
    const f = await inventoryFixture(db);
    const owner = await f.unlock();
    const editor = await f.unlock("bob");
    const viewer = await f.unlock("viewer");
    const outsider = await f.unlock("outsider");
    const original = await save(f, owner, { note: "Owner note" });
    assertStatus(original, 200);
    const revision = original.jsonBody.entry.revision;
    const viewed = await read(f, viewer, "2026-09", { account: "viewer" });
    assertStatus(viewed, 200);
    assert.equal(viewed.jsonBody.entries[0].note, "Owner note");
    const edit = { expectedRevision: revision, note: "Denied note" };
    assertStatus(await save(f, viewer, edit, { account: "viewer" }), 403);
    assertStatus(await confirm(f, viewer, "2026-10", revision, { account: "viewer" }), 403);
    assertStatus(await save(f, outsider, edit, { account: "outsider" }), 403);
    assertStatus(await save(f, owner, edit, { ledger: foreignLedgerId }), 403);
    assertStatus(await save(f, null, edit), 423);
    assertStatus(await save(f, owner, edit, { account: "unauthenticated" }), 401);
    assertStatus(await save(f, owner, { note: "Create retry" }), 409);
    assert.deepEqual((await read(f, owner)).jsonBody.entries[0], original.jsonBody.entry);
    const accepted = await save(f, editor, { expectedRevision: revision, note: "Editor note" }, { account: "bob" });
    assertStatus(accepted, 200);
    for (const input of [
      { expectedRevision: revision, note: "Editor note" }, { expectedRevision: revision, note: null },
      { expectedRevision: revision }
    ]) {
      const conflict = await save(f, owner, input);
      assertStatus(conflict, 409);
      assert.equal(conflict.jsonBody.error, "revision_conflict");
      assert.equal(Object.hasOwn(conflict.jsonBody, "entry"), false);
    }
    assert.deepEqual((await read(f, owner)).jsonBody.entries[0], accepted.jsonBody.entry);
  });

  it("leaves history aggregates and transaction/sync records unchanged by note-only edits", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    await db.database.query(
      "insert into ledger_transaction (owner_id, ledger_id, sync_id, payload) values ($1, $1, $2, $3::jsonb)",
      [aliceId, secondEntryId, '{"sentinel":"existing transaction"}']
    );
    const transactionState = async () => ({
      rows: (await db.database.query("select to_jsonb(t) as value from ledger_transaction t")).rows,
      sequence: (await db.database.query("select last_value::text, is_called from sync_version_seq")).rows
    });
    const beforeTransactions = await transactionState();
    const initial = await save(f, token, { note: "Private inventory note" });
    assertStatus(initial, 200);
    const history = () => f.handlers.inventoryHistory(inventoryRequest(
      "GET", `inventory/history?ledgerId=${ledgerId}&month=2026-10`, { token }
    ), f.context);
    const before = await history();
    assertStatus(before, 200);
    assertStatus(await save(f, token, {
      expectedRevision: initial.jsonBody.entry.revision, note: "Different private inventory note"
    }), 200);
    const after = await history();
    assertStatus(after, 200);
    assert.deepEqual(after.jsonBody, before.jsonBody);
    assert.equal(JSON.stringify(after.jsonBody).includes("note"), false);
    assert.equal(after.jsonBody.points.at(-1).groups[0].total, "100.00");
    assert.deepEqual(await transactionState(), beforeTransactions);
  });
});
