import { z } from "zod";
import type { LedgerRole } from "./ledgerAccess.js";
import { stockMarketInfo, stockPositionDraftSchema, type StockPosition, type StockPositionDraft } from "./stockModels.js";

export const inventoryUuidSchema = z.string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  .transform((value) => value.toLowerCase());
export const inventoryMonthSchema = z.string()
  .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/)
  .refine((value) => Number(value.slice(0, 4)) >= 1900 && Number(value.slice(0, 4)) <= 2200);
export const inventoryRevisionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

function normalizedName(maximum: number) {
  return z.string().max(400)
    .transform((value) => value.normalize("NFKC").trim().replace(/\s+/gu, " "))
    .pipe(z.string().min(1).max(maximum).regex(/^[^\u0000-\u001f\u007f-\u009f]+$/u));
}

export const inventoryMoneySchema = z.string()
  .regex(/^(?:0|[1-9]\d{0,13})(?:\.\d{1,2})?$/)
  .transform((value) => {
    const [whole, fraction = ""] = value.split(".");
    return `${whole}.${fraction.padEnd(2, "0")}`;
  });
export const inventoryNoteSchema = z.string().max(300)
  .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff]*$/u)
  .transform((value) => value.trim() || null)
  .nullable();
const year = z.number().int().min(1900).max(2200);
const years = z.number().int().min(1).max(200).nullable();
const paymentMonth = z.number().int().min(1).max(12);

export const inventoryInsuranceSchema = z.object({
  premiumStartYear: year,
  premiumYears: years,
  premiumMonth: paymentMonth,
  annualPremium: inventoryMoneySchema.refine((value) => value !== "0.00"),
  benefitStartYear: year.nullable(),
  benefitYears: years,
  benefitMonth: paymentMonth,
  annualBenefit: inventoryMoneySchema.nullable()
}).strict().refine((plan) =>
  (plan.benefitStartYear === null) === (plan.annualBenefit === null) &&
  (plan.benefitStartYear === null || plan.benefitStartYear >= plan.premiumStartYear),
{ message: "Benefit dates and amounts must describe a valid, paired schedule." });

export const inventoryPersonIdSchema = z.string()
  .regex(/^(?:user|profile):[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  .refine((value) => value.startsWith("user:") || value.startsWith("profile:"))
  .transform((value) => value.toLowerCase());

const draftFields = {
  personId: inventoryPersonIdSchema,
  name: normalizedName(100),
  channelType: z.enum(["WECHAT", "ALIPAY", "BANK", "BROKER", "INSURANCE", "OTHER"]),
  channelName: normalizedName(100),
  assetClass: z.enum(["DEPOSIT", "WEALTH", "INVESTMENT", "LENDING"]),
  lendingDirection: z.enum(["BORROWED", "LENT"]).nullable().optional(),
  currency: z.enum(["CNY", "HKD", "USD"]).default("CNY"),
  balance: inventoryMoneySchema.nullable(),
  insurance: inventoryInsuranceSchema.nullable(),
  position: stockPositionDraftSchema.nullable().optional(),
  note: inventoryNoteSchema.optional()
};

function validAssetEntry(input: {
  insurance: unknown;
  channelType: string;
  assetClass: string;
  currency: string;
  position?: StockPositionDraft | null;
  lendingDirection?: "BORROWED" | "LENT" | null;
}) {
  return (input.assetClass === "LENDING" ? input.lendingDirection != null : input.lendingDirection == null) &&
    (input.channelType !== "INSURANCE" || input.assetClass === "INVESTMENT") &&
    (input.insurance === null || input.channelType === "INSURANCE") &&
    (!input.position || (input.channelType === "BROKER" && input.assetClass === "INVESTMENT" &&
      input.currency === stockMarketInfo[input.position.market].currency));
}

export const inventoryDraftSchema = z.object(draftFields).strict()
  .refine(validAssetEntry, { message: "Choose a valid lending direction, insurance class or stock position." });
export const inventoryPutSchema = z.object({
  ...draftFields,
  month: inventoryMonthSchema,
  expectedRevision: inventoryRevisionSchema
}).strict().refine(validAssetEntry, {
  message: "Choose a valid lending direction, insurance class or stock position."
});
export const inventoryDeleteSchema = z.object({
  month: inventoryMonthSchema,
  expectedRevision: inventoryRevisionSchema.refine((value) => value > 0)
}).strict();
export const inventoryConfirmSchema = inventoryDeleteSchema;
export const inventoryExtendSchema = z.object({
  version: inventoryRevisionSchema,
  minutes: z.union([z.literal(5), z.literal(10)])
}).strict();
export const inventoryCreatePersonSchema = z.object({
  name: normalizedName(100)
}).strict();
export const inventoryPatchPersonSchema = z.object({
  name: normalizedName(100),
  active: z.boolean(),
  version: z.number().int().min(1).max(2_147_483_647)
}).strict();
export const inventoryUnlockSchema = z.object({
  passcode: z.string().min(1).max(64),
  version: inventoryRevisionSchema
}).strict();
export const inventoryLedgerQuerySchema = z.object({
  ledgerId: inventoryUuidSchema
}).strict();
export const inventoryMonthQuerySchema = inventoryLedgerQuerySchema.extend({
  month: inventoryMonthSchema
});
export const inventoryHistoryQuerySchema = inventoryMonthQuerySchema.extend({
  groupBy: z.literal("CHANNEL").optional()
});

export type InsurancePlan = z.infer<typeof inventoryInsuranceSchema>;
export type InventoryEntryDraft = z.infer<typeof inventoryDraftSchema>;
export type InventoryPutInput = z.infer<typeof inventoryPutSchema>;
export type InventoryDeleteInput = z.infer<typeof inventoryDeleteSchema>;
export type InventoryPatchPersonInput = z.infer<typeof inventoryPatchPersonSchema>;
export type InventoryCurrency = InventoryEntryDraft["currency"];

export interface InventoryPerson {
  id: string;
  kind: "USER" | "PROFILE";
  name: string;
  active: boolean;
  version: number | null;
}

export interface InventoryEntry extends Omit<InventoryEntryDraft, "position" | "note" | "lendingDirection"> {
  position: StockPosition | null;
  note: string | null;
  lendingDirection: "BORROWED" | "LENT" | null;
  id: string;
  month: string;
  sourceMonth: string;
  carried: boolean;
  revision: number;
  updatedAt: string;
}

export interface InventoryHistoryGroup {
  personId: string;
  assetClass: InventoryEntryDraft["assetClass"];
  currency: InventoryEntryDraft["currency"];
  channelType?: InventoryEntryDraft["channelType"];
  total: string | null;
  values: string[];
  count: number;
  confirmed: number;
  carried: number;
  unvalued: number;
}
export interface InventoryHistory {
  ledgerId: string;
  month: string;
  groupBy?: "CHANNEL";
  points: Array<{ month: string; participants: string[]; groups: InventoryHistoryGroup[] }>;
}

export interface InventorySnapshot {
  ledgerId: string;
  month: string;
  currentPersonId: string;
  role: LedgerRole;
  people: InventoryPerson[];
  entries: InventoryEntry[];
}

export interface InventoryUnlockResult {
  verified: true;
  version: number;
  grant: { token: string; expiresAt: string };
}

export interface InventoryFxRates {
  base: "CNY";
  source: string;
  requestedDate: string;
  date: string;
  rates: Record<InventoryCurrency, string>;
}
