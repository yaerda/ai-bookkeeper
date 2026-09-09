import { z } from "zod";
import { InventoryError } from "./inventoryErrors.js";

export const stockMarkets = ["CN_SH", "CN_SZ", "HK", "US"] as const;
export type StockMarket = typeof stockMarkets[number];
export const stockMarketInfo = {
  CN_SH: { currency: "CNY", timeZone: "Asia/Shanghai" },
  CN_SZ: { currency: "CNY", timeZone: "Asia/Shanghai" },
  HK: { currency: "HKD", timeZone: "Asia/Hong_Kong" },
  US: { currency: "USD", timeZone: "America/New_York" }
} as const;

export function canonicalStockSymbol(market: StockMarket, value: string): string | undefined {
  const symbol = value.trim().toUpperCase();
  if ((market === "CN_SH" || market === "CN_SZ") && /^\d{6}$/.test(symbol)) return symbol;
  if (market === "HK" && /^\d{1,5}$/.test(symbol) && Number(symbol) > 0) return symbol.padStart(5, "0");
  if (market === "US" && symbol.length <= 15 && /^[A-Z][A-Z0-9]*(?:[.-][A-Z0-9]+)?$/.test(symbol)) return symbol;
  return undefined;
}

function decimalSchema(integerDigits: number, decimals: number, positive: boolean) {
  return z.string().max(64).trim().regex(/^\d+(?:\.\d+)?$/)
    .transform((value) => {
      const [whole, fraction = ""] = value.split(".");
      const normalizedWhole = whole.replace(/^0+(?=\d)/, "");
      const normalizedFraction = fraction.replace(/0+$/, "");
      return normalizedWhole + (normalizedFraction ? `.${normalizedFraction}` : "");
    }).refine((value) => {
      const [whole, fraction = ""] = value.split(".");
      return whole.length <= integerDigits && fraction.length <= decimals &&
        (!positive || /[1-9]/.test(value));
    });
}

export const stockSharesSchema = decimalSchema(12, 8, false);
export const stockPriceSchema = decimalSchema(8, 6, true);
const marketSchema = z.enum(stockMarkets);
const symbolSchema = z.string().max(32);
const monthSchema = z.string().regex(/^\d{4}-(?:0[1-9]|1[0-2])$/)
  .refine((value) => Number(value.slice(0, 4)) >= 1900 && Number(value.slice(0, 4)) <= 2200);
const validSymbol = (value: { market: StockMarket; symbol: string }) =>
  canonicalStockSymbol(value.market, value.symbol) !== undefined;
const normalizeSymbol = <T extends { market: StockMarket; symbol: string }>(value: T): T =>
  ({ ...value, symbol: canonicalStockSymbol(value.market, value.symbol)! });

export const stockPositionDraftSchema = z.object({
  market: marketSchema, symbol: symbolSchema, shares: stockSharesSchema
}).strict().refine(validSymbol).transform(normalizeSymbol);
export const stockQuoteRequestSchema = z.object({
  market: marketSchema, symbol: symbolSchema, month: monthSchema
}).strict().refine(validSymbol).transform(normalizeSymbol);
const instant = z.iso.datetime({ offset: true }).refine((value) => Number.isFinite(Date.parse(value)));
export const stockQuoteSchema = z.object({
  market: marketSchema,
  symbol: symbolSchema,
  month: monthSchema,
  currency: z.enum(["CNY", "HKD", "USD"]),
  unitPrice: stockPriceSchema,
  quotedAt: instant,
  fetchedAt: instant,
  source: z.string().trim().min(1).max(120),
  name: z.string().trim().min(1).max(150).nullable(),
  kind: z.enum(["LATEST", "MONTH_END"]),
  delayMinutes: z.number().int().min(0).max(1440).nullable(),
  timeZone: z.enum(["Asia/Shanghai", "Asia/Hong_Kong", "America/New_York"])
}).strict().refine((quote) =>
  canonicalStockSymbol(quote.market, quote.symbol) === quote.symbol &&
  quote.currency === stockMarketInfo[quote.market].currency &&
  quote.timeZone === stockMarketInfo[quote.market].timeZone &&
  Date.parse(quote.quotedAt) <= Date.parse(quote.fetchedAt) + 60_000
);

export type StockPositionDraft = z.infer<typeof stockPositionDraftSchema>;
export type StockQuoteRequest = z.infer<typeof stockQuoteRequestSchema>;
export type StockQuote = z.infer<typeof stockQuoteSchema>;
export interface StockPosition extends StockPositionDraft { quote: StockQuote }

export function decimalUnits(value: string, decimals: number): bigint {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(fraction.padEnd(decimals, "0"));
}

export function stockPositionBalance(shares: string, unitPrice: string): string {
  const product = decimalUnits(stockSharesSchema.parse(shares), 8) *
    decimalUnits(stockPriceSchema.parse(unitPrice), 6);
  const cents = (product + 500_000_000_000n) / 1_000_000_000_000n;
  if (cents > 9_999_999_999_999_999n) {
    throw new InventoryError(400, "stock_value_out_of_range", "The stock valuation exceeds the inventory entry limit.");
  }
  return `${cents / 100n}.${String(cents % 100n).padStart(2, "0")}`;
}

export function marketDate(instantMs: number, timeZone: StockQuote["timeZone"]): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(new Date(instantMs));
  const get = (type: string) => parts.find((part) => part.type === type)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

export function stockQuoteUnavailable(): InventoryError {
  return new InventoryError(
    503, "stock_quote_unavailable",
    "A verified stock price is unavailable. Retain the previous valuation or switch explicitly to manual valuation."
  );
}

export function validateRequestedQuote(value: unknown, request: StockQuoteRequest, now: number): StockQuote {
  const parsed = stockQuoteSchema.safeParse(value);
  if (!parsed.success) throw stockQuoteUnavailable();
  const quote = parsed.data;
  const quoteMonth = marketDate(Date.parse(quote.quotedAt), quote.timeZone).slice(0, 7);
  const historical = request.month < marketDate(now, quote.timeZone).slice(0, 7);
  if (quote.market !== request.market || quote.symbol !== request.symbol || quote.month !== request.month ||
      Date.parse(quote.fetchedAt) > now + 60_000 || Date.parse(quote.quotedAt) > now + 60_000 ||
      (quote.kind === "LATEST" && Date.parse(quote.quotedAt) < now - 14 * 86_400_000) || quoteMonth > request.month ||
      quote.kind !== (historical ? "MONTH_END" : "LATEST") ||
      (historical && quoteMonth !== request.month)) throw stockQuoteUnavailable();
  return quote;
}
