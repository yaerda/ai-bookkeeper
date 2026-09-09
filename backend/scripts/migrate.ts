import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { AzureCliCredential } from "@azure/identity";
import pg from "pg";

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) {
    throw new Error(`Missing required setting: ${name}`);
  }
  return value;
}

export function selectMigrationFiles(available: string[], selected: string[]): string[] {
  const migrations = available
    .filter((name) => name.endsWith(".sql"))
    .sort();
  if (selected.length === 0) return migrations;
  if (new Set(selected).size !== selected.length) {
    throw new Error("Select each migration filename only once");
  }
  for (const name of selected) {
    if (!/^\d{3}_[a-zA-Z0-9_-]+\.sql$/.test(name) || !migrations.includes(name)) {
      throw new Error("Selected migrations must be existing SQL basenames in migrations/");
    }
  }
  return migrations.filter((name) => selected.includes(name));
}

export function runtimeGrantStatements(runtimeUser: string, selectedMigrations?: readonly string[]): string[] {
  if (!/^[a-zA-Z0-9._-]+$/.test(runtimeUser)) {
    throw new Error("PG_RUNTIME_USER contains unsupported characters");
  }
  const quotedRuntimeUser = `"${runtimeUser}"`;
  const legacyGrants = [
    `grant select, insert, update, delete
         on family_ledger, ledger_transaction, ledger_member, ledger_invitation
         to ${quotedRuntimeUser}`,
    `grant select, insert
         on ledger_category
         to ${quotedRuntimeUser}`,
    `grant select, insert, update
         on user_privacy
         to ${quotedRuntimeUser}`,
    `grant usage, select on sequence sync_version_seq
         to ${quotedRuntimeUser}`,
    `grant usage, select on sequence ledger_category_id_seq
         to ${quotedRuntimeUser}`
  ];
  const inventoryGrants = [
    `grant select, insert, update
         on inventory_person, inventory_entry
         to ${quotedRuntimeUser}`,
    `grant select, insert, delete
         on inventory_privacy_grant
         to ${quotedRuntimeUser}`,
    `grant usage, select on sequence inventory_revision_seq
         to ${quotedRuntimeUser}`
  ];
  const profileGrants = [
    `grant select, insert, update on account_profile to ${quotedRuntimeUser}`
  ];
  const projectGrants = [
    `grant select, insert on project_definition to ${quotedRuntimeUser}`,
    `grant select, insert, update on project_ledger_binding to ${quotedRuntimeUser}`
  ];
  // Selected migrations must not restore independently narrowed legacy permissions.
  return [
    ...(selectedMigrations === undefined ? legacyGrants : []),
    ...(selectedMigrations === undefined || selectedMigrations.includes("009_monthly_inventory.sql")
      ? inventoryGrants : []),
    ...(selectedMigrations === undefined || selectedMigrations.includes("010_account_profile.sql")
      ? profileGrants : []),
    ...(selectedMigrations === undefined || selectedMigrations.includes("012_inventory_grant_extension.sql")
      ? [`grant update (extended_at) on inventory_privacy_grant to ${quotedRuntimeUser}`] : []),
    ...(selectedMigrations === undefined || selectedMigrations.includes("013_projects.sql")
      ? projectGrants : [])
  ];
}

export function createMigrationPlan(available: string[], selected: string[], runtimeUser?: string) {
  const migrations = selectMigrationFiles(available, selected);
  return {
    migrations,
    grants: runtimeUser
      ? runtimeGrantStatements(runtimeUser, selected.length ? migrations : undefined)
      : []
  };
}

async function main() {
  const migrationsDirectory = resolve("migrations");
  const runtimeUser = process.env.PG_RUNTIME_USER?.trim();
  const { migrations, grants } = createMigrationPlan(
    await readdir(migrationsDirectory), process.argv.slice(2), runtimeUser
  );
  const credential = new AzureCliCredential();
  const token = await credential.getToken(
    "https://ossrdbms-aad.database.windows.net/.default"
  );
  if (!token) {
    throw new Error("Could not obtain a PostgreSQL Entra token");
  }
  const client = new pg.Client({
    host: required("PG_HOST"),
    port: Number(process.env.PG_PORT ?? "5432"),
    database: process.env.PG_DATABASE?.trim() || "aibookkeeper",
    user: required("PG_USER"),
    password: token.token,
    connectionTimeoutMillis: 10_000,
    ssl: { rejectUnauthorized: true }
  });
  try {
    await client.connect();
    for (const migration of migrations) {
      await client.query(await readFile(resolve(migrationsDirectory, migration), "utf8"));
      console.log(`Applied ${migration}`);
    }
    for (const statement of grants) await client.query(statement);
    if (runtimeUser && grants.length) {
      console.log(`Applied ${grants.length} explicit runtime permission grants to ${runtimeUser}`);
    }
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main();
}
