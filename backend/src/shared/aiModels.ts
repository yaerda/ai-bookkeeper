import { randomUUID } from "node:crypto";
import { z } from "zod";
import { aiUuidSchema, type AiLimits } from "./aiConfig.js";
import type { LedgerCategory } from "./categoryModels.js";
import { invalidAiResult } from "./aiErrors.js";
import type { LedgerRole } from "./ledgerAccess.js";

export interface AiAccess {
  accountId: string;
  ledgerId: string;
  role: LedgerRole;
  configured: boolean;
  allowed: boolean;
  grants: { account: boolean; ledger: boolean };
  blockedReason: "SERVICE_DISABLED" | "SERVICE_UNCONFIGURED" | "READ_ONLY" | "NOT_GRANTED" | null;
  limits: AiLimits;
}

export function validAiDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || value < "1900-01-01" || value > "2100-12-31") return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export const aiExtractRequestSchema = z.object({
  requestId: aiUuidSchema,
  image: z.object({
    mimeType: z.enum(["image/jpeg", "image/png", "image/webp"]),
    data: z.string()
  }).strict(),
  clientDate: z.string().refine(validAiDate)
}).strict();
export type AiExtractRequest = z.infer<typeof aiExtractRequestSchema>;

export interface AiDraftItem {
  id: string;
  amount: string | null;
  type: "INCOME" | "EXPENSE";
  categoryId: number | null;
  categoryName: string | null;
  merchantName: string | null;
  note: string | null;
  date: string | null;
  confidence: number;
  warnings: string[];
}

export interface AiExtraction {
  requestId: string;
  ledgerId: string;
  source: "AZURE_OPENAI";
  summary: { amount: string | null; type: "INCOME" | "EXPENSE" | "MIXED" | null };
  items: AiDraftItem[];
  warnings: string[];
}

const currencySchema = z.string().regex(/^[A-Z]{3}$/).nullable()
  .transform((value) => value === "RMB" ? "CNY" : value);
const currencyConfidenceSchema = z.number().finite().min(0).max(1);

const rawItemSchema = z.object({
  kind: z.enum(["ITEM", "TOTAL", "DISCOUNT"]),
  amount: z.string().max(32).nullable(),
  currency: currencySchema,
  currencyConfidence: currencyConfidenceSchema,
  type: z.enum(["INCOME", "EXPENSE"]),
  categoryName: z.string().max(100).nullable(),
  merchantName: z.string().max(160).nullable(),
  note: z.string().max(240).nullable(),
  date: z.string().max(32).nullable(),
  confidence: z.number().finite().min(0).max(1)
}).strict();

export function aiModelOutputSchema(maxItems: number) {
  return z.object({
    complete: z.literal(true),
    summary: z.object({
      amount: z.string().max(32).nullable(),
      currency: currencySchema,
      currencyConfidence: currencyConfidenceSchema,
      type: z.enum(["INCOME", "EXPENSE", "MIXED"]).nullable(),
      confidence: z.number().finite().min(0).max(1)
    }).strict(),
    items: z.array(rawItemSchema).min(1).max(maxItems)
  }).strict();
}
export type AiModelOutput = z.infer<ReturnType<typeof aiModelOutputSchema>>;

const nullableString = { type: ["string", "null"] };
export const aiJsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    complete: { type: "boolean" },
    summary: {
      type: "object", additionalProperties: false,
      properties: {
        amount: nullableString,
        currency: nullableString,
        currencyConfidence: { type: "number" },
        type: { type: ["string", "null"], enum: ["INCOME", "EXPENSE", "MIXED", null] },
        confidence: { type: "number" }
      },
      required: ["amount", "currency", "currencyConfidence", "type", "confidence"]
    },
    items: {
      type: "array",
      items: {
        type: "object", additionalProperties: false,
        properties: {
          kind: { type: "string", enum: ["ITEM", "TOTAL", "DISCOUNT"] },
          amount: nullableString,
          currency: nullableString,
          currencyConfidence: { type: "number" },
          type: { type: "string", enum: ["INCOME", "EXPENSE"] },
          categoryName: nullableString,
          merchantName: nullableString,
          note: nullableString,
          date: nullableString,
          confidence: { type: "number" }
        },
        required: ["kind", "amount", "currency", "currencyConfidence", "type", "categoryName", "merchantName", "note", "date", "confidence"]
      }
    }
  },
  required: ["complete", "summary", "items"]
} as const;

function cleanText(value: string | null): string | null {
  if (value === null) return null;
  const result = value.replace(/\s+/gu, " ").replace(/[\u0000-\u001f\u007f-\u009f]/gu, "").trim();
  return result && !/^(null|unknown|n\/a|未知|不详)$/i.test(result) ? result : null;
}

function money(value: string | null): string | null {
  if (value === null || !/^(?:0|[1-9]\d{0,9})(?:\.\d{1,2})?$/.test(value)) return null;
  const [whole, fraction = ""] = value.split(".");
  return `${whole}.${fraction.padEnd(2, "0")}`;
}

function cents(value: string): bigint {
  return BigInt(value.replace(".", ""));
}

function currencyWarning(value: { currency: string | null; currencyConfidence: number }): string | undefined {
  if (value.currency === null || value.currencyConfidence < 0.8 || ["XXX", "XTS", "UNK"].includes(value.currency)) {
    return "CURRENCY_REQUIRES_REVIEW";
  }
  return value.currency === "CNY" ? undefined : "NON_CNY_CURRENCY_REQUIRES_MANUAL_CONVERSION";
}

