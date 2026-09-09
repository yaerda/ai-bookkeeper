import { createHash, randomBytes } from "node:crypto";
import type { PoolClient } from "pg";
import type { AuthenticatedUser } from "./auth.js";
import { InventoryError, inventoryLocked } from "./inventoryErrors.js";
import type { InventoryUnlockResult } from "./inventoryModels.js";
import {
  getPrivacySettings,
  type PrivacyResult,
  type PrivacyRuntime,
  type PrivacyVerifyInput,
  verifyPrivacy
} from "./privacyService.js";
import { resolveUser } from "./users.js";

export const inventoryGrantDurationMs = 5 * 60 * 1_000;
export interface InventoryPrivacyRuntime {
  now: () => number;
  createToken: () => string;
  privacy?: PrivacyRuntime;
}

export const inventoryPrivacyDefaults: InventoryPrivacyRuntime = {
  now: Date.now,
  createToken: () => randomBytes(32).toString("base64url")
};

export function inventoryGrantHash(token: string): string {
  return createHash("sha256").update(token, "utf8").digest("hex");
}

export function requireInventoryToken(token: string | null): string {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw inventoryLocked();
  return token;
}

export async function unlockInventory(
  client: PoolClient,
  identity: AuthenticatedUser,
  input: PrivacyVerifyInput,
  runtime: InventoryPrivacyRuntime = inventoryPrivacyDefaults
): Promise<PrivacyResult<InventoryUnlockResult>> {
  const userId = await resolveUser(client, identity);
  // Use the privacy service's lock key so flags cannot change between setup and verification.
  await client.query(
    `select pg_advisory_xact_lock(
       hashtextextended(jsonb_build_array('user_privacy', $1::text)::text, 0)
     )`,
    [userId]
  );
  const settings = await getPrivacySettings(client, identity);
  if (!settings.hasPasscode || !settings.requireForIncome) {
    throw new InventoryError(
      412, "privacy_setup_required",
      "Set an account passcode and enable income-display verification before using inventory."
    );
  }
  const verified = await verifyPrivacy(client, identity, input, runtime.privacy);
  // A denial is a transaction result, not an exception: commit the shared failed-attempt counter.
  if (!verified.ok) return verified;

  return { ok: true, value: await issueInventoryGrant(client, userId, verified.value.version, 5, runtime) };
}

async function issueInventoryGrant(
  client: PoolClient,
  userId: string,
  version: number,
  minutes: 5 | 10,
  runtime: InventoryPrivacyRuntime,
  createdAt = new Date(runtime.now())
): Promise<InventoryUnlockResult> {
  const token = requireInventoryToken(runtime.createToken());
  const expiresAt = new Date(createdAt.getTime() + minutes * 60_000);
  await client.query(
    `delete from inventory_privacy_grant
      where user_id = $1 and token_hash in (
        select token_hash from inventory_privacy_grant
         where user_id = $1 and expires_at <= $2
         order by expires_at, token_hash limit 100
      )`,
    [userId, createdAt]
  );
  await client.query(
    `insert into inventory_privacy_grant
       (token_hash, user_id, settings_version, created_at, expires_at)
     values ($1, $2, $3, $4, $5)`,
    [inventoryGrantHash(token), userId, version, createdAt, expiresAt]
  );
  return {
    verified: true,
    version,
    grant: { token, expiresAt: expiresAt.toISOString() }
  };
}

export async function extendInventoryGrant(
  client: PoolClient,
  identity: AuthenticatedUser,
  token: string | null,
  input: { version: number; minutes: 5 | 10 },
  runtime: InventoryPrivacyRuntime = inventoryPrivacyDefaults
): Promise<InventoryUnlockResult> {
  const userId = await validateInventoryGrant(client, identity, token, runtime.now);
  const settings = await getPrivacySettings(client, identity);
  if (input.version !== settings.version) {
    throw new InventoryError(409, "settings_changed", "Your privacy settings have changed. Refresh them and try again.");
  }
  const hash = inventoryGrantHash(requireInventoryToken(token));
  await client.query(
    "select token_hash from inventory_privacy_grant where user_id = $1 and token_hash = $2 for update",
    [userId, hash]
  );
  const now = new Date(runtime.now());
  const consumed = await client.query(
    `update inventory_privacy_grant set extended_at = $3
      where user_id = $1 and token_hash = $2 and extended_at is null
        and expires_at > $3 and settings_version = $4
      returning token_hash`,
    [userId, hash, now, input.version]
  );
  if (!consumed.rows.length) {
    const existing = await client.query<{ expires_at: Date }>(
      "select expires_at from inventory_privacy_grant where user_id = $1 and token_hash = $2", [userId, hash]
    );
    if (!existing.rows[0] || existing.rows[0].expires_at.getTime() <= runtime.now()) throw inventoryLocked();
    throw new InventoryError(409, "grant_already_extended", "This display session has already been extended. Use the current session.");
  }
  return issueInventoryGrant(client, userId, input.version, input.minutes, runtime, now);
}

export async function validateInventoryGrant(
  client: PoolClient,
  identity: AuthenticatedUser,
  token: string | null,
  now: () => number = Date.now
): Promise<string> {
  const validToken = requireInventoryToken(token);
  const userId = await resolveUser(client, identity);
  const result = await client.query(
    `select p.user_id
       from inventory_privacy_grant g
       join user_privacy p on p.user_id = g.user_id
      where g.token_hash = $1 and g.user_id = $2 and g.created_at <= $3 and g.expires_at > $3
        and g.settings_version = p.version
        and p.passcode_hash is not null and p.salt is not null
        and p.iterations is not null and p.require_for_income
      for share of p`,
    [inventoryGrantHash(validToken), userId, new Date(now())]
  );
  if (!result.rows.length) throw inventoryLocked();
  return userId;
}
