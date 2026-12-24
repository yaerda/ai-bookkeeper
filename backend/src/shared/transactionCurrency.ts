import { z } from "zod";
import { inventoryMoneySchema } from "./inventoryModels.js";
import { projectDateSchema } from "./projectModels.js";

const ratePattern = /^\d{1,6}(?:\.\d{1,14})?$/;

export const transactionForeignAmountSchema = z.object({
  currency: z.enum(["HKD", "USD"]),
  amount: inventoryMoneySchema.refine((value) => value !== "0.00"),
  rate: z.string().refine((value) => ratePattern.test(value) && BigInt(value.replace(".", "")) > 0n)
    .transform((value) => {
      const [whole, fraction = ""] = value.split(".");
      const trimmed = fraction.replace(/0+$/, "");
      return `${BigInt(whole)}${trimmed ? `.${trimmed}` : ""}`;
    }),
  rateDate: projectDateSchema
}).strict();

export type TransactionForeignAmount = z.infer<typeof transactionForeignAmountSchema>;

export function transactionAmountMinor(amount: number): bigint | null {
  if (!Number.isFinite(amount) || amount < 0) return null;
  const text = String(amount);
  if (!/^(?:0|[1-9]\d*)(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, fraction = ""] = text.split(".");
  const minor = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  return minor <= BigInt(Number.MAX_SAFE_INTEGER) ? minor : null;
}

export function foreignAmountCnyMinor(foreign: TransactionForeignAmount): bigint {
  const original = BigInt(foreign.amount.replace(".", ""));
  const [whole, fraction = ""] = foreign.rate.split(".");
  const denominator = BigInt(whole + fraction);
  const numerator = original * 10n ** BigInt(fraction.length);
  return (numerator + denominator / 2n) / denominator;
}

export function validateTransactionCurrency(
  value: { amount: number; foreignAmount?: TransactionForeignAmount | null },
  context: z.RefinementCtx
) {
  if (!value.foreignAmount) return;
  const parsed = transactionForeignAmountSchema.safeParse(value.foreignAmount);
  if (!parsed.success) {
    context.addIssue({ code: "custom", path: ["foreignAmount"], message: "Invalid foreign-currency details." });
    return;
  }
  const expected = foreignAmountCnyMinor(parsed.data);
  if (expected < 1n || transactionAmountMinor(value.amount) !== expected) {
    context.addIssue({
      code: "custom", path: ["amount"],
      message: "The CNY amount must exactly match the saved foreign amount and exchange rate."
    });
  }
}

export class TransactionCurrencyClientError extends Error {
  constructor() {
    super("This transaction uses a foreign currency. Use a currency-aware client to change its amount.");
    this.name = "TransactionCurrencyClientError";
  }
}

export function retainedForeignAmount(
  incoming: { amount: number; foreignAmount?: TransactionForeignAmount | null },
  existing?: { amount: number; foreignAmount?: TransactionForeignAmount | null }
) {
  if (incoming.foreignAmount !== undefined || !existing?.foreignAmount) return incoming.foreignAmount;
  if (incoming.amount !== existing.amount) throw new TransactionCurrencyClientError();
  return existing.foreignAmount;
}
