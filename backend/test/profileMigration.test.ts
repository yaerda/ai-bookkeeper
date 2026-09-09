import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { createMigrationPlan } from "../scripts/migrate.js";
import { createAccountProfileHandlers } from "../src/functions/profile.js";
import {
  aliceId, assertStatus, bobId, entryId, inventoryFixture, inventoryRequest,
  InventoryTestDatabase, ledgerId, migrationDirectory
} from "./inventoryTestSupport.js";

const db = new InventoryTestDatabase();
const filenames = ["001_initial.sql", "008_account_privacy.sql", "009_monthly_inventory.sql", "010_account_profile.sql"];
const legacyObjects = [
  "app_user", "auth_principal", "family_ledger", "ledger_transaction", "ledger_member",
  "ledger_invitation", "ledger_category", "user_privacy", "sync_version_seq", "ledger_category_id_seq"
];
const inventoryObjects = ["inventory_person", "inventory_entry", "inventory_privacy_grant", "inventory_revision_seq"];
before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());

const sqlCode = (...codes: string[]) => (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && codes.includes(String(error.code));
const acls = async (objects: string[]) => (await db.database.query(
  "select relname, relacl::text from pg_class where relname = any($1::text[]) order by relname",
  [objects]
)).rows;

async function applyPlan(selected: string[], role: string) {
  const plan = createMigrationPlan(filenames, selected, role);
  for (const filename of plan.migrations) {
    await db.database.exec(await readFile(resolve(migrationDirectory, filename), "utf8"));
  }
  for (const statement of plan.grants) await db.database.exec(statement);
  return plan;
}

describe("additive PostgreSQL account profile constraints", () => {
  it("enforces account FKs, one retained row per account, and positive JS-safe versions", async () => {
    const insert = (id: string, version: string) => db.database.query(
      "insert into account_profile (user_id, display_name, version) values ($1, null, $2)", [id, version]
    );
    await assert.rejects(() => insert(entryId, "1"), sqlCode("23503"));
    for (const version of ["0", "-1", "9007199254740992", "1.5"]) {
      await assert.rejects(() => insert(aliceId, version), sqlCode("23514", "22P02"));
    }
    await insert(aliceId, "9007199254740991");
    await assert.rejects(() => insert(aliceId, "1"), sqlCode("23505"));
    const row = (await db.database.query(
      "select display_name, version::text from account_profile where user_id = $1", [aliceId]
    )).rows[0];
    assert.deepEqual(row, { display_name: null, version: "9007199254740991" });
  });

  it("enforces exact normalized whitespace and JavaScript UTF-16 length rather than PostgreSQL character count", async () => {
    for (const name of [
      "", " ", " Person", "Person ", "A  B", "A\tB", "A\nB", "A\u00A0B", "A\uFEFFB",
      "A\u1680B", "A\u2003B", "A\u2028B", "A\u2029B", "A\u202FB", "A\u205FB", "A\u3000B",
      "x".repeat(51), "李".repeat(51), "😀".repeat(26), "😀".repeat(25) + "A"
    ]) {
      await assert.rejects(() => db.database.query(
        "insert into account_profile (user_id, display_name) values ($1, $2)", [aliceId, name]
      ), sqlCode("23514"));
    }
    await db.database.query(
      "insert into account_profile (user_id, display_name) values ($1, $3), ($2, $4)",
      [aliceId, bobId, "😀".repeat(25), "李".repeat(50)]
    );
    await db.database.query("update account_profile set display_name = $2 where user_id = $1", [aliceId, "Ａｌｉｃｅ 李"]);
    assert.equal((await db.database.query(
      "select display_name from account_profile where user_id = $1", [aliceId]
    )).rows[0].display_name, "Ａｌｉｃｅ 李");
  });

  it("reruns 010 without rewriting financial records, privacy settings, names, versions or timestamps", async () => {
    const f = await inventoryFixture(db, true);
    const handlers = createAccountProfileHandlers(f.dependencies);
    assertStatus(await handlers.accountProfile(inventoryRequest("PATCH", "profile", {
      body: { displayName: "Saved cloud name", version: 0 }
    }), f.context), 200);
    await db.database.query(
      `insert into ledger_transaction (owner_id, ledger_id, sync_id, payload)
       values ($1, $1, $2, '{"sentinel":"financial data"}')`,
      [aliceId, entryId]
    );
    await db.database.query(
      `insert into inventory_entry
       (ledger_id, month, entry_id, person_user_id, name, channel_type, channel_name, asset_class, currency, balance)
       values ($1, '2026-09-01', $2, $1, 'Account', 'BANK', 'Bank', 'DEPOSIT', 'CNY', '100.00')`,
      [ledgerId, entryId]
    );
    const tables = [...legacyObjects.filter((name) => !name.endsWith("_seq")),
      ...inventoryObjects.filter((name) => !name.endsWith("_seq")), "account_profile"];
    const snapshot = async () => {
      const result: Record<string, unknown> = {};
      for (const table of tables) {
        result[table] = (await db.database.query(`select to_jsonb(t)::text as value from ${table} t order by to_jsonb(t)::text`)).rows;
      }
      result.sequence = (await db.database.query("select last_value::text, is_called from inventory_revision_seq")).rows;
      return result;
    };
    const baseline = await snapshot();
    const migration = await readFile(resolve(migrationDirectory, "010_account_profile.sql"), "utf8");
    await db.database.exec(migration);
    await db.database.exec(migration);
    assert.deepEqual(await snapshot(), baseline);
  });
});

describe("filename-scoped profile runtime permissions", () => {
  it("selects only 010 and its one SELECT/INSERT/UPDATE grant without modifying any prior ACLs", async () => {
    const role = "profile_selected_runtime_test";
    await db.database.exec(
      `create role ${role};
       grant select on app_user, auth_principal, family_ledger, ledger_transaction, ledger_member,
         ledger_invitation, ledger_category, user_privacy, inventory_person, inventory_entry, inventory_privacy_grant to ${role};
       grant select on sequence sync_version_seq, ledger_category_id_seq, inventory_revision_seq to ${role}`
    );
    const objects = [...legacyObjects, ...inventoryObjects];
    const baseline = await acls(objects);
    const plan = await applyPlan(["010_account_profile.sql"], role);
    assert.deepEqual(plan.migrations, ["010_account_profile.sql"]);
    assert.deepEqual(plan.grants, [`grant select, insert, update on account_profile to "${role}"`]);
    assert.deepEqual(await acls(objects), baseline);
    const permissions = (await db.database.query(
      `select has_table_privilege($1, 'account_profile', 'INSERT') as profile_insert,
              has_table_privilege($1, 'account_profile', 'UPDATE') as profile_update,
              has_table_privilege($1, 'account_profile', 'DELETE') as profile_delete,
              has_table_privilege($1, 'inventory_entry', 'UPDATE') as inventory_write,
              has_table_privilege($1, 'user_privacy', 'UPDATE') as privacy_write,
              has_sequence_privilege($1, 'inventory_revision_seq', 'USAGE') as inventory_sequence`,
      [role]
    )).rows[0];
    assert.deepEqual(permissions, {
      profile_insert: true, profile_update: true, profile_delete: false,
      inventory_write: false, privacy_write: false, inventory_sequence: false
    });
  });

  it("selects 009 plus 010 in order with four scoped grants and no legacy ACL broadening", async () => {
    const role = "profile_inventory_runtime_test";
    await db.database.exec(
      `create role ${role};
       grant select on app_user, auth_principal, family_ledger, ledger_transaction,
         ledger_member, ledger_invitation, ledger_category, user_privacy to ${role};
       grant select on sequence sync_version_seq, ledger_category_id_seq to ${role}`
    );
    const baseline = await acls(legacyObjects);
    const plan = await applyPlan(["010_account_profile.sql", "009_monthly_inventory.sql"], role);
    assert.deepEqual(plan.migrations, ["009_monthly_inventory.sql", "010_account_profile.sql"]);
    assert.equal(plan.grants.length, 4);
    assert.equal(plan.grants.some((statement) =>
      /\b(family_ledger|ledger_transaction|ledger_member|ledger_invitation|ledger_category|user_privacy|sync_version_seq|ledger_category_id_seq)\b/.test(statement)
    ), false);
    assert.deepEqual(await acls(legacyObjects), baseline);
    assert.equal(plan.grants.at(-1), `grant select, insert, update on account_profile to "${role}"`);
  });

  it("runs profile read/edit/migration/clear with only profile grants and existing identity reads, without privacy or ledger rights", async () => {
    const f = await inventoryFixture(db, false);
    const handlers = createAccountProfileHandlers(f.dependencies);
    const role = "profile_endpoint_runtime_test";
    await db.database.exec(
      `create role ${role}; grant usage on schema public to ${role};
       grant select on app_user, auth_principal to ${role}`
    );
    await applyPlan(["010_account_profile.sql"], role);
    await db.database.exec(`set role ${role}`);
    try {
      assertStatus(await handlers.accountProfile(inventoryRequest("GET", "profile"), f.context), 200);
      const updated = await handlers.accountProfile(inventoryRequest("PATCH", "profile", {
        body: { displayName: "Cloud name", version: 0 }
      }), f.context);
      assertStatus(updated, 200);
      assert.deepEqual(updated.jsonBody, { initialized: true, displayName: "Cloud name", version: 1 });
      assertStatus(await handlers.accountProfile(inventoryRequest("PATCH", "profile", {
        body: { displayName: null, version: 1 }
      }), f.context), 200);
      const migrated = await handlers.accountProfileMigrate(inventoryRequest("POST", "profile/migrate", {
        body: { displayName: "Do not restore" }
      }), f.context);
      assertStatus(migrated, 200);
      assert.deepEqual(migrated.jsonBody, { initialized: true, displayName: null, version: 2 });
      await assert.rejects(() => db.database.query("delete from account_profile where user_id = $1", [aliceId]), sqlCode("42501"));
      await assert.rejects(() => db.database.query("select * from user_privacy"), sqlCode("42501"));
      await assert.rejects(() => db.database.query("select * from family_ledger"), sqlCode("42501"));
    } finally {
      await db.database.exec("reset role");
    }
  });
});
