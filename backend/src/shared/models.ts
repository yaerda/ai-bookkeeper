import { z } from "zod";
import {
  canonicalProjectIds,
  nullableProjectIdsSchema
} from "./projectModels.js";
import { retainedForeignAmount, transactionForeignAmountSchema, validateTransactionCurrency } from "./transactionCurrency.js";

const nullableText = z.string().max(4000).nullable();
const epochMillis = z.number().int().nonnegative();
const optionalRecordedByEmail = z.string().max(320).nullable().optional();

const transactionFieldsSchema = z.object({
  syncId: z.string().uuid(),
  serverVersion: z.number().int().nonnegative(),
  amount: z.number().finite().nonnegative(),
  foreignAmount: transactionForeignAmountSchema.nullable().optional(),
  type: z.enum(["INCOME", "EXPENSE"]),
  categoryId: z.number().int().nullable(),
  categoryName: nullableText,
  categoryIcon: nullableText,
  categoryColor: nullableText,
  merchantName: nullableText,
  note: nullableText,
  originalInput: nullableText,
  date: epochMillis,
  createdAt: epochMillis,
  updatedAt: epochMillis,
  source: z.enum([
    "MANUAL",
    "TEXT_AI",
    "VOICE_AI",
    "PHOTO_AI",
    "AUTO_CAPTURE",
    "NOTIFICATION_QUICK"
  ]),
  status: z.enum(["CONFIRMED", "PENDING"]),
  aiConfidence: z.number().min(0).max(1).nullable(),
  deletedAt: epochMillis.nullable(),
  projectIds: nullableProjectIdsSchema,
  recordedByUserId: z.string().uuid().nullable().optional(),
  recordedByDisplayName: nullableText.optional(),
  recordedByEmail: optionalRecordedByEmail
}).strict();

export const transactionSchema = transactionFieldsSchema.superRefine(validateTransactionCurrency);

const transactionWriteSchema = z.preprocess((value) => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return value;
  const {
    recordedByUserId: _recordedByUserId,
    recordedByDisplayName: _recordedByDisplayName,
    recordedByEmail: _recordedByEmail,
    ...input
  } = value as Record<string, unknown>;
  return input;
}, transactionFieldsSchema.omit({
  recordedByUserId: true,
  recordedByDisplayName: true,
  recordedByEmail: true
}).superRefine(validateTransactionCurrency));

export const pushRequestSchema = z.object({
  transactions: z.array(transactionWriteSchema).min(1).max(200),
  recordedByUserId: z.string().uuid().nullable().optional()
}).strict();

export type ClientTransaction = z.infer<typeof transactionSchema>;
export type ClientPayload = Omit<
  ClientTransaction,
  | "syncId"
  | "serverVersion"
  | "deletedAt"
  | "recordedByUserId"
  | "recordedByDisplayName"
  | "recordedByEmail"
>;
export type StoredPayload = ClientPayload & {
  projectIds?: string[];
  recordedByUserId?: string | null;
  recordedByEmail?: string | null;
};

export interface ServerTransaction extends Omit<ClientPayload, "projectIds"> {
  syncId: string;
  serverVersion: number;
  deletedAt: number | null;
  projectIds: string[];
  recordedByUserId: string | null;
  recordedByDisplayName: string | null;
  recordedByEmail: string | null;
}

export interface StoredTransaction {
  syncId: string;
  serverVersion: number;
  payload: StoredPayload;
  deletedAt: number | null;
  recordedByUserId: string | null;
  recordedByDisplayName: string | null;
  recordedByEmail: string | null;
}

export type SyncDecision = "insert" | "update" | "idempotent" | "conflict";

function canonical(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonical).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries.map(([key, item]) => `${key}:${canonical(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

export function clientPayload(
  transaction: ClientTransaction
): ClientPayload {
  const {
    syncId: _syncId,
    serverVersion: _serverVersion,
    deletedAt: _deletedAt,
    recordedByUserId: _recordedByUserId,
    recordedByDisplayName: _recordedByDisplayName,
    recordedByEmail: _recordedByEmail,
    ...payload
  } = transaction;
  return normalizedCurrencyPayload(payload);
}

function normalizedCurrencyPayload(payload: ClientPayload): ClientPayload {
  const { foreignAmount, ...rest } = payload;
  return foreignAmount == null ? rest : { ...rest, foreignAmount };
}

function comparableStoredPayload(payload: StoredPayload): ClientPayload {
  const {
    projectIds,
    recordedByUserId: _recordedByUserId,
    recordedByEmail: _recordedByEmail,
    ...clientManaged
  } = payload;
  return normalizedCurrencyPayload({
    ...clientManaged,
    projectIds: canonicalProjectIds(projectIds ?? [])
  });
}

function comparableIncomingPayload(
  existing: StoredTransaction,
  incoming: ClientTransaction
): ClientPayload {
  const payload = clientPayload({ ...incoming, foreignAmount: retainedForeignAmount(incoming, existing.payload) });
  return normalizedCurrencyPayload({
    ...payload,
    projectIds: payload.projectIds == null
      ? canonicalProjectIds(existing.payload.projectIds ?? [])
      : canonicalProjectIds(payload.projectIds)
  });
}

export function decideSync(
  existing: StoredTransaction | undefined,
  incoming: ClientTransaction
): SyncDecision {
  if (!existing) {
    return "insert";
  }

  const samePayload =
    canonical(comparableStoredPayload(existing.payload)) === canonical(comparableIncomingPayload(existing, incoming)) &&
    existing.deletedAt === incoming.deletedAt;
  if (samePayload) {
    return "idempotent";
  }
  return existing.serverVersion === incoming.serverVersion
    ? "update"
    : "conflict";
}

export function toServerTransaction(
  stored: StoredTransaction
): ServerTransaction {
  return {
    ...comparableStoredPayload(stored.payload),
    syncId: stored.syncId,
    serverVersion: stored.serverVersion,
    deletedAt: stored.deletedAt,
    projectIds: canonicalProjectIds(stored.payload.projectIds ?? []),
    recordedByUserId: stored.recordedByUserId,
    recordedByDisplayName: stored.recordedByDisplayName,
    recordedByEmail: stored.recordedByEmail
  };
}
