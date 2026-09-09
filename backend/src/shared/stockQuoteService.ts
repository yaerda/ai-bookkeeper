import {
  decimalUnits, marketDate, stockMarketInfo, stockPriceSchema, stockQuoteRequestSchema,
  stockQuoteUnavailable, validateRequestedQuote,
  type StockMarket, type StockQuote, type StockQuoteRequest
} from "./stockModels.js";

export interface StockQuoteDependencies {
  fetch: typeof globalThis.fetch;
  now: () => number;
  timeoutMs?: number;
  latestTtlMs?: number;
  historicalTtlMs?: number;
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw stockQuoteUnavailable();
  return value as Record<string, unknown>;
}
function price(value: unknown): string {
  if (typeof value !== "string" && typeof value !== "number") throw stockQuoteUnavailable();
  const parsed = stockPriceSchema.safeParse(String(value));
  if (!parsed.success) throw stockQuoteUnavailable();
  return parsed.data;
}
function name(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw stockQuoteUnavailable();
  const normalized = value.trim().replace(/\s+/g, " ");
  if (!normalized || normalized.length > 150 || /[\u0000-\u001f\u007f-\u009f\uD800-\uDFFF]/u.test(normalized)) {
    throw stockQuoteUnavailable();
  }
  return normalized;
}
function date(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw stockQuoteUnavailable();
  const parsed = new Date(`${value}T00:00:00Z`);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw stockQuoteUnavailable();
  return value;
}

export function dailyBarInstant(day: string, timeZone: StockQuote["timeZone"]): string {
  date(day);
  const target = Date.parse(`${day}T00:00:00Z`);
  let instant = target;
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23"
  });
  for (let i = 0; i < 3; i++) {
    const parts = formatter.formatToParts(instant);
    const get = (type: string) => parts.find((part) => part.type === type)!.value;
    const local = Date.parse(`${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}:${get("second")}Z`);
    const correction = target - local;
    instant += correction;
    if (!correction) break;
  }
  if (marketDate(instant, timeZone) !== day) throw stockQuoteUnavailable();
  // A daily bar supplies a calendar date, NOT a last-trade timestamp.
  return new Date(instant).toISOString();
}

function yahooSymbol(request: StockQuoteRequest): string {
  return request.market === "CN_SH" ? `${request.symbol}.SS`
    : request.market === "CN_SZ" ? `${request.symbol}.SZ`
    : request.market === "HK" ? `${request.symbol.replace(/^0(?=\d{4}$)/, "")}.HK`
    : request.symbol.replaceAll(".", "-");
}
const exchanges: Record<StockMarket, readonly string[]> = {
  CN_SH: ["SHH"], CN_SZ: ["SHZ"], HK: ["HKG"],
  US: ["NMS", "NGM", "NCM", "NYQ", "ASE", "PCX", "BTS", "BATS"]
};

export function parseYahooLatest(payload: unknown, request: StockQuoteRequest, fetchedAt: number): StockQuote {
  const chart = object(object(payload).chart);
  if (chart.error !== null || !Array.isArray(chart.result) || chart.result.length !== 1) throw stockQuoteUnavailable();
  const meta = object(object(chart.result[0]).meta);
  const info = stockMarketInfo[request.market];
  const seconds = meta.regularMarketTime;
  if (meta.symbol !== yahooSymbol(request) || meta.currency !== info.currency ||
      meta.exchangeTimezoneName !== info.timeZone ||
      !exchanges[request.market].includes(String(meta.exchangeName)) ||
      !["EQUITY", "ETF"].includes(String(meta.instrumentType)) ||
      typeof seconds !== "number" || !Number.isSafeInteger(seconds) || seconds <= 0 ||
      seconds * 1000 > fetchedAt + 60_000 || seconds * 1000 < fetchedAt - 14 * 86_400_000) {
    throw stockQuoteUnavailable();
  }
  const delay = meta.exchangeDataDelayedBy;
  if (delay !== undefined && delay !== null && (typeof delay !== "number" || !Number.isInteger(delay) || delay < 0 || delay > 1440)) {
    throw stockQuoteUnavailable();
  }
  return validateRequestedQuote({
    ...request, ...info, unitPrice: price(meta.regularMarketPrice),
    quotedAt: new Date(seconds * 1000).toISOString(), fetchedAt: new Date(fetchedAt).toISOString(),
    source: "Yahoo Finance regular-session quote (may be delayed)",
    name: name(meta.longName ?? meta.shortName), kind: "LATEST", delayMinutes: delay ?? null
  }, request, fetchedAt);
}

