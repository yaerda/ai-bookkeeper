import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { LedgerAccessDeniedError } from "../src/shared/ledgerAccess.js";
import { listLedgerParticipants } from "../src/shared/familyService.js";
import {
  InvalidRecordedByError,
  pullTransactionsWithClient,
  pushTransactionsWithClient
} from "../src/shared/syncService.js";
import { pushRequestSchema, type ClientTransaction } from "../src/shared/models.js";
import {
  alice,
  bob,
  ledgerId,
  otherOwnedLedgerId,
  outsider,
  outsiderId
} from "./inventoryTestSupport.js";
import { InventoryTestDatabase as TestDatabase } from "./inventoryTestSupport.js";

const db = new TestDatabase();

before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());

function transaction(
  syncId: string,
  amount = 25.5,
  serverVersion = 0,
  overrides: Partial<ClientTransaction> = {}
): ClientTransaction {
  return {
    syncId,
    serverVersion,
    amount,
    type: "EXPENSE",
    categoryId: 1,
    categoryName: "餐饮",
    categoryIcon: "🍜",
    categoryColor: "#AA5500",
    merchantName: "小店",
    note: "晚饭",
    originalInput: "晚饭25.5",
    date: 1_725_802_800_000,
    createdAt: 1_725_802_800_000,
    updatedAt: 1_725_802_800_000,
    source: "MANUAL",
    status: "CONFIRMED",
    aiConfidence: null,
    deletedAt: null,
    ...overrides
  };
}

async function pull(identity: typeof alice | typeof bob | typeof outsider, requestedLedgerId = ledgerId) {
  return db.transaction((client) =>
    pullTransactionsWithClient(client, identity, 0, 50, requestedLedgerId)
  );
}

