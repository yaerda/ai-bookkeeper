import type { PoolClient } from "pg";
import type { AuthenticatedUser } from "./auth.js";
import {
  accountProfileSchema,
  type AccountProfile,
  type AccountProfileMigrationInput,
  type AccountProfilePatchInput
} from "./profileModels.js";
import { resolveUser } from "./users.js";

interface ProfileRow {
  display_name: string | null;
  version: string;
}

export class AccountProfileConflictError extends Error {
  constructor() {
    super("Your account profile has changed. Reload it and try again.");
  }
}

function publicProfile(row: ProfileRow | undefined): AccountProfile {
  if (!row) return { initialized: false, displayName: null, version: 0 };
  const result = accountProfileSchema.safeParse({
    initialized: true, displayName: row.display_name, version: Number(row.version)
  });
  if (!result.success) throw new Error("Stored account profile is invalid");
  return result.data;
}

async function loadProfile(
  client: PoolClient, identity: AuthenticatedUser, forUpdate = false
): Promise<{ userId: string; row: ProfileRow | undefined }> {
  const userId = await resolveUser(client, identity);
  if (forUpdate) {
    // Serialize first initialization as well as edits; a missing row cannot be row-locked.
    await client.query(
      `select pg_advisory_xact_lock(
         hashtextextended(jsonb_build_array('account_profile', $1::text)::text, 0)
       )`,
      [userId]
    );
  }
  const result = await client.query<ProfileRow>(
    `select display_name, version::text from account_profile
      where user_id = $1${forUpdate ? " for update" : ""}`,
    [userId]
  );
  return { userId, row: result.rows[0] };
}

export async function getAccountProfile(
  client: PoolClient, identity: AuthenticatedUser
): Promise<AccountProfile> {
  return publicProfile((await loadProfile(client, identity)).row);
}

export async function updateAccountProfile(
  client: PoolClient, identity: AuthenticatedUser, input: AccountProfilePatchInput
): Promise<AccountProfile> {
  const { userId, row } = await loadProfile(client, identity, true);
  const currentVersion = publicProfile(row).version;
  if (currentVersion !== input.version || currentVersion === Number.MAX_SAFE_INTEGER) {
    throw new AccountProfileConflictError();
  }
  const result = row
    ? await client.query<ProfileRow>(
      `update account_profile
          set display_name = $2, version = version + 1, updated_at = clock_timestamp()
        where user_id = $1 and version = $3::bigint
        returning display_name, version::text`,
      [userId, input.displayName, input.version]
    )
    : await client.query<ProfileRow>(
      `insert into account_profile (user_id, display_name) values ($1, $2)
       on conflict (user_id) do nothing returning display_name, version::text`,
      [userId, input.displayName]
    );
  if (!result.rows[0]) throw new AccountProfileConflictError();
  return publicProfile(result.rows[0]);
}

export async function migrateAccountProfile(
  client: PoolClient, identity: AuthenticatedUser, input: AccountProfileMigrationInput
): Promise<AccountProfile> {
  const { userId, row } = await loadProfile(client, identity, true);
  if (row) return publicProfile(row);
  const inserted = await client.query<ProfileRow>(
    `insert into account_profile (user_id, display_name) values ($1, $2)
     on conflict (user_id) do nothing returning display_name, version::text`,
    [userId, input.displayName]
  );
  if (inserted.rows[0]) return publicProfile(inserted.rows[0]);
  const existing = await client.query<ProfileRow>(
    "select display_name, version::text from account_profile where user_id = $1",
    [userId]
  );
  if (!existing.rows[0]) throw new Error("Account profile was not stored");
  return publicProfile(existing.rows[0]);
}
