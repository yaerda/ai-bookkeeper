import type { PoolClient } from "pg";
import type { AuthenticatedUser } from "./auth.js";

interface UserRow {
  id: string;
}

export async function resolveUser(
  client: PoolClient,
  identity: AuthenticatedUser
): Promise<string> {
  if (identity.resolveByEmail) {
    await client.query(
      "select pg_advisory_xact_lock(hashtextextended(jsonb_build_array($1::text, $2::text)::text, 0))",
      ["email-bridge", identity.email]
    );
    const existingByEmail = await client.query<UserRow>(
      `select id
         from app_user
        where normalized_email = $1
        order by created_at asc
        limit 1`,
      [identity.email]
    );
    if (existingByEmail.rowCount) {
      return existingByEmail.rows[0].id;
    }
    throw new Error("No existing user matches the trusted SSO email");
  }

  await client.query(
    "select pg_advisory_xact_lock(hashtextextended(jsonb_build_array($1::text, $2::text)::text, 0))",
    [identity.issuer, identity.subject]
  );

  const existingPrincipal = await client.query<UserRow>(
    `select user_id as id
       from auth_principal
      where issuer = $1 and subject = $2`,
    [identity.issuer, identity.subject]
  );
  if (existingPrincipal.rowCount) {
    return existingPrincipal.rows[0].id;
  }

  const unclaimedUser = await client.query<UserRow>(
    `select u.id
       from app_user u
      where u.normalized_email = $1
        and not exists (
          select 1 from auth_principal p where p.user_id = u.id
        )
      order by u.created_at asc
      limit 1`,
    [identity.email]
  );

  const userId = unclaimedUser.rowCount
    ? unclaimedUser.rows[0].id
    : (await client.query<UserRow>(
        `insert into app_user (normalized_email)
         values ($1)
         returning id`,
        [identity.email]
      )).rows[0].id;

  const principal = await client.query<UserRow>(
    `insert into auth_principal (issuer, subject, user_id)
     values ($1, $2, $3)
     returning user_id as id`,
    [identity.issuer, identity.subject, userId]
  );
  return principal.rows[0].id;
}