function tencentKey(request: StockQuoteRequest): string {
  return (request.market === "CN_SH" ? "sh" : request.market === "CN_SZ" ? "sz" : request.market === "HK" ? "hk" : "us") +
    (request.market === "US" ? request.symbol.replaceAll("-", ".") : request.symbol);
}

function tencentData(payload: unknown, key: string, request: StockQuoteRequest) {
  const root = object(payload);
  if (root.code !== 0) throw stockQuoteUnavailable();
  const data = object(object(root.data)[key]);
  if (data.qfqday !== undefined || data.hfqday !== undefined) throw stockQuoteUnavailable();
  const metadata = object(data.qt)[key];
  if (!Array.isArray(metadata) || !metadata.every((value) => typeof value === "string")) throw stockQuoteUnavailable();
  const fields = metadata as string[];
  const info = stockMarketInfo[request.market];
  let qualifiedKey = key;
  if (request.market === "US") {
    const base = request.symbol.replaceAll("-", ".");
    const suffix = fields[2]?.slice(base.length + 1);
    if (!fields[2]?.startsWith(`${base}.`) || !["OQ", "N", "AM", "A", "P"].includes(suffix) ||
        fields[35] !== "USD" || !["GP", "GP-ETF"].includes(fields[56])) throw stockQuoteUnavailable();
    qualifiedKey = `us${fields[2]}`;
  } else if (request.market === "HK") {
    if (fields[0] !== "100" || fields[2] !== request.symbol || fields[75] !== info.currency ||
        !["GP", "GP-FUND", "ETF"].includes(fields[63])) throw stockQuoteUnavailable();
  } else if (fields[0] !== (request.market === "CN_SH" ? "1" : "51") ||
      fields[2] !== request.symbol || fields[82] !== info.currency ||
      !["GP-A", "ETF"].includes(fields[61])) throw stockQuoteUnavailable();
  return { data, fields, qualifiedKey };
}

export function parseTencentMonthEnd(
  payload: unknown, key: string, request: StockQuoteRequest, fetchedAt: number
): StockQuote {
  const { data, fields, qualifiedKey } = tencentData(payload, key, request);
  if (request.market === "US" && key !== qualifiedKey) throw stockQuoteUnavailable();
  if (!Array.isArray(data.day) || data.day.length === 0 || data.day.length > 40) throw stockQuoteUnavailable();
  const [year, month] = request.month.split("-").map(Number);
  const end = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  let previous = "";
  let closingPrice = "";
  for (const row of data.day) {
    if (!Array.isArray(row) || row.length < 6) throw stockQuoteUnavailable();
    const day = date(row[0]);
    if (day <= previous || day < `${request.month}-01` || day > end) throw stockQuoteUnavailable();
    const [open, close, high, low] = row.slice(1, 5).map((value) => decimalUnits(price(value), 6));
    if (low > open || low > close || high < open || high < close || high < low) throw stockQuoteUnavailable();
    previous = day;
    closingPrice = price(row[2]);
  }
  if (Date.parse(end) - Date.parse(previous) > 14 * 86_400_000) throw stockQuoteUnavailable();
  return validateRequestedQuote({
    ...request, ...stockMarketInfo[request.market], unitPrice: closingPrice,
    quotedAt: dailyBarInstant(previous, stockMarketInfo[request.market].timeZone),
    fetchedAt: new Date(fetchedAt).toISOString(),
    source: "Tencent unadjusted daily close; timestamp represents bar date",
    name: name(fields[1]), kind: "MONTH_END", delayMinutes: null
  }, request, fetchedAt);
}

