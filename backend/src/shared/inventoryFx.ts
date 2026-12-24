import { InventoryError } from "./inventoryErrors.js";
import { inventoryMonthSchema, type InventoryFxRates } from "./inventoryModels.js";
import { projectDateSchema } from "./projectModels.js";

export interface InventoryFxDependencies {
  fetch: typeof globalThis.fetch;
  now: () => number;
  timeoutMs?: number;
  cacheTtlMs?: number;
}

function unavailable(): InventoryError {
  return new InventoryError(
    503, "fx_unavailable", "Reference exchange rates are unavailable. Use original currencies or retry."
  );
}

export function inventoryFxRequestedDate(month: string, now: number): string {
  inventoryMonthSchema.parse(month);
  const [year, monthNumber] = month.split("-").map(Number);
  const monthEnd = new Date(Date.UTC(year, monthNumber, 0)).toISOString().slice(0, 10);
  const today = new Date(now).toISOString().slice(0, 10);
  return monthEnd < today ? monthEnd : today;
}

function validDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

function rateString(value: unknown): string {
  if (typeof value !== "number" && typeof value !== "string") throw unavailable();
  const text = String(value);
  if (!/^(?:0|[1-9]\d{0,5})(?:\.\d{1,14})?$/.test(text) ||
      !Number.isFinite(Number(text)) || Number(text) <= 0) {
    throw unavailable();
  }
  return text;
}

async function readRateResponse(
  response: Response, requestedDate: string, signal: AbortSignal
): Promise<InventoryFxRates> {
  if (!response.ok || !response.body || signal.aborted) {
    void response.body?.cancel().catch(() => undefined);
    throw unavailable();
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
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > 16_384) throw unavailable();
      text += decoder.decode(chunk.value, { stream: true });
    }
    text += decoder.decode();
  } finally {
    signal.removeEventListener("abort", cancel);
    cancel();
    reader.releaseLock();
  }
  const data: unknown = JSON.parse(text);
  if (typeof data !== "object" || data === null || Array.isArray(data)) throw unavailable();
  const payload = data as Record<string, unknown>;
  if (payload.base !== "CNY" || (payload.amount !== undefined && payload.amount !== 1) ||
      !validDate(payload.date) || payload.date > requestedDate ||
      typeof payload.rates !== "object" || payload.rates === null || Array.isArray(payload.rates)) {
    throw unavailable();
  }
  const rates = payload.rates as Record<string, unknown>;
  return {
    base: "CNY",
    source: "ECB reference rates via Frankfurter v1",
    requestedDate,
    date: payload.date,
    rates: { CNY: "1", HKD: rateString(rates.HKD), USD: rateString(rates.USD) }
  };
}

export function createDatedFxService(dependencies: InventoryFxDependencies) {
  const cache = new Map<string, { value: InventoryFxRates; expiresAt: number }>();
  const pending = new Map<string, Promise<InventoryFxRates>>();
  const timeoutMs = dependencies.timeoutMs ?? 5_000;
  const cacheTtlMs = dependencies.cacheTtlMs ?? 15 * 60 * 1_000;
  const copy = (value: InventoryFxRates): InventoryFxRates => ({ ...value, rates: { ...value.rates } });

  async function load(requestedDate: string): Promise<InventoryFxRates> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(unavailable());
      }, timeoutMs);
    });
    try {
      const result = await Promise.race([
        (async () => {
          const response = await dependencies.fetch(
            `https://api.frankfurter.dev/v1/${requestedDate}?base=CNY&symbols=HKD,USD`,
            { method: "GET", headers: { Accept: "application/json" }, redirect: "error", signal: controller.signal }
          );
          return readRateResponse(response, requestedDate, controller.signal);
        })(),
        deadline
      ]);
      cache.set(requestedDate, { value: result, expiresAt: dependencies.now() + cacheTtlMs });
      while (cache.size > 32) cache.delete(cache.keys().next().value!);
      return result;
    } catch {
      throw unavailable();
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      controller.abort();
    }
  }

  return async (date: string): Promise<InventoryFxRates> => {
    const selectedDate = projectDateSchema.unwrap().parse(date);
    const today = new Date(dependencies.now()).toISOString().slice(0, 10);
    const requestedDate = selectedDate < today ? selectedDate : today;
    const cached = cache.get(requestedDate);
    if (cached && cached.expiresAt > dependencies.now()) return { ...copy(cached.value), requestedDate: selectedDate };
    cache.delete(requestedDate);
    let operation = pending.get(requestedDate);
    if (!operation) {
      if (pending.size >= 8) throw unavailable();
      operation = load(requestedDate).finally(() => pending.delete(requestedDate));
      pending.set(requestedDate, operation);
    }
    return { ...copy(await operation), requestedDate: selectedDate };
  };
}

export function createInventoryFxService(dependencies: InventoryFxDependencies) {
  const getRates = createDatedFxService(dependencies);
  return (month: string) => getRates(inventoryFxRequestedDate(month, dependencies.now()));
}

export const getDatedFxRates = createDatedFxService({ fetch: globalThis.fetch, now: Date.now });
export const getInventoryFxRates = (month: string) => getDatedFxRates(inventoryFxRequestedDate(month, Date.now()));
