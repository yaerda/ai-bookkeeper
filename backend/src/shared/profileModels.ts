import { z } from "zod";

export function normalizeDisplayName(value: string): string {
  return value.trim().replace(/\s+/g, " ");
}

const canonicalDisplayNameSchema = z.string().min(1).max(50)
  .refine((value) => normalizeDisplayName(value) === value)
  .refine((value) => !/[\u0000\uD800-\uDFFF]/u.test(value), {
    message: "Display names must contain valid Unicode text."
  });
export const displayNameSchema = z.string()
  .transform(normalizeDisplayName)
  .pipe(canonicalDisplayNameSchema);
const versionSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

export const accountProfileSchema = z.object({
  initialized: z.boolean(),
  displayName: canonicalDisplayNameSchema.nullable(),
  version: versionSchema
}).strict().refine((profile) => profile.initialized
  ? profile.version > 0
  : profile.displayName === null && profile.version === 0);

export const accountProfilePatchSchema = z.object({
  displayName: displayNameSchema.nullable(),
  version: versionSchema
}).strict();

export const accountProfileMigrationSchema = z.object({
  displayName: displayNameSchema
}).strict();

export type AccountProfile = z.infer<typeof accountProfileSchema>;
export type AccountProfilePatchInput = z.infer<typeof accountProfilePatchSchema>;
export type AccountProfileMigrationInput = z.infer<typeof accountProfileMigrationSchema>;