const totalLabel = /^(?:grand\s+total|subtotal|total(?:\s+(?:paid|amount))?|amount\s+paid|合计|总计|实付(?:金额)?|应付(?:金额)?|小计|总金额)[\s:：¥￥$0-9.,]*$/i;
const discountLabel = /discount|coupon|优惠|折扣|立减|满减|抵扣|折让|减免|优惠券/i;
const refundLabel = /refund|退款|退货|退费/i;

export function normalizeAiExtraction(
  value: unknown,
  scope: { requestId: string; ledgerId: string; maxItems: number },
  categories: ReadonlyArray<Pick<LedgerCategory, "id" | "name" | "type">>,
  createId: () => string = randomUUID
): AiExtraction {
  const parsed = aiModelOutputSchema(scope.maxItems).safeParse(value);
  if (!parsed.success) throw invalidAiResult();
  const raw = parsed.data;
  const warnings = new Set<string>();
  const summaryCurrencyWarning = currencyWarning(raw.summary);
  if (summaryCurrencyWarning) warnings.add(summaryCurrencyWarning);
  const candidates = raw.items.filter((item) => {
    if (item.kind === "DISCOUNT" || (item.type === "INCOME" &&
        discountLabel.test(item.note ?? "") && !refundLabel.test(item.note ?? ""))) {
      warnings.add("DISCOUNT_REQUIRES_REVIEW");
      return false;
    }
    return true;
  });
  let selected = candidates.filter((item) =>
    item.kind !== "TOTAL" && !totalLabel.test(cleanText(item.note) ?? "")
  );
  if (selected.length < candidates.length) {
    if (selected.length) {
      warnings.add("TOTAL_ROW_REMOVED");
    } else {
      if (candidates.length !== 1) throw invalidAiResult();
      selected = candidates;
      warnings.add("TOTAL_ONLY_REVIEW");
    }
  }
  if (!selected.length) throw invalidAiResult();

  const categoryMap = new Map(categories.map((category) => [JSON.stringify([category.type, category.name]), category]));
  let itemCurrencyNeedsReview = false;
  const items: AiDraftItem[] = selected.map((item) => {
    const itemWarnings: string[] = [];
    const uncertain = item.confidence < 0.6;
    const currencyIssue = currencyWarning(item) ??
      (summaryCurrencyWarning === "NON_CNY_CURRENCY_REQUIRES_MANUAL_CONVERSION" ? "CURRENCY_REQUIRES_REVIEW" : undefined);
    const amount = uncertain || currencyIssue ? null : money(item.amount);
    const date = !uncertain && item.date !== null && validAiDate(item.date) ? item.date : null;
    const categoryName = cleanText(item.categoryName);
    const category = uncertain ? undefined : categoryMap.get(JSON.stringify([item.type, categoryName]));
    if (currencyIssue) {
      itemCurrencyNeedsReview = true;
      itemWarnings.push(currencyIssue);
      warnings.add(currencyIssue);
    }
    if (uncertain) itemWarnings.push("LOW_CONFIDENCE");
    if (amount === null) itemWarnings.push(item.amount === null ? "AMOUNT_MISSING" : "AMOUNT_REQUIRES_REVIEW");
    if (date === null) itemWarnings.push(item.date === null ? "DATE_MISSING" : "DATE_REQUIRES_REVIEW");
    if (!category) itemWarnings.push("CATEGORY_REQUIRES_REVIEW");
    return {
      id: aiUuidSchema.parse(createId()),
      amount,
      type: item.type,
      categoryId: category?.id ?? null,
      categoryName: category?.name ?? null,
      merchantName: cleanText(item.merchantName),
      note: cleanText(item.note),
      date,
      confidence: item.confidence,
      warnings: itemWarnings
    };
  });
  if (new Set(items.map((item) => item.id)).size !== items.length) throw invalidAiResult();
  const types = new Set(items.map((item) => item.type));
  const type = types.size === 1 ? items[0].type : "MIXED";
  // Daily transactions have no currency field: never expose an unsafe total as implicit CNY.
  let summaryAmount = raw.summary.confidence >= 0.6 && !summaryCurrencyWarning && !itemCurrencyNeedsReview
    ? money(raw.summary.amount) : null;
  if (raw.summary.type !== type) {
    warnings.add("SUMMARY_TYPE_REQUIRES_REVIEW");
    summaryAmount = null;
  }
  if (type === "MIXED") {
    summaryAmount = null;
    warnings.add("MIXED_DIRECTIONS_REVIEW");
  }
  if (summaryAmount === null) warnings.add("SUMMARY_AMOUNT_REQUIRES_REVIEW");

  if (summaryAmount !== null && items.length > 1 && items.every((item) => item.amount !== null)) {
    const total = items.reduce((sum, item) => sum + cents(item.amount!), 0n);
    const duplicateCandidates = items.filter((item) =>
      item.amount === summaryAmount && total - cents(item.amount!) === cents(summaryAmount!)
    );
    // An unlabeled possible total must not silently become an extra transaction.
    for (const item of duplicateCandidates) {
      item.amount = null;
      item.warnings.push("POSSIBLE_TOTAL_DUPLICATION");
      warnings.add("POSSIBLE_TOTAL_DUPLICATION");
    }
    if (total !== cents(summaryAmount)) warnings.add("TOTAL_MISMATCH");
  } else if (summaryAmount !== null && items.length === 1 && items[0].amount !== null &&
      summaryAmount !== items[0].amount) {
    warnings.add("TOTAL_MISMATCH");
  }
  if (items.some((item) => item.amount === null)) warnings.add("ITEM_AMOUNTS_INCOMPLETE");

  return {
    requestId: scope.requestId, ledgerId: scope.ledgerId, source: "AZURE_OPENAI",
    summary: { amount: summaryAmount, type }, items, warnings: [...warnings]
  };
}
