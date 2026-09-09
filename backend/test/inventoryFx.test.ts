import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { InventoryError } from "../src/shared/inventoryErrors.js";
import { createInventoryFxService, inventoryFxRequestedDate } from "../src/shared/inventoryFx.js";

const now = Date.parse("2026-09-06T23:30:00Z");
const provider = { amount: 1, base: "CNY", date: "2026-09-04", rates: { HKD: 1.1683, USD: 0.14901 } };
const unavailable = (error: unknown) => error instanceof InventoryError &&
  error.status === 503 && error.code === "fx_unavailable";

describe("dated ECB inventory reference rates", () => {
  it("uses UTC month ends capped to today, including leap years and future months", () => {
    assert.equal(inventoryFxRequestedDate("2026-09", now), "2026-09-06");
    assert.equal(inventoryFxRequestedDate("2026-12", now), "2026-09-06");
    assert.equal(inventoryFxRequestedDate("2026-08", now), "2026-08-31");
    assert.equal(inventoryFxRequestedDate("2024-02", now), "2024-02-29");
    assert.equal(inventoryFxRequestedDate("2025-02", now), "2025-02-28");
    assert.throws(() => inventoryFxRequestedDate("2026-09-01", now));
  });

  it("uses only the fixed public provider URL/currencies and returns actual dated decimal strings", async () => {
    const calls: Array<[RequestInfo | URL, RequestInit | undefined]> = [];
    const getRates = createInventoryFxService({
      now: () => now,
      fetch: async (url, init) => {
        calls.push([url, init]);
        return Response.json(provider);
      }
    });
    const result = await getRates("2026-09");
    assert.deepEqual(result, {
      base: "CNY", source: "ECB reference rates via Frankfurter v1",
      requestedDate: "2026-09-06", date: "2026-09-04",
      rates: { CNY: "1", HKD: "1.1683", USD: "0.14901" }
    });
    assert.equal(calls[0][0], "https://api.frankfurter.dev/v1/2026-09-06?base=CNY&symbols=HKD,USD");
    assert.deepEqual(calls[0][1]?.headers, { Accept: "application/json" });
    assert.equal(calls[0][1]?.redirect, "error");
    assert.equal(calls[0][1]?.method, "GET");
    assert.equal(calls[0][1]?.body, undefined);
    assert.equal(new Headers(calls[0][1]?.headers).has("authorization"), false);
  });

  it("coalesces public requests, isolates returned objects, and expires even current-day cache entries", async () => {
    let time = now;
    let calls = 0;
    const getRates = createInventoryFxService({
      now: () => time, cacheTtlMs: 1000,
      fetch: async () => { calls++; return Response.json(provider); }
    });
    const [first, second] = await Promise.all([getRates("2026-09"), getRates("2026-10")]);
    assert.equal(calls, 1);
    first.rates.HKD = "999";
    assert.equal(second.rates.HKD, "1.1683");
    assert.equal((await getRates("2026-09")).rates.HKD, "1.1683");
    assert.equal(calls, 1);
    time += 1000;
    await getRates("2026-09");
    assert.equal(calls, 2);
    time = Date.parse("2026-09-07T00:00:00Z");
    assert.equal((await getRates("2026-09")).requestedDate, "2026-09-07");
    assert.equal(calls, 3);
  });

  it("rejects wrong bases, future or impossible dates, invalid and missing rates without inventing conversions", async () => {
    const invalidPayloads: unknown[] = [
      null, [], { ...provider, base: "EUR" }, { ...provider, amount: 2 },
      { ...provider, date: "2026-09-07" }, { ...provider, date: "2026-02-30" },
      { ...provider, date: "2026-9-4" }, { ...provider, date: null },
      { ...provider, rates: null }, { ...provider, rates: [] }, { ...provider, rates: { HKD: 1 } }
    ];
    for (const rate of [null, false, 0, -1, "NaN", "Infinity", "1e9", "0.000000000000001", 1000000, "", " 1", "1."]) {
      invalidPayloads.push({ ...provider, rates: { HKD: rate, USD: 0.14901 } });
    }
    for (const payload of invalidPayloads) {
      const getRates = createInventoryFxService({ now: () => now, fetch: async () => Response.json(payload) });
      await assert.rejects(() => getRates("2026-09"), unavailable);
    }
    const historical = createInventoryFxService({ now: () => now, fetch: async () => Response.json(provider) });
    await assert.rejects(() => historical("2026-08"), unavailable);
  });

  it("does not cache provider failures, malformed JSON, oversized bodies, or nonfinite JSON numbers", async () => {
    let calls = 0;
    const getRates = createInventoryFxService({
      now: () => now,
      fetch: async () => ++calls === 1
        ? new Response("unavailable", { status: 429 })
        : Response.json(provider)
    });
    await assert.rejects(() => getRates("2026-09"), unavailable);
    assert.equal((await getRates("2026-09")).rates.USD, "0.14901");
    assert.equal(calls, 2);
    for (const text of [
      "{", "x".repeat(16_385),
      '{"base":"CNY","date":"2026-09-04","rates":{"HKD":1e999,"USD":0.14901}}'
    ]) {
      const malformed = createInventoryFxService({ now: () => now, fetch: async () => new Response(text) });
      await assert.rejects(() => malformed("2026-09"), unavailable);
    }
    const failed = createInventoryFxService({
      now: () => now, fetch: async () => { throw new Error("private upstream diagnostics"); }
    });
    await assert.rejects(() => failed("2026-09"), (error) => unavailable(error) &&
      !String(error).includes("private upstream diagnostics"));
  });

  it("has a bounded deadline even for a provider that ignores abort, and bounds stalled body reads", async () => {
    let signal: AbortSignal | null | undefined;
    const never = createInventoryFxService({
      now: () => now, timeoutMs: 20,
      fetch: async (_url, init) => {
        signal = init?.signal;
        return new Promise<Response>(() => undefined);
      }
    });
    await assert.rejects(() => never("2026-09"), unavailable);
    assert.equal(signal?.aborted, true);
    const stalledBody = createInventoryFxService({
      now: () => now, timeoutMs: 20,
      fetch: async () => new Response(new ReadableStream())
    });
    await assert.rejects(() => stalledBody("2026-09"), unavailable);
  });

  it("cancels stalled provider bodies and releases their readers when the deadline aborts", async () => {
    let cancelled = 0;
    const body = new ReadableStream<Uint8Array>({ cancel: () => { cancelled++; } });
    const getRates = createInventoryFxService({
      now: () => now, timeoutMs: 20, fetch: async () => new Response(body)
    });
    await assert.rejects(() => getRates("2026-09"), unavailable);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(cancelled, 1);
    assert.equal(body.locked, false);
  });

  it("bounds the public cache and concurrent distinct requests", async () => {
    let calls = 0;
    const getRates = createInventoryFxService({
      now: () => now,
      fetch: async (url) => {
        calls++;
        const date = String(url).match(/v1\/(\d{4}-\d{2}-\d{2})/)![1];
        return Response.json({ ...provider, date });
      }
    });
    await getRates("2000-01");
    for (let year = 2001; year <= 2032; year++) {
      await getRates(`${year <= 2026 ? year : year - 40}-02`);
    }
    await getRates("2000-01");
    assert.equal(calls, 34);

    const overloaded = createInventoryFxService({
      now: () => now, timeoutMs: 30, fetch: async () => new Promise<Response>(() => undefined)
    });
    const requests = Array.from({ length: 9 }, (_item, index) => overloaded(`2025-${String(index + 1).padStart(2, "0")}`));
    const results = await Promise.allSettled(requests);
    assert.equal(results.filter((result) => result.status === "rejected" && unavailable(result.reason)).length, 9);
  });
});
