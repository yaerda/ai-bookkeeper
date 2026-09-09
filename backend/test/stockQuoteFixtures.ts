import { stockMarketInfo, type StockQuoteRequest } from "../src/shared/stockModels.js";

export const quoteNow = Date.parse("2026-09-06T14:00:00Z");
export function yahooFixture(request: StockQuoteRequest) {
  const info = stockMarketInfo[request.market];
  return { chart: { error: null, result: [{ meta: {
    symbol: request.market === "US" ? request.symbol.replaceAll(".", "-")
      : request.market === "HK" ? `${request.symbol.replace(/^0(?=\d{4}$)/, "")}.HK`
      : `${request.symbol}.${request.market === "CN_SH" ? "SS" : "SZ"}`,
    currency: info.currency, exchangeTimezoneName: info.timeZone,
    exchangeName: { CN_SH: "SHH", CN_SZ: "SHZ", HK: "HKG", US: "NMS" }[request.market],
    instrumentType: "EQUITY", regularMarketTime: Date.parse("2026-09-04T07:00:00Z") / 1000,
    regularMarketPrice: 100.25, postMarketPrice: 999, fulldayPrice: 888, longName: "Public instrument"
  }, indicators: { quote: [{ close: [10] }] } }] } };
}

// Distilled public Tencent response shape; NVIDIA's pre-June-2024 split price is unadjusted.
export function tencentFixture(
  request: StockQuoteRequest,
  key: string,
  days: unknown[][] = [["2024-05-30", "1146.500", "1105.000", "1158.190", "1096.630", "48735033.000"],
    ["2024-05-31", "1125.200", "1096.330", "1127.170", "1069.400", "61326250.000"]]
) {
  const fields = Array<string>(87).fill("");
  fields[1] = "Public instrument";
  if (request.market === "US") {
    fields[0] = "delay"; fields[2] = `${request.symbol.replaceAll("-", ".")}.OQ`;
    fields[35] = "USD"; fields[56] = "GP";
  } else if (request.market === "HK") {
    fields[0] = "100"; fields[2] = request.symbol; fields[75] = "HKD"; fields[63] = "GP";
  } else {
    fields[0] = request.market === "CN_SH" ? "1" : "51"; fields[2] = request.symbol;
    fields[82] = "CNY"; fields[61] = "GP-A";
  }
  return { code: 0, msg: "", data: { [key]: { day: days, qt: { [key]: fields }, version: "16" } } };
}
