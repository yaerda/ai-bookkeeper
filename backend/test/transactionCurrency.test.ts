import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { pushRequestSchema, clientPayload, type ClientTransaction } from "../src/shared/models.js";
import { pushTransactionsWithClient, pullTransactionsWithClient } from "../src/shared/syncService.js";
import { TransactionCurrencyClientError } from "../src/shared/transactionCurrency.js";
import { createSyncPushHandler } from "../src/functions/syncPush.js";
import { transactionMoney, parseTransactionForeignAmount } from "../../web/src/transactionCurrency.js";
import { alice, bob, outsider, viewer, ledgerId, otherOwnedLedgerId, inventoryFixture, inventoryRequest, InventoryTestDatabase } from "./inventoryTestSupport.js";

const db = new InventoryTestDatabase();
before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());
const date = Date.parse("2026-10-16T08:00:00Z");
const input: ClientTransaction = {
  syncId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", serverVersion: 0, amount: 20,
  foreignAmount: { currency: "USD", amount: "10.00", rate: "0.5", rateDate: "2026-10-15" },
  type: "EXPENSE", categoryId: null, categoryName: "其他", categoryIcon: null, categoryColor: null,
  merchantName: "Synthetic merchant", note: null, originalInput: null, date, createdAt: date, updatedAt: date,
  source: "MANUAL", status: "CONFIRMED", aiConfidence: null, deletedAt: null
};
const push = (items: ClientTransaction[], identity = alice, ledger = ledgerId) => db.transaction((client) =>
  pushTransactionsWithClient(client, identity, pushRequestSchema.parse({ transactions: items }).transactions, ledger));
const pull = () => db.transaction((client) => pullTransactionsWithClient(client, alice, 0, 50, ledgerId));

