import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { createMigrationPlan, runtimeGrantStatements, selectMigrationFiles } from "../scripts/migrate.js";
import {
  aliceId, assertStatus, basicDraft, bobId, entryId, foreignLedgerId,
  inventoryFixture, inventoryRequest, InventoryTestDatabase, ledgerId,
  migrationDirectory, secondEntryId
} from "./inventoryTestSupport.js";

const db = new InventoryTestDatabase();
before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());

const baseRow: Record<string, unknown> = {
  ledger_id: ledgerId, month: "2026-09-01", entry_id: entryId,
  person_user_id: aliceId, name: "Main account", channel_type: "BANK",
  channel_name: "Bank", asset_class: "DEPOSIT", currency: "CNY", balance: "100.00"
};

async function insertRow(overrides: Record<string, unknown> = {}) {
  const input = { ...baseRow, ...overrides };
  return db.database.query(
    `insert into inventory_entry (${Object.keys(input).join(", ")})
     values (${Object.keys(input).map((_key, index) => `$${index + 1}`).join(", ")})
     returning revision::text, balance::text`,
    Object.values(input)
  );
}

const sqlCode = (...codes: string[]) => (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && codes.includes(String(error.code));

describe("safe migration selection and explicit runtime permissions", () => {
  it("keeps no-argument lexical behavior and restricts selection to existing exact SQL basenames", () => {
    const files = ["009_monthly_inventory.sql", "README.md", "001_initial.sql", "008_account_privacy.sql"];
    assert.deepEqual(selectMigrationFiles(files, []), ["001_initial.sql", "008_account_privacy.sql", "009_monthly_inventory.sql"]);
    assert.deepEqual(selectMigrationFiles(files, ["009_monthly_inventory.sql"]), ["009_monthly_inventory.sql"]);
    assert.deepEqual(selectMigrationFiles(files, ["009_monthly_inventory.sql", "008_account_privacy.sql"]), [
      "008_account_privacy.sql", "009_monthly_inventory.sql"
    ]);
    for (const selected of [
      ["..\\009_monthly_inventory.sql"], ["../009_monthly_inventory.sql"], ["migrations/009_monthly_inventory.sql"],
      ["Q:\\009_monthly_inventory.sql"], ["009_monthly_inventory.sql; drop table app_user"],
      ["010_missing.sql"], ["README.md"], ["--all"], ["009_monthly_inventory.sql", "009_monthly_inventory.sql"]
    ]) assert.throws(() => selectMigrationFiles(files, selected));
    for (const role of ["", 'runtime";drop table app_user;', "role name"]) {
      assert.throws(() => runtimeGrantStatements(role));
    }
    assert.equal(runtimeGrantStatements("runtime-safe.role").some((statement) => /\bgrant all\b/i.test(statement)), false);
  });

  it("plans only 009 and inventory grants for selected runs while preserving the full no-argument plan", () => {
    const files = ["001_initial.sql", "008_account_privacy.sql", "009_monthly_inventory.sql", "010_account_profile.sql", "012_inventory_grant_extension.sql", "013_projects.sql"];
    const selected = createMigrationPlan(files, ["009_monthly_inventory.sql"], "inventory_selected_runtime_test");
    assert.deepEqual(selected.migrations, ["009_monthly_inventory.sql"]);
    assert.deepEqual(selected.grants.map((statement) => statement.replace(/\s+/g, " ").trim()), [
      'grant select, insert, update on inventory_person, inventory_entry to "inventory_selected_runtime_test"',
      'grant select, insert, delete on inventory_privacy_grant to "inventory_selected_runtime_test"',
      'grant usage, select on sequence inventory_revision_seq to "inventory_selected_runtime_test"'
    ]);
    const full = createMigrationPlan(files, [], "inventory_selected_runtime_test");
    assert.deepEqual(full.migrations, files);
    assert.equal(full.grants.length, 12);
    assert.equal(full.grants.some((statement) => statement.includes("on family_ledger, ledger_transaction")), true);
    assert.equal(full.grants.some((statement) => statement.includes("on user_privacy")), true);
    assert.deepEqual(createMigrationPlan(files, ["009_monthly_inventory.sql"]).grants, []);
    assert.deepEqual(createMigrationPlan(files, ["008_account_privacy.sql"], "inventory_selected_runtime_test").grants, []);
  });

  it("applies selected-009 grants without widening any pre-existing legacy ACLs", async () => {
    const role = "inventory_selected_runtime_test";
    await db.database.exec(`create role ${role}`);
    const legacyObjects = [
      "app_user", "auth_principal", "family_ledger", "ledger_transaction", "ledger_member",
      "ledger_invitation", "ledger_category", "user_privacy", "account_profile", "sync_version_seq", "ledger_category_id_seq"
    ];
    await db.database.exec(
      `grant select on app_user, auth_principal, family_ledger, ledger_transaction,
         ledger_member, ledger_invitation, ledger_category, user_privacy to ${role};
       grant select on sequence sync_version_seq, ledger_category_id_seq to ${role}`
    );
    const legacyAcls = async () => (await db.database.query(
      "select relname, relacl::text from pg_class where relname = any($1::text[]) order by relname",
      [legacyObjects]
    )).rows;
    const baseline = await legacyAcls();
    const plan = createMigrationPlan(
      ["001_initial.sql", "008_account_privacy.sql", "009_monthly_inventory.sql"],
      ["009_monthly_inventory.sql"], role
    );
    for (const filename of plan.migrations) {
      await db.database.exec(await readFile(resolve(migrationDirectory, filename), "utf8"));
    }
    for (const statement of plan.grants) await db.database.exec(statement);
    assert.deepEqual(await legacyAcls(), baseline);
    const permissions = (await db.database.query(
      `select has_table_privilege($1, 'ledger_transaction', 'UPDATE') as legacy_write,
              has_table_privilege($1, 'user_privacy', 'UPDATE') as privacy_write,
              has_sequence_privilege($1, 'sync_version_seq', 'USAGE') as legacy_sequence,
              has_table_privilege($1, 'inventory_person', 'INSERT') as people,
              has_table_privilege($1, 'inventory_entry', 'UPDATE') as entries,
              has_table_privilege($1, 'inventory_privacy_grant', 'DELETE') as cleanup,
              has_sequence_privilege($1, 'inventory_revision_seq', 'USAGE') as revisions`,
      [role]
    )).rows[0];
    assert.deepEqual(permissions, {
      legacy_write: false, privacy_write: false, legacy_sequence: false,
      people: true, entries: true, cleanup: true, revisions: true
    });
  });

  it("executes the new handlers with only the declared new DML/sequence grants, not snapshot deletion or grant updates", async () => {
    const f = await inventoryFixture(db);
    await db.database.exec("create role inventory_runtime_test; grant usage on schema public to inventory_runtime_test");
    for (const statement of runtimeGrantStatements("inventory_runtime_test")) await db.database.exec(statement);
    await db.database.exec("grant select on app_user, auth_principal to inventory_runtime_test");
    const privileges = (await db.database.query(
      `select has_table_privilege('inventory_runtime_test', 'inventory_entry', 'DELETE') as erase_entries,
              has_table_privilege('inventory_runtime_test', 'inventory_person', 'DELETE') as erase_people,
              has_table_privilege('inventory_runtime_test', 'inventory_privacy_grant', 'UPDATE') as alter_grants,
              has_sequence_privilege('inventory_runtime_test', 'inventory_revision_seq', 'USAGE') as revisions`
    )).rows[0];
    assert.deepEqual(privileges, { erase_entries: false, erase_people: false, alter_grants: false, revisions: true });
    await db.database.exec("set role inventory_runtime_test");
    try {
      const token = await f.unlock();
      const profile = await f.handlers.inventoryPeopleCreate(inventoryRequest(
        "POST", `inventory/people?ledgerId=${ledgerId}`, { token, body: { name: "Name only" } }
      ), f.context);
      assertStatus(profile, 200);
      const saved = await f.handlers.inventoryEntryWrite(inventoryRequest(
        "PUT", `inventory/entries/${entryId}?ledgerId=${ledgerId}`,
        { token, id: entryId, body: { ...basicDraft, personId: profile.jsonBody.person.id, month: "2026-09", expectedRevision: 0 } }
      ), f.context);
      assertStatus(saved, 200);
      const fetched = await f.handlers.inventoryGet(inventoryRequest(
        "GET", `inventory?ledgerId=${ledgerId}&month=2026-10`, { token }
      ), f.context);
      assertStatus(fetched, 200);
      assert.equal(fetched.jsonBody.entries[0].carried, true);
      assertStatus(await f.handlers.inventoryEntryWrite(inventoryRequest(
        "DELETE", `inventory/entries/${entryId}?ledgerId=${ledgerId}`,
        { token, id: entryId, body: { month: "2026-10", expectedRevision: saved.jsonBody.entry.revision } }
      ), f.context), 200);
      assertStatus(await f.handlers.inventoryPeoplePatch(inventoryRequest(
        "PATCH", `inventory/people/${profile.jsonBody.person.id.slice(8)}?ledgerId=${ledgerId}`,
        { token, id: profile.jsonBody.person.id.slice(8), body: { name: "Archived", active: false, version: 1 } }
      ), f.context), 200);
      await assert.rejects(() => db.database.query("delete from inventory_entry where ledger_id = $1", [ledgerId]), sqlCode("42501"));
    } finally {
      await db.database.exec("reset role");
    }
  });
});

describe("real PostgreSQL migration and snapshot constraints (PGlite)", () => {
  it("reruns 009 without rewriting existing privacy, transaction, category or inventory data", async () => {
    const f = await inventoryFixture(db);
    await f.unlock();
    await insertRow();
    await db.database.query("insert into inventory_person (ledger_id, name) values ($1, 'Person')", [ledgerId]);
    await db.database.query(
      "insert into ledger_transaction (owner_id, ledger_id, sync_id, payload) values ($1, $1, $2, $3::jsonb)",
      [aliceId, secondEntryId, '{"sentinel":"existing transaction"}']
    );
    await db.database.query(
      "insert into ledger_category (ledger_id, name, type, icon, color) values ($1, 'Category', 'EXPENSE', 'test', '#123456')",
      [ledgerId]
    );
    const tables = [
      "app_user", "auth_principal", "family_ledger", "ledger_member", "ledger_transaction",
      "ledger_category", "user_privacy", "inventory_person", "inventory_entry", "inventory_privacy_grant"
    ];
    const snapshot = async () => {
      const result: Record<string, unknown> = {};
      for (const table of tables) {
        result[table] = (await db.database.query(`select to_jsonb(t)::text as value from ${table} t order by to_jsonb(t)::text`)).rows;
      }
      result.sequence = (await db.database.query("select last_value::text, is_called from inventory_revision_seq")).rows;
      return result;
    };
    const baseline = await snapshot();
    const sql = await readFile(resolve(migrationDirectory, "009_monthly_inventory.sql"), "utf8");
    await db.database.exec(sql);
    await db.database.exec(sql);
    assert.deepEqual(await snapshot(), baseline);
  });

  it("enforces person-kind exclusivity, ledger-scoped profile FKs and referential history", async () => {
    await db.database.query(
      "insert into inventory_person (id, ledger_id, name) values ($1, $2, 'Foreign profile')",
      [secondEntryId, foreignLedgerId]
    );
    await assert.rejects(() => insertRow({ person_user_id: null }), sqlCode("23514"));
    await assert.rejects(() => insertRow({ person_profile_id: secondEntryId }), sqlCode("23514"));
    await assert.rejects(() => insertRow({ person_user_id: null, person_profile_id: secondEntryId }), sqlCode("23503"));
    await assert.rejects(() => insertRow({ person_user_id: entryId }), sqlCode("23503"));
    await db.database.query("insert into inventory_person (id, ledger_id, name) values ($1, $2, 'Local profile')", [entryId, ledgerId]);
    await insertRow({ person_user_id: null, person_profile_id: entryId });
    await assert.rejects(() => db.database.query("delete from inventory_person where ledger_id = $1 and id = $2", [ledgerId, entryId]), sqlCode("23503"));
    await assert.rejects(() => db.database.query("insert into inventory_person (ledger_id, name) values ($1, 'LOCAL PROFILE')", [ledgerId]), sqlCode("23505"));
    await assert.rejects(() => db.database.query("insert into inventory_person (ledger_id, name) values ($1, ' ')", [ledgerId]), sqlCode("23514"));
  });

  it("rejects nonfinite/negative/out-of-range balances, unsupported enums, nonmonthly dates and unsafe revisions", async () => {
    for (const balance of ["-0.01", "100000000000000.00", "NaN", "Infinity", "-Infinity"]) {
      await assert.rejects(() => insertRow({ balance }), sqlCode("23514", "22003"));
    }
    for (const override of [
      { month: "2026-09-02" }, { month: "infinity" }, { month: "1899-12-01" }, { month: "2201-01-01" },
      { channel_type: "CRYPTO" }, { asset_class: "INSURANCE" }, { currency: "EUR" },
      { name: "" }, { channel_name: " " }, { revision: "0" }, { revision: "9007199254740992" },
      { channel_type: "INSURANCE", asset_class: "DEPOSIT" }
    ]) await assert.rejects(() => insertRow(override), sqlCode("23514"));
    const maximum = await insertRow({ balance: "99999999999999.99" });
    assert.equal(maximum.rows[0].balance, "99999999999999.99");
    const nullable = await insertRow({ entry_id: secondEntryId, balance: null });
    assert.equal(nullable.rows[0].balance, null);
    assert.ok(Number(nullable.rows[0].revision) > Number(maximum.rows[0].revision));
  });

  it("enforces complete bounded insurance schedules with paired benefits, including a legitimate zero benefit", async () => {
    const policy = {
      channel_type: "INSURANCE", asset_class: "INVESTMENT", balance: null,
      premium_start_year: 2020, premium_years: null, premium_month: 3, annual_premium: "100.00",
      benefit_start_year: 2040, benefit_years: 20, benefit_month: 9, annual_benefit: "0.00"
    };
    for (const override of [
      { premium_start_year: null }, { premium_start_year: 1899 }, { premium_start_year: 2201 },
      { premium_years: 0 }, { premium_years: 201 }, { premium_month: null }, { premium_month: 13 },
      { annual_premium: null }, { annual_premium: "0" }, { annual_premium: "NaN" },
      { annual_premium: "100000000000000" }, { annual_premium: "Infinity" },
      { benefit_start_year: 2019 }, { benefit_start_year: 2201 }, { benefit_start_year: null },
      { benefit_month: null }, { benefit_month: 0 }, { benefit_years: 0 }, { benefit_years: 201 },
      { annual_benefit: null }, { annual_benefit: "-1" }, { annual_benefit: "NaN" },
      { channel_type: "BANK" }, { asset_class: "WEALTH" }
    ]) await assert.rejects(() => insertRow({ ...policy, ...override }), sqlCode("23514", "22003"));
    await insertRow(policy);
    const stored = (await db.database.query("select balance::text, annual_premium::text, annual_benefit::text from inventory_entry")).rows[0];
    assert.deepEqual(stored, { balance: null, annual_premium: "100.00", annual_benefit: "0.00" });
    assert.equal((await db.database.query("select count(*)::integer as count from ledger_transaction")).rows[0].count, 0);
    await insertRow({ entry_id: secondEntryId, channel_type: "INSURANCE", asset_class: "INVESTMENT", balance: null });
  });

  it("stores only well-formed hashes, current-account FKs and finite exact five-minute grant intervals", async () => {
    await inventoryFixture(db);
    const insert = (hash: string, created: string, expires: string, userId = aliceId) => db.database.query(
      `insert into inventory_privacy_grant
       (token_hash, user_id, settings_version, created_at, expires_at) values ($1, $2, 1, $3, $4)`,
      [hash, userId, created, expires]
    );
    for (const hash of ["token", "a".repeat(63), "A".repeat(64), "z".repeat(64)]) {
      await assert.rejects(() => insert(hash, "2026-09-06T08:00:00Z", "2026-09-06T08:05:00Z"), sqlCode("23514"));
    }
    await assert.rejects(() => insert("a".repeat(64), "infinity", "infinity"), sqlCode("23514"));
    await assert.rejects(() => insert("a".repeat(64), "2026-09-06T08:00:00Z", "2026-09-06T08:06:00Z"), sqlCode("23514"));
    await assert.rejects(() => insert("a".repeat(64), "2026-09-06T08:00:00Z", "2026-09-06T08:05:00Z", entryId), sqlCode("23503"));
    await insert("a".repeat(64), "2026-09-06T08:00:00Z", "2026-09-06T08:05:00Z", bobId);
  });
});
