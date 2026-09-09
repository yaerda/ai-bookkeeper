import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  decideSync,
  pushRequestSchema,
  type ClientTransaction,
  type StoredTransaction
} from "../src/shared/models.js";

const incoming: ClientTransaction = {
  syncId: "0ec11d58-589d-40c5-bc30-e4524b539a2c",
  serverVersion: 0,
  amount: 12.5,
  type: "EXPENSE",
  categoryId: 1,
  categoryName: "餐饮",
  categoryIcon: null,
  categoryColor: null,
  merchantName: "商店",
  note: null,
  originalInput: null,
  date: 1_700_000_000_000,
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
  source: "MANUAL",
  status: "CONFIRMED",
  aiConfidence: null,
  deletedAt: null
};

const stored: StoredTransaction = {
  syncId: incoming.syncId,
  serverVersion: 7,
  payload: {
    amount: incoming.amount,
    type: incoming.type,
    categoryId: incoming.categoryId,
    categoryName: incoming.categoryName,
    categoryIcon: incoming.categoryIcon,
    categoryColor: incoming.categoryColor,
    merchantName: incoming.merchantName,
    note: incoming.note,
    originalInput: incoming.originalInput,
    date: incoming.date,
    createdAt: incoming.createdAt,
    updatedAt: incoming.updatedAt,
    source: incoming.source,
    status: incoming.status,
    aiConfidence: incoming.aiConfidence
  },
  deletedAt: null,
  recordedByUserId: null,
  recordedByDisplayName: null,
  recordedByEmail: null
};

describe("pushRequestSchema", () => {
  it("accepts positive amounts and explicit transaction direction", () => {
    assert.equal(
      pushRequestSchema.parse({ transactions: [incoming] })
        .transactions[0].type,
      "EXPENSE"
    );
  });

  it("rejects negative amounts", () => {
    assert.throws(() => pushRequestSchema.parse({
      transactions: [{ ...incoming, amount: -1 }]
    }));
  });

  it("accepts read-only recorded-by fields without trusting them as writable payload", () => {
    const parsed = pushRequestSchema.parse({
      transactions: [{
        ...incoming,
        recordedByUserId: "11111111-1111-4111-8111-111111111111",
        recordedByDisplayName: "Cloud Name",
        recordedByEmail: "writer@example.test"
      }]
    });
    assert.deepEqual(parsed.transactions[0], incoming);
    assert.equal("recordedByUserId" in parsed.transactions[0], false);
    assert.equal("recordedByDisplayName" in parsed.transactions[0], false);
    assert.equal("recordedByEmail" in parsed.transactions[0], false);
  });
});

describe("decideSync", () => {
  it("accepts a retried identical create idempotently", () => {
    assert.equal(decideSync(stored, incoming), "idempotent");
  });

  it("rejects a stale conflicting update", () => {
    assert.equal(
      decideSync(stored, { ...incoming, amount: 99 }),
      "conflict"
    );
  });

  it("allows an update based on the current server version", () => {
    assert.equal(
      decideSync(stored, { ...incoming, serverVersion: 7, amount: 99 }),
      "update"
    );
  });

  it("ignores read-only recorded-by fields when deciding idempotent retries", () => {
    assert.equal(
      decideSync(stored, {
        ...incoming,
        recordedByUserId: "11111111-1111-4111-8111-111111111111",
        recordedByDisplayName: "Forged Name",
        recordedByEmail: "forged@example.test"
      }),
      "idempotent"
    );
  });
});