export function createStockQuoteService(dependencies: StockQuoteDependencies) {
  const cache = new Map<string, { quote: StockQuote; expiresAt: number }>();
  const pending = new Map<string, Promise<StockQuote>>();
  async function json(url: string, signal: AbortSignal): Promise<unknown> {
    const parsed = new URL(url);
    if (!["query1.finance.yahoo.com", "web.ifzq.gtimg.cn"].includes(parsed.hostname) ||
        parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password || parsed.hash) {
      throw stockQuoteUnavailable();
    }
    const response = await dependencies.fetch(url, {
      method: "GET", headers: { Accept: "application/json" }, redirect: "error", signal
    });
    if (!response.ok || !response.body || signal.aborted) {
      void response.body?.cancel().catch(() => undefined);
      throw stockQuoteUnavailable();
    }
    const reader = response.body.getReader();
    const cancel = () => { void reader.cancel().catch(() => undefined); };
    signal.addEventListener("abort", cancel, { once: true });
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let bytes = 0;
    let text = "";
    try {
      while (true) {
        signal.throwIfAborted();
        const next = await reader.read();
        signal.throwIfAborted();
        if (next.done) break;
        bytes += next.value.byteLength;
        if (bytes > 131_072) throw stockQuoteUnavailable();
        text += decoder.decode(next.value, { stream: true });
      }
      return JSON.parse(text + decoder.decode());
    } finally {
      signal.removeEventListener("abort", cancel);
      cancel();
      reader.releaseLock();
    }
  }
  async function load(request: StockQuoteRequest, historical: boolean): Promise<StockQuote> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => { controller.abort(); reject(stockQuoteUnavailable()); }, dependencies.timeoutMs ?? 8_000);
    });
    try {
      return await Promise.race([(async () => {
        if (!historical) {
          const payload = await json(
            `https://query1.finance.yahoo.com/v8/finance/chart/${yahooSymbol(request)}?interval=1d&range=5d`,
            controller.signal
          );
          return parseYahooLatest(payload, request, dependencies.now());
        }
        const [year, month] = request.month.split("-").map(Number);
        const end = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
        const url = (key: string) =>
          `https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${key},day,${request.month}-01,${end},40,`;
        let key = tencentKey(request);
        let payload = await json(url(key), controller.signal);
        const identified = tencentData(payload, key, request);
        if (request.market === "US") {
          key = identified.qualifiedKey;
          payload = await json(url(key), controller.signal);
        }
        return parseTencentMonthEnd(payload, key, request, dependencies.now());
      })(), timeout]);
    } catch {
      throw stockQuoteUnavailable();
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      controller.abort();
    }
  }
  return async (input: StockQuoteRequest): Promise<StockQuote> => {
    const request = stockQuoteRequestSchema.parse(input);
    const historical = request.month < marketDate(dependencies.now(), stockMarketInfo[request.market].timeZone).slice(0, 7);
    const key = JSON.stringify([request.market, request.symbol, request.month, historical]);
    const cached = cache.get(key);
    if (cached && cached.expiresAt > dependencies.now()) {
      return validateRequestedQuote(cached.quote, request, dependencies.now());
    }
    cache.delete(key);
    let operation = pending.get(key);
    if (!operation) {
      if (pending.size >= 8) throw stockQuoteUnavailable();
      operation = load(request, historical).then((quote) => {
        cache.set(key, {
          quote, expiresAt: dependencies.now() + (historical
            ? dependencies.historicalTtlMs ?? 6 * 3_600_000 : dependencies.latestTtlMs ?? 60_000)
        });
        while (cache.size > 128) cache.delete(cache.keys().next().value!);
        return quote;
      }).finally(() => pending.delete(key));
      pending.set(key, operation);
    }
    return validateRequestedQuote(await operation, request, dependencies.now());
  };
}

export const getStockQuote = createStockQuoteService({ fetch: globalThis.fetch, now: Date.now });
