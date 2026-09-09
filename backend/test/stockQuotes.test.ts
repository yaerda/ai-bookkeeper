import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  canonicalStockSymbol, stockPositionDraftSchema, stockPositionBalance, stockPriceSchema, stockSharesSchema,
  stockQuoteSchema, type StockMarket, type StockQuoteRequest
} from "../src/shared/stockModels.js";
import {
  createStockQuoteService, dailyBarInstant, parseTencentMonthEnd, parseYahooLatest
} from "../src/shared/stockQuoteService.js";
import { InventoryError } from "../src/shared/inventoryErrors.js";
import { quoteNow, tencentFixture, yahooFixture } from "./stockQuoteFixtures.js";

const current: StockQuoteRequest = { market: "US", symbol: "AAPL", month: "2026-09" };
const historical: StockQuoteRequest = { market: "US", symbol: "NVDA", month: "2024-05" };
const unavailable = (error: unknown) => error instanceof InventoryError &&
  error.status === 503 && error.code === "stock_quote_unavailable";

describe("stock identities and exact fractional-share accounting", () => {
  it("normalizes only bounded public ticker syntax and exact decimal share strings", () => {
    assert.equal(canonicalStockSymbol("HK", "700"), "00700");
    assert.equal(canonicalStockSymbol("US", " brk.b "), "BRK.B");
    assert.equal(canonicalStockSymbol("CN_SZ", "000001"), "000001");
    for (const [market, symbol] of [
      ["HK", "0"], ["HK", "123456"], ["CN_SH", "60051"], ["US", "https://host/path"],
      ["US", "AAPL?query=x"], ["US", "^GSPC"], ["US", "A/B"], ["US", "A,B"],
      ["US", "A;B"], ["US", "x".repeat(16)], ["US", "A--B"]
    ]) assert.equal(canonicalStockSymbol(market as StockMarket, symbol), undefined);
    assert.equal(stockSharesSchema.parse("00012.1234567800"), "12.12345678");
    assert.equal(stockSharesSchema.parse("0.00000001"), "0.00000001");
    assert.equal(stockSharesSchema.parse("999999999999.99999999"), "999999999999.99999999");
    for (const shares of [1, -1, "1e3", "-0", ".5", "1.", "1000000000000", "0.000000001", "NaN"]) {
      assert.equal(stockSharesSchema.safeParse(shares).success, false);
    }
    for (const unitPrice of ["0", "-1", "Infinity", "NaN", "100000000", "0.0000001"]) {
      assert.equal(stockPriceSchema.safeParse(unitPrice).success, false);
    }
    assert.equal(stockPositionDraftSchema.safeParse({ market: "US", symbol: "AAPL", shares: "1", quote: {} }).success, false);
  });

  it("multiplies scaled BigInts, rounds half up, preserves ESPP fractions and checks the rounded balance limit", () => {
    assert.equal(stockPositionBalance("2.5", "100.25"), "250.63");
    assert.equal(stockPositionBalance("1", "0.005"), "0.01");
    assert.equal(stockPositionBalance("1", "0.004999"), "0.00");
    assert.equal(stockPositionBalance("0.5", "0.01"), "0.01");
    assert.equal(stockPositionBalance("0.00000001", "99999999.999999"), "1.00");
    assert.equal(stockPositionBalance("999999999999.99999999", "0.000001"), "1000000.00");
    assert.equal(stockPositionBalance("0", "99999999.999999"), "0.00");
    assert.equal(stockPositionBalance("999999999999.99", "100"), "99999999999999.00");
    assert.throws(() => stockPositionBalance("999999999999.99999999", "100"), (error) =>
      error instanceof InventoryError && error.status === 400 && !error.message.includes("999999"));
  });
});

