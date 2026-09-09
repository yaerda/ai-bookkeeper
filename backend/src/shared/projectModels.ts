import { z } from "zod";

const postgresText = z.string().regex(/^[^\u0000\uD800-\uDFFF]*$/u);

export const PROJECT_TIME_ZONE = "Asia/Shanghai" as const;
export const MAX_PROJECT_SCOPE_LEDGERS = 100;
export const MAX_TRANSACTION_PROJECT_IDS = 50;
export const projectBodyLimitBytes = 16 * 1024;
export const pushBodyLimitBytes = 32 * 1024 * 1024;
export const defaultRequestTimeoutMs = 15_000;
export const pushRequestTimeoutMs = 60_000;

export const projectIdSchema = z.uuid().transform((value) => value.toLowerCase());
const supportedProjectDateSchema = z.string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .refine((value) => z.iso.date().safeParse(value).success, "Invalid calendar date")
  .refine((value) => {
    const year = Number(value.slice(0, 4));
    return year >= 1900 && year <= 2200;
  }, "Date must be between 1900-01-01 and 2200-12-31");

export const projectDateSchema = supportedProjectDateSchema.nullable();
export const projectVersionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export function canonicalProjectIds(projectIds: readonly string[]): string[] {
  return [...new Set(projectIds.map((value) => value.toLowerCase()))].sort();
}

export const projectNameSchema = postgresText
  .transform((value) => value.trim().replace(/\s+/gu, " "))
  .pipe(z.string().min(1).max(100));

export const nullableProjectIdsSchema = z.array(projectIdSchema)
  .max(MAX_TRANSACTION_PROJECT_IDS)
  .transform(canonicalProjectIds)
  .nullable()
  .optional();

function distinctLedgerIds(ledgerIds: string[]): string[] {
  return [...new Set(ledgerIds)];
}

export const createProjectSchema = z.object({
  name: projectNameSchema,
  ledgerIds: z.array(projectIdSchema)
    .min(1)
    .max(MAX_PROJECT_SCOPE_LEDGERS)
    .transform(distinctLedgerIds)
    .optional(),
  enabled: z.boolean(),
  startDate: projectDateSchema,
  endDate: projectDateSchema
}).strict().refine(
  ({ startDate, endDate }) => startDate === null || endDate === null || startDate <= endDate,
  { message: "startDate must be on or before endDate", path: ["endDate"] }
);

export const updateProjectBindingSchema = z.object({
  version: projectVersionSchema,
  enabled: z.boolean(),
  startDate: projectDateSchema,
  endDate: projectDateSchema
}).strict().refine(
  ({ startDate, endDate }) => startDate === null || endDate === null || startDate <= endDate,
  { message: "startDate must be on or before endDate", path: ["endDate"] }
);

export interface ProjectBinding {
  projectId: string;
  ledgerId: string;
  name: string;
  enabled: boolean;
  startDate: string | null;
  endDate: string | null;
  timeZone: typeof PROJECT_TIME_ZONE;
  version: number;
  active: boolean;
  canEdit: boolean;
}

export interface ProjectStatsLedger {
  ledgerId: string;
  ledgerName: string;
  transactionCount: number;
  income: string;
  expense: string;
  balance: string;
}