describe("transaction recorded-by provenance", () => {
  it("ignores even malformed client recorder metadata before validating writable fields", async () => {
    const input = transaction("00000000-0000-4000-8000-000000000008");
    const parsed = pushRequestSchema.parse({
      transactions: [{
        ...input, recordedByUserId: { forged: true },
        recordedByDisplayName: ["forged"], recordedByEmail: 123
      }]
    });
    assert.deepEqual(parsed.transactions[0], input);
    const saved = await db.transaction((client) =>
      pushTransactionsWithClient(client, bob, parsed.transactions, ledgerId)
    );
    assert.equal(saved.accepted[0].recordedByEmail, bob.email);
    assert.equal(pushRequestSchema.safeParse({ transactions: [{ ...input, amount: "25.5" }] }).success, false);
  });

  it("records the authenticated owner or editor for new rows and returns the same author to readers", async () => {
    const ownerItem = transaction("00000000-0000-4000-8000-000000000001");
    const editorItem = transaction("00000000-0000-4000-8000-000000000002", 31.2);

    const ownerSaved = await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [ownerItem], ledgerId)
    );
    const editorSaved = await db.transaction((client) =>
      pushTransactionsWithClient(client, bob, [editorItem], ledgerId)
    );
    const readerView = await pull(alice);

    assert.equal(ownerSaved.accepted[0].recordedByUserId, ledgerId);
    assert.equal(ownerSaved.accepted[0].recordedByEmail, alice.email);
    assert.equal(ownerSaved.accepted[0].recordedByDisplayName, null);
    assert.equal(editorSaved.accepted[0].recordedByUserId, "22222222-2222-4222-8222-222222222222");
    assert.equal(editorSaved.accepted[0].recordedByEmail, bob.email);
    assert.deepEqual(
      readerView.transactions.map((item) => [item.syncId, item.recordedByEmail]),
      [
        ["00000000-0000-4000-8000-000000000001", alice.email],
        ["00000000-0000-4000-8000-000000000002", bob.email]
      ]
    );
  });

  it("preserves the original creator when someone else edits the row", async () => {
    const syncId = "00000000-0000-4000-8000-000000000003";
    const created = await db.transaction((client) =>
      pushTransactionsWithClient(client, bob, [transaction(syncId)], ledgerId)
    );
    const updated = await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [
        transaction(syncId, 40.8, created.accepted[0].serverVersion, {
          note: "Alice edited",
          updatedAt: 1_725_802_860_000,
          recordedByUserId: outsiderId,
          recordedByDisplayName: "forged",
          recordedByEmail: outsider.email
        })
      ], ledgerId)
    );

    assert.equal(updated.accepted[0].recordedByUserId, "22222222-2222-4222-8222-222222222222");
    assert.equal(updated.accepted[0].recordedByEmail, bob.email);
    assert.equal(updated.accepted[0].note, "Alice edited");
  });

  it("keeps creator provenance through idempotent retries and conflict responses", async () => {
    const syncId = "00000000-0000-4000-8000-000000000004";
    const created = await db.transaction((client) =>
      pushTransactionsWithClient(client, bob, [transaction(syncId)], ledgerId)
    );
    const serverVersion = created.accepted[0].serverVersion;
    const retried = await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [
        transaction(syncId, 25.5, 0, {
          recordedByUserId: outsiderId,
          recordedByDisplayName: "forged",
          recordedByEmail: outsider.email
        })
      ], ledgerId)
    );
    const freshEdit = await db.transaction((client) =>
      pushTransactionsWithClient(client, alice, [
        transaction(syncId, 26.0, serverVersion, { updatedAt: 1_725_802_870_000 })
      ], ledgerId)
    );
    const conflicted = await db.transaction((client) =>
      pushTransactionsWithClient(client, bob, [
        transaction(syncId, 27.0, serverVersion, { updatedAt: 1_725_802_880_000 })
      ], ledgerId)
    );

    assert.equal(retried.accepted[0].recordedByUserId, created.accepted[0].recordedByUserId);
    assert.equal(freshEdit.accepted[0].recordedByEmail, bob.email);
    assert.equal(conflicted.conflicts[0].recordedByUserId, created.accepted[0].recordedByUserId);
    assert.equal(conflicted.conflicts[0].recordedByEmail, bob.email);
  });

  it("leaves legacy rows explicitly unknown and does not backfill them during later edits", async () => {
    const syncId = "00000000-0000-4000-8000-000000000005";
    await db.database.query(
      `insert into ledger_transaction (owner_id, ledger_id, sync_id, payload)
       values ($1, $2, $3, $4::jsonb)`,
      [
        ledgerId,
        ledgerId,
        syncId,
        JSON.stringify({
          amount: 18.6,
          type: "EXPENSE",
          categoryId: 1,
          categoryName: "餐饮",
          categoryIcon: "🍜",
          categoryColor: "#AA5500",
          merchantName: "老店",
          note: "legacy",
          originalInput: null,
          date: 1_725_802_800_000,
          createdAt: 1_725_802_800_000,
          updatedAt: 1_725_802_800_000,
          source: "MANUAL",
          status: "CONFIRMED",
          aiConfidence: null
        })
      ]
    );

    const before = await pull(alice);
    const legacy = before.transactions.find((item) => item.syncId === syncId)!;
    assert.equal(legacy.recordedByUserId, null);
    assert.equal(legacy.recordedByDisplayName, null);
    assert.equal(legacy.recordedByEmail, null);

    const updated = await db.transaction((client) =>
      pushTransactionsWithClient(client, bob, [
        transaction(syncId, 19.2, legacy.serverVersion, {
          note: "edited later",
          updatedAt: 1_725_802_900_000
        })
      ], ledgerId)
    );
    assert.equal(updated.accepted[0].recordedByUserId, null);
    assert.equal(updated.accepted[0].recordedByDisplayName, null);
    assert.equal(updated.accepted[0].recordedByEmail, null);
  });

  it("uses the current cloud nickname when available and falls back after a member is removed", async () => {
    const syncId = "00000000-0000-4000-8000-000000000006";
    await db.database.query(
      `insert into account_profile (user_id, display_name, version)
       values ($1, 'Bob Cloud', 1)`,
      ["22222222-2222-4222-8222-222222222222"]
    );
    await db.transaction((client) =>
      pushTransactionsWithClient(client, bob, [transaction(syncId)], ledgerId)
    );

    const named = (await pull(alice)).transactions.find((item) => item.syncId === syncId)!;
    assert.equal(named.recordedByDisplayName, "Bob Cloud");
    assert.equal(named.recordedByEmail, bob.email);

    await db.database.query(
      "delete from ledger_member where ledger_id = $1 and member_id = $2",
      [ledgerId, "22222222-2222-4222-8222-222222222222"]
    );
    await db.database.query(
      "delete from account_profile where user_id = $1",
      ["22222222-2222-4222-8222-222222222222"]
    );

    const former = (await pull(alice)).transactions.find((item) => item.syncId === syncId)!;
    assert.equal(former.recordedByDisplayName, null);
    assert.equal(former.recordedByEmail, bob.email);
  });

  it("enforces ledger-scoped authorization on both writes and reads", async () => {
    await assert.rejects(
      db.transaction((client) =>
        pushTransactionsWithClient(
          client,
          outsider,
          [transaction("00000000-0000-4000-8000-000000000007")],
          ledgerId
        )
      ),
      LedgerAccessDeniedError
    );
    await assert.rejects(
      db.transaction((client) =>
        pullTransactionsWithClient(client, bob, 0, 10, otherOwnedLedgerId)
      ),
      LedgerAccessDeniedError
    );
  });

  it("keeps sync cursor ordering explicit through joined recorder metadata and pagination", async () => {
    for (let index = 1; index <= 7; index++) {
      const identity = index % 2 ? alice : bob;
      await db.transaction((client) => pushTransactionsWithClient(client, identity, [
        transaction(`00000000-0000-4000-8000-${String(100 + index).padStart(12, "0")}`)
      ], ledgerId));
    }
    let cursor = 0;
    const versions: number[] = [];
    let more = true;
    while (more) {
      const page = await db.transaction((client) => pullTransactionsWithClient(client, alice, cursor, 2, ledgerId));
      assert.ok(page.nextCursor > cursor);
      versions.push(...page.transactions.map((item) => item.serverVersion));
      cursor = page.nextCursor;
      more = page.hasMore;
    }
    assert.equal(versions.length, 7);
    assert.equal(new Set(versions).size, 7);
    assert.deepEqual(versions, [...versions].sort((left, right) => left - right));
    assert.ok(db.calls.some((call) => /order by selected\.server_version/.test(call.text)));
  });

  it("does not invent an author from an email snapshot with no valid creator identity", async () => {
    const item = transaction("00000000-0000-4000-8000-000000000009");
    const saved = await db.transaction((client) => pushTransactionsWithClient(client, alice, [item], ledgerId));
    await db.database.query(
      "update ledger_transaction set payload = jsonb_set(payload, '{recordedByUserId}', '\"invalid-id\"'::jsonb) where ledger_id = $1 and sync_id = $2",
      [ledgerId, saved.accepted[0].syncId]
    );
    const read = (await pull(alice)).transactions.find((row) => row.syncId === item.syncId)!;
    assert.equal(read.recordedByUserId, null);
    assert.equal(read.recordedByDisplayName, null);
    assert.equal(read.recordedByEmail, null);
  });

  it("allows an editor to attribute new transactions to another ledger participant and rejects non-members", async () => {
    const item = transaction("00000000-0000-4000-8000-000000000010");
    const parsed = pushRequestSchema.parse({
      transactions: [item],
      recordedByUserId: ledgerId
    });
    assert.equal(parsed.recordedByUserId, ledgerId);

    const saved = await db.transaction((client) =>
      pushTransactionsWithClient(client, bob, parsed.transactions, ledgerId, undefined, parsed.recordedByUserId)
    );
    assert.equal(saved.accepted[0].recordedByUserId, ledgerId);
    assert.equal(saved.accepted[0].recordedByEmail, alice.email);

    await assert.rejects(
      db.transaction((client) =>
        pushTransactionsWithClient(client, bob, [transaction("00000000-0000-4000-8000-000000000011")], ledgerId, undefined, outsiderId)
      ),
      InvalidRecordedByError
    );
  });

  it("lists all ledger participants (owner + members) for any authorized member", async () => {
    const result = await db.transaction((client) =>
      listLedgerParticipants(client, bob, ledgerId)
    );
    assert.ok(result.participants.length >= 2);
    const owner = result.participants.find((item) => item.userId === ledgerId);
    const editor = result.participants.find((item) => item.userId === "22222222-2222-4222-8222-222222222222");
    assert.equal(owner?.role, "OWNER");
    assert.equal(owner?.email, alice.email);
    assert.equal(editor?.role, "EDITOR");

    await assert.rejects(
      db.transaction((client) => listLedgerParticipants(client, outsider, ledgerId)),
      LedgerAccessDeniedError
    );
  });
});