describe("verified public stock quote providers", () => {
  it("uses regular-session price and provider time, not chart bars, post-market values, or fetch time", () => {
    for (const request of [
      current, { market: "CN_SH", symbol: "600519", month: "2026-09" },
      { market: "CN_SZ", symbol: "000001", month: "2026-09" }, { market: "HK", symbol: "00700", month: "2026-09" }
    ] as StockQuoteRequest[]) {
      const quote = parseYahooLatest(yahooFixture(request), request, quoteNow);
      assert.equal(quote.unitPrice, "100.25");
      assert.equal(quote.quotedAt, "2026-09-04T07:00:00.000Z");
      assert.equal(quote.fetchedAt, new Date(quoteNow).toISOString());
      assert.equal(quote.delayMinutes, null);
      assert.equal(quote.kind, "LATEST");
      assert.equal(stockQuoteSchema.safeParse(quote).success, true);
    }
  });

  it("rejects wrong currency, symbol, market, asset kind, future/stale timestamps and malformed prices", () => {
    for (const override of [
      { symbol: "MSFT" }, { currency: "HKD" }, { exchangeName: "CCC" }, { instrumentType: "CRYPTOCURRENCY" },
      { exchangeTimezoneName: "Europe/London" }, { regularMarketPrice: 0 }, { regularMarketPrice: "Infinity" },
      { regularMarketTime: quoteNow / 1000 + 61 }, { regularMarketTime: quoteNow / 1000 - 15 * 86400 },
      { regularMarketTime: "1788505200" }, { exchangeDataDelayedBy: -1 }, { longName: "" }
    ]) {
      const payload = yahooFixture(current);
      Object.assign(payload.chart.result[0].meta, override);
      assert.throws(() => parseYahooLatest(payload, current, quoteNow), unavailable);
    }
    assert.throws(() => parseYahooLatest({ chart: { error: null, result: [] } }, current, quoteNow), unavailable);
    const delayed = yahooFixture(current);
    Object.assign(delayed.chart.result[0].meta, { exchangeDataDelayedBy: 15 });
    assert.equal(parseYahooLatest(delayed, current, quoteNow).delayMinutes, 15);
    Object.assign(delayed.chart.result[0].meta, { exchangeDataDelayedBy: null });
    assert.equal(parseYahooLatest(delayed, current, quoteNow).delayMinutes, null);
  });

  it("retains truly unadjusted historical closing prices and uses the bar's market-calendar date", () => {
    const quote = parseTencentMonthEnd(tencentFixture(historical, "usNVDA.OQ"), "usNVDA.OQ", historical, quoteNow);
    assert.equal(quote.unitPrice, "1096.33");
    assert.equal(quote.kind, "MONTH_END");
    assert.equal(quote.quotedAt, "2024-05-31T04:00:00.000Z");
    assert.match(quote.source, /unadjusted.*bar date/);
    assert.equal(dailyBarInstant("2024-01-31", "America/New_York"), "2024-01-31T05:00:00.000Z");
    assert.equal(dailyBarInstant("2024-05-31", "Asia/Hong_Kong"), "2024-05-30T16:00:00.000Z");
    const holiday = { ...historical, month: "2024-03" };
    const payload = tencentFixture(holiday, "usNVDA.OQ", [["2024-03-28", "903", "903", "910", "900", "1"]]);
    assert.equal(parseTencentMonthEnd(payload, "usNVDA.OQ", holiday, quoteNow).quotedAt, "2024-03-28T04:00:00.000Z");
  });

  it("requires verified raw day bars and identities; never substitutes adjusted or today's historical prices", () => {
    for (const mutate of [
      (data: Record<string, any>) => { data.qfqday = data.day; delete data.day; },
      (data: Record<string, any>) => { data.hfqday = data.day; },
      (data: Record<string, any>) => { data.day = []; },
      (data: Record<string, any>) => { data.day[1][0] = "2024-06-01"; },
      (data: Record<string, any>) => { data.day[1][0] = "2024-05-30"; },
      (data: Record<string, any>) => { data.day = [["2024-05-01", "1", "1", "1", "1", "1"]]; },
      (data: Record<string, any>) => { data.day[1][2] = "0"; },
      (data: Record<string, any>) => { data.day[1][2] = "9999"; },
      (data: Record<string, any>) => { data.qt["usNVDA.OQ"][2] = "MSFT.OQ"; },
      (data: Record<string, any>) => { data.qt["usNVDA.OQ"][35] = "CNY"; },
      (data: Record<string, any>) => { data.qt["usNVDA.OQ"][56] = "INDEX"; }
    ]) {
      const payload = tencentFixture(historical, "usNVDA.OQ");
      mutate(payload.data["usNVDA.OQ"]);
      assert.throws(() => parseTencentMonthEnd(payload, "usNVDA.OQ", historical, quoteNow), unavailable);
    }
    assert.throws(() => parseTencentMonthEnd(yahooFixture(current), "usNVDA.OQ", historical, quoteNow), unavailable);
  });

  it("uses fixed hosts and public input only, resolves validated US suffixes, and never freshens cached fetchedAt", async () => {
    let now = quoteNow;
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const get = createStockQuoteService({
      now: () => now, latestTtlMs: 100,
      fetch: async (url, init) => { calls.push({ url: String(url), init }); return Response.json(yahooFixture(current)); }
    });
    const [first, second] = await Promise.all([get(current), get(current)]);
    assert.equal(calls.length, 1);
    assert.deepEqual(first, second);
    first.unitPrice = "99";
    now += 50;
    const cached = await get(current);
    assert.equal(cached.unitPrice, "100.25");
    assert.equal(cached.fetchedAt, new Date(quoteNow).toISOString());
    now += 51;
    assert.equal((await get(current)).fetchedAt, new Date(now).toISOString());
    assert.equal(calls.length, 2);
    assert.equal(calls[0].url, "https://query1.finance.yahoo.com/v8/finance/chart/AAPL?interval=1d&range=5d");
    assert.deepEqual(calls[0].init?.headers, { Accept: "application/json" });
    assert.equal(calls[0].init?.body, undefined);
    assert.equal(calls[0].init?.redirect, "error");
    const historyCalls: string[] = [];
    const getHistory = createStockQuoteService({
      now: () => quoteNow, fetch: async (url) => {
        historyCalls.push(String(url));
        const qualified = String(url).includes("usNVDA.OQ,");
        return Response.json(tencentFixture(historical, qualified ? "usNVDA.OQ" : "usNVDA", qualified ? undefined : []));
      }
    });
    assert.equal((await getHistory(historical)).unitPrice, "1096.33");
    assert.deepEqual(historyCalls, [
      "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=usNVDA,day,2024-05-01,2024-05-31,40,",
      "https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=usNVDA.OQ,day,2024-05-01,2024-05-31,40,"
    ]);
  });

  it("supports the probed CN/HK stock and ETF metadata shapes", () => {
    for (const [market, symbol, key, typeIndex, instrumentType] of [
      ["CN_SH", "510300", "sh510300", 61, "ETF"],
      ["CN_SZ", "000001", "sz000001", 61, "GP-A"],
      ["HK", "02828", "hk02828", 63, "GP-FUND"]
    ] as const) {
      const request = { market, symbol, month: "2024-05" };
      const payload = tencentFixture(request, key, [["2024-05-31", "100", "100", "101", "99", "1"]]);
      payload.data[key].qt[key][typeIndex] = instrumentType;
      assert.equal(parseTencentMonthEnd(payload, key, request, quoteNow).unitPrice, "100");
      payload.data[key].qt[key][2] = "foreign";
      assert.throws(() => parseTencentMonthEnd(payload, key, request, quoteNow), unavailable);
    }
  });

  it("fails closed without caching transport/JSON/oversize failures, and cancels stalled bodies", async () => {
    let calls = 0;
    const get = createStockQuoteService({
      now: () => quoteNow, fetch: async () => ++calls === 1
        ? new Response("failure", { status: 429 }) : Response.json(yahooFixture(current))
    });
    await assert.rejects(() => get(current), unavailable);
    assert.equal((await get(current)).unitPrice, "100.25");
    for (const text of ["{", "x".repeat(131073)]) {
      const malformed = createStockQuoteService({ now: () => quoteNow, fetch: async () => new Response(text) });
      await assert.rejects(() => malformed(current), unavailable);
    }
    let cancelled = 0;
    const body = new ReadableStream<Uint8Array>({ cancel: () => { cancelled++; } });
    const stalled = createStockQuoteService({
      now: () => quoteNow, timeoutMs: 20, fetch: async () => new Response(body)
    });
    await assert.rejects(() => stalled(current), unavailable);
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(cancelled, 1);
    assert.equal(body.locked, false);
    const overloaded = createStockQuoteService({
      now: () => quoteNow, timeoutMs: 30, fetch: async () => new Promise<Response>(() => undefined)
    });
    const results = await Promise.allSettled(Array.from({ length: 9 }, (_, i) => overloaded({ ...current, symbol: `S${i}` })));
    assert.equal(results.filter((result) => result.status === "rejected" && unavailable(result.reason)).length, 9);
  });

  it("bounds cached instruments and uses latest actual quotes for future months rather than forecasting", async () => {
    let calls = 0;
    const get = createStockQuoteService({
      now: () => quoteNow, fetch: async (url) => {
        calls++;
        const symbol = new URL(String(url)).pathname.split("/").at(-1)!;
        return Response.json(yahooFixture({ ...current, symbol }));
      }
    });
    await get(current);
    for (let i = 0; i < 128; i++) await get({ ...current, symbol: `S${i}` });
    await get(current);
    assert.equal(calls, 130);
    const future = await get({ ...current, month: "2027-03" });
    assert.equal(future.kind, "LATEST");
    assert.equal(future.month, "2027-03");
    assert.equal(future.quotedAt, "2026-09-04T07:00:00.000Z");
  });

  it("does not turn a previously valid quote into a fresh quote through an overlong cache setting", async () => {
    let now = quoteNow;
    const get = createStockQuoteService({
      now: () => now, latestTtlMs: 30 * 86_400_000, fetch: async () => Response.json(yahooFixture(current))
    });
    const quote = await get(current);
    now += 15 * 86_400_000;
    await assert.rejects(() => get(current), unavailable);
    assert.equal(quote.fetchedAt, new Date(quoteNow).toISOString());
  });
});
