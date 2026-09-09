import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { TableClient } from "@azure/data-tables";
import { defaultAiLimits } from "../src/shared/aiConfig.js";
import { AiError } from "../src/shared/aiErrors.js";
import { aiQuotaPartition, createAiQuotaReservation, tableAiQuotaStore, type AiQuotaInput } from "../src/shared/aiQuota.js";
import { aiAccountId, aiLedgerId, aiRequestId, MemoryAiQuotaStore, newAiRequestId, quotaConflict } from "./aiTestSupport.js";

const base: AiQuotaInput = {
  accountId: aiAccountId, ledgerId: aiLedgerId, requestId: aiRequestId, limits: { ...defaultAiLimits }
};
function fixture() {
  const store = new MemoryAiQuotaStore();
  const clock = { now: Date.parse("2026-09-07T12:00:00Z") };
  const reserve = createAiQuotaReservation({ store, now: () => clock.now, pause: async () => undefined });
  return { store, clock, reserve };
}
function status(expected: number) { return (error: unknown) => error instanceof AiError && error.status === expected; }

describe("durable atomic Table quota reservations", () => {
  it("atomically creates three day counters and a reservation in one partition without raw account/ledger IDs", async () => {
    const f = fixture();
    await f.reserve(base);
    assert.equal(f.store.rows.size, 4);
    assert.equal(f.store.batches[0].length, 4);
    assert.ok(f.store.batches[0].every(([kind, entity]) => kind === "create" && entity.partitionKey === aiQuotaPartition));
    assert.ok([...f.store.rows.values()].filter((row) => row.kind === "counter").every((row) => row.count === 1));
    const serialized = JSON.stringify([...f.store.rows.values()]);
    assert.ok(!serialized.includes(aiAccountId) && !serialized.includes(aiLedgerId) && !serialized.includes(aiRequestId));
    assert.doesNotMatch(serialized, /image|prompt|amount|merchant|note|data:/);
  });

  it("does not duplicate requests under concurrency or across UTC days and ledger changes", async () => {
    const f = fixture();
    const results = await Promise.allSettled(Array.from({ length: 12 }, () => f.reserve(base)));
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    for (const result of results.filter((result) => result.status === "rejected")) {
      assert.equal((result.reason as AiError).status, 409);
    }
    f.clock.now += 86_400_000;
    await assert.rejects(f.reserve({ ...base, ledgerId: aiAccountId }), status(409));
    assert.equal(f.store.rows.size, 4);
    assert.ok([...f.store.rows.values()].filter((row) => row.kind === "counter").every((row) => row.count === 1));
  });

  it("uses conditional ETags on updates and retries bounded conflicts without partial counters", async () => {
    const f = fixture();
    await f.reserve(base);
    let conflicts = 0;
    f.store.beforeCommit = () => { if (conflicts++ < 2) throw quotaConflict(412); };
    await f.reserve({ ...base, requestId: newAiRequestId() });
    assert.equal(conflicts, 3);
    const last = f.store.batches.at(-1)!;
    assert.equal(last[0][0], "create");
    assert.ok(last.slice(1).every((action) => action[0] === "update" && action[2] === "Replace" &&
      action[3]?.etag && action[3].etag !== "*"));
    assert.ok([...f.store.rows.values()].filter((row) => row.kind === "counter").every((row) => row.count === 2));
    f.store.beforeCommit = () => { throw quotaConflict(409); };
    const before = f.store.batches.length;
    await assert.rejects(f.reserve({ ...base, requestId: newAiRequestId() }), status(503));
    assert.equal(f.store.batches.length - before, 5);
    assert.ok([...f.store.rows.values()].filter((row) => row.kind === "counter").every((row) => row.count === 2));
  });

  it("enforces each cap, returns UTC Retry-After and admits new requests on the next day", async () => {
    for (const cap of ["perAccountDaily", "perLedgerDaily", "globalDaily"] as const) {
      const f = fixture();
      const input = { ...base, limits: { ...base.limits, [cap]: 1 } };
      await f.reserve(input);
      const before = f.store.rows.size;
      await assert.rejects(f.reserve({ ...input, requestId: newAiRequestId() }), (error: unknown) => {
        assert.ok(error instanceof AiError);
        assert.equal(error.status, 429);
        assert.equal(error.retryAfterSeconds, 43_200);
        return true;
      });
      assert.equal(f.store.rows.size, before);
      f.clock.now += 86_400_000;
      await f.reserve({ ...input, requestId: newAiRequestId() });
      await assert.rejects(f.reserve(input), status(409));
    }
  });

  it("shares the global cap across callers and never exceeds it during concurrency", async () => {
    const f = fixture();
    const results = await Promise.allSettled(Array.from({ length: 12 }, () =>
      f.reserve({ ...base, accountId: newAiRequestId(), requestId: newAiRequestId(), limits: { ...base.limits, globalDaily: 1 } })
    ));
    assert.equal(results.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal([...f.store.rows.values()].find((row) => row.rowKey.endsWith(":global"))?.count, 1);
    assert.equal(f.store.rows.size, 4, "Losing batches must not leave caller/ledger counters behind");
  });

  it("fails closed on reads, missing tables, corrupt counters, ambiguous commits and timeouts", async () => {
    const f = fixture();
    const down = createAiQuotaReservation({ store: {
      read: async () => { throw quotaConflict(403); }, commit: async () => { assert.fail("No commit"); }
    }, now: () => f.clock.now });
    await assert.rejects(down(base), status(503));
    await f.reserve(base);
    const row = [...f.store.rows.values()].find((entity) => entity.kind === "counter")!;
    row.etag = "*";
    await assert.rejects(f.reserve({ ...base, requestId: newAiRequestId() }), status(503));
    const ambiguous = fixture();
    const commit = ambiguous.store.commit.bind(ambiguous.store);
    ambiguous.store.commit = async (actions) => { await commit(actions); throw new Error("Response lost"); };
    await assert.rejects(ambiguous.reserve(base), status(503));
    assert.equal(ambiguous.store.batches.length, 1);
    await assert.rejects(ambiguous.reserve(base), status(409));
    const stalled = createAiQuotaReservation({ store: {
      read: () => new Promise(() => undefined), commit: async () => { assert.fail("No commit"); }
    }, now: () => f.clock.now, timeoutMs: 10 });
    await assert.rejects(stalled(base), status(503));
  });

  it("recomputes day counters after a conflicting attempt crosses midnight", async () => {
    const f = fixture();
    f.clock.now = Date.parse("2026-09-07T23:59:59Z");
    let first = true;
    f.store.beforeCommit = () => {
      if (first) { first = false; f.clock.now += 2000; throw quotaConflict(412); }
    };
    await f.reserve(base);
    assert.ok([...f.store.rows.values()].filter((row) => row.kind === "counter").every((row) => row.rowKey.includes("2026-09-08")));
    await assert.rejects(f.reserve(base), status(409));
  });

  it("uses only selected Table entity fields and never creates a missing table", async () => {
    const calls: unknown[] = [];
    const client = {
      getEntity: async (...args: unknown[]) => { calls.push(args); throw Object.assign(quotaConflict(404), { code: "TableNotFound" }); },
      submitTransaction: async () => { assert.fail("Missing table must fail closed"); }
    } as unknown as Pick<TableClient, "getEntity" | "submitTransaction">;
    const adapter = tableAiQuotaStore(client);
    await assert.rejects(adapter.read("row", new AbortController().signal));
    assert.deepEqual((calls[0] as unknown[])[2], {
      abortSignal: (calls[0] as [unknown, unknown, { abortSignal: AbortSignal }])[2].abortSignal,
      queryOptions: { select: ["kind", "count"] }
    });
  });
});