describe("fixed foreign-currency transaction contract", () => {
  it("validates Web/server conversion parity and rejects malformed or tampered details without throwing from safeParse", () => {
    for (const currency of ["HKD", "USD"] as const) for (const amount of ["0.01", "0.02", "12.34", "100.01", "99999999.99"]) {
      const money = transactionMoney(currency, amount, currency === "USD" ? "0.14901" : "1.1683", "2026-10-15");
      const parsed = pushRequestSchema.parse({ transactions: [{ ...input, ...money }] }).transactions[0];
      assert.deepEqual(parsed.foreignAmount, money.foreignAmount);
      assert.deepEqual(parseTransactionForeignAmount(parsed.foreignAmount, parsed.amount), money.foreignAmount);
    }
    const invalid: unknown[] = [
      {}, [], "USD", { ...input.foreignAmount, currency: "CNY" }, { ...input.foreignAmount, currency: "EUR" },
      { ...input.foreignAmount, rateDate: undefined }, { ...input.foreignAmount, rateDate: "2026-02-30" },
      { ...input.foreignAmount, extra: "not supported" }
    ];
    for (const rate of [null, 0, false, "", "0", "-1", "NaN", "Infinity", "1e2", "1000000", "0.000000000000001"]) {
      invalid.push({ ...input.foreignAmount, rate });
    }
    for (const amount of [null, 10, "", "0.00", "-1.00", "1e2", "1.001", "100000000000000.00"]) {
      invalid.push({ ...input.foreignAmount, amount });
    }
    for (const foreignAmount of invalid) assert.equal(pushRequestSchema.safeParse({ transactions: [{ ...input, foreignAmount }] }).success, false);
    assert.equal(pushRequestSchema.safeParse({ transactions: [{ ...input, amount: 10 }] }).success, false);
    assert.equal(pushRequestSchema.safeParse({ transactions: [{ ...input, amount: 20.001 }] }).success, false);
  });

  it("stores and pulls a fixed CNY amount and native snapshot without introducing a migration or revaluation", async () => {
    const first = await push([input], bob);
    assert.equal(first.accepted[0].amount, 20);
    assert.deepEqual(first.accepted[0].foreignAmount, input.foreignAmount);
    assert.equal(first.accepted[0].recordedByEmail, bob.email);
    assert.deepEqual((await pull()).transactions[0].foreignAmount, input.foreignAmount);
    const retry = await push([input], bob);
    assert.equal(retry.accepted[0].serverVersion, first.accepted[0].serverVersion);
    const payload = (await db.database.query("select payload from ledger_transaction")).rows[0].payload;
    assert.equal(payload.amount, 20);
    assert.deepEqual(payload.foreignAmount, input.foreignAmount);
  });

  it("preserves currency for legacy note/date/category edits and deletes while blocking unsafe amount changes", async () => {
    const first = (await push([input])).accepted[0];
    const { foreignAmount: _foreign, ...legacy } = first;
    const updated = (await push([{ ...legacy, note: "Legacy note", date: date - 86400000, updatedAt: date + 1 }], bob)).accepted[0];
    assert.deepEqual(updated.foreignAmount, input.foreignAmount);
    assert.equal(updated.recordedByEmail, alice.email);
    const before = (await db.database.query("select to_jsonb(t) as value from ledger_transaction t")).rows;
    await assert.rejects(() => push([{ ...legacy, serverVersion: updated.serverVersion, amount: 21, updatedAt: date + 2 }]),
      (error: unknown) => error instanceof TransactionCurrencyClientError);
    assert.deepEqual((await db.database.query("select to_jsonb(t) as value from ledger_transaction t")).rows, before);
    const deleted = (await push([{ ...legacy, serverVersion: updated.serverVersion, note: updated.note, date: updated.date,
      deletedAt: date + 3, updatedAt: date + 3 }])).accepted[0];
    assert.deepEqual(deleted.foreignAmount, input.foreignAmount);
    assert.equal(deleted.deletedAt, date + 3);
  });

  it("allows explicit foreign edits and switching back to CNY, retaining conflicts and ledger isolation", async () => {
    const first = (await push([input])).accepted[0];
    const changed = (await push([{ ...first, ...transactionMoney("HKD", "50", "2", null), updatedAt: date + 1 }])).accepted[0];
    assert.equal(changed.amount, 25);
    assert.equal(changed.foreignAmount?.currency, "HKD");
    const conflict = await push([{ ...first, note: "Stale editor", updatedAt: date + 2 }]);
    assert.equal(conflict.conflicts[0].serverVersion, changed.serverVersion);
    assert.deepEqual(conflict.conflicts[0].foreignAmount, changed.foreignAmount);
    const cny = (await push([{ ...changed, amount: 26, foreignAmount: null, updatedAt: date + 3 }])).accepted[0];
    assert.equal(cny.amount, 26);
    assert.equal(cny.foreignAmount, undefined);
    assert.equal(clientPayload({ ...input, amount: 12, foreignAmount: null }).foreignAmount, undefined);
    const separate = await push([{ ...input, amount: 12, foreignAmount: undefined }], alice, otherOwnedLedgerId);
    assert.equal(separate.accepted[0].foreignAmount, undefined);
    await assert.rejects(() => push([input], viewer));
    await assert.rejects(() => push([input], outsider));
  });

  it("returns an explicit permanent-client error and rolls back the batch without silently dropping currency", async () => {
    const f = await inventoryFixture(db, false);
    const stored = (await push([input])).accepted[0];
    const { foreignAmount: _foreign, ...legacy } = stored;
    const handler = createSyncPushHandler({
      getConfig: f.dependencies.getConfig, authenticate: f.dependencies.authenticate,
      pushTransactions: async (_config, identity, items, requestedLedgerId) =>
        db.transaction((client) => pushTransactionsWithClient(client, identity, items, requestedLedgerId)),
      bodyLimitBytes: 100000, requestTimeoutMs: 1000
    });
    const response = await handler(inventoryRequest("POST", `sync/push?ledgerId=${ledgerId}`, {
      body: { transactions: [
        { ...input, syncId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", foreignAmount: undefined, amount: 5 },
        { ...legacy, amount: 21, updatedAt: date + 1 }
      ] }
    }), f.context);
    assert.equal(response.status, 400);
    assert.equal(response.jsonBody.error, "currency_client_update_required");
    assert.equal((await db.database.query("select count(*)::int as count from ledger_transaction")).rows[0].count, 1);
    assert.equal((await pull()).transactions[0].amount, 20);
    assert.deepEqual(f.logs, []);
  });
});
