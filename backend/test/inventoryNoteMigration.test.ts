import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { createMigrationPlan, runtimeGrantStatements } from "../scripts/migrate.js";
import {
  aliceId, assertStatus, basicDraft, entryId, inventoryFixture, inventoryRequest,
  InventoryTestDatabase, ledgerId, migrationDirectory, secondEntryId
} from "./inventoryTestSupport.js";

const migration = "014_inventory_entry_notes.sql";
const db = new InventoryTestDatabase();
before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());
const sqlCode = (...codes: string[]) => (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && codes.includes(String(error.code));

function insertLegacyEntry(database = db) {
  return database.database.query(
    `insert into inventory_entry
       (ledger_id, month, entry_id, person_user_id, name, channel_type, channel_name, asset_class, balance)
     values ($1, '2026-09-01', $2, $1, 'Existing account', 'BANK', 'Bank', 'DEPOSIT', '123.45')`,
    [ledgerId, entryId]
  );
}

describe("additive monthly entry-note migration", () => {
  it("upgrades 013 rows as null, leaves unrelated data/revisions/ACLs alone, and reruns without rewriting notes", async () => {
    const old = new InventoryTestDatabase();
    try {
      await old.initialize("013_projects.sql");
      await old.reset();
      const f = await inventoryFixture(old);
      const token = await f.unlock();
      await insertLegacyEntry(old);
      await old.database.query(
        "insert into ledger_transaction (owner_id, ledger_id, sync_id, payload) values ($1, $1, $2, $3::jsonb)",
        [aliceId, secondEntryId, '{"sentinel":"existing transaction"}']
      );
      await old.database.exec(
        `create role inventory_note_upgrade_test;
         grant select, insert, update on inventory_entry to inventory_note_upgrade_test;
         grant select on ledger_transaction to inventory_note_upgrade_test`
      );
      const unrelatedState = async () => {
        const state: Record<string, unknown> = {};
        for (const table of [
          "app_user", "auth_principal", "family_ledger", "ledger_member", "ledger_transaction",
          "ledger_category", "user_privacy", "inventory_privacy_grant", "inventory_person",
          "account_profile", "project_definition", "project_ledger_binding"
        ]) {
          state[table] = (await old.database.query(
            `select to_jsonb(t)::text as value from ${table} t order by to_jsonb(t)::text`
          )).rows;
        }
        for (const sequence of ["inventory_revision_seq", "sync_version_seq"]) {
          state[sequence] = (await old.database.query(`select last_value::text, is_called from ${sequence}`)).rows;
        }
        state.acls = (await old.database.query(
          "select relname, relacl::text from pg_class where relnamespace = 'public'::regnamespace order by relname"
        )).rows;
        state.columnAcls = (await old.database.query(
          `select attname, attacl::text from pg_attribute
            where attrelid = 'inventory_entry'::regclass and attname <> 'note' order by attname`
        )).rows;
        return state;
      };
      const before = await unrelatedState();
      const entries = (await old.database.query("select to_jsonb(e) as value from inventory_entry e")).rows;
      const sql = await readFile(resolve(migrationDirectory, migration), "utf8");
      await old.database.exec(sql);
      await old.database.exec(sql);
      assert.deepEqual(await unrelatedState(), before);
      assert.deepEqual((await old.database.query("select to_jsonb(e) - 'note' as value from inventory_entry e")).rows, entries);
      assert.deepEqual((await old.database.query("select note from inventory_entry")).rows, [{ note: null }]);
      assert.deepEqual((await old.database.query(
        `select data_type, is_nullable, column_default from information_schema.columns
          where table_schema = 'public' and table_name = 'inventory_entry' and column_name = 'note'`
      )).rows, [{ data_type: "text", is_nullable: "YES", column_default: null }]);
      await old.database.query("update inventory_entry set note = $1", ["Existing migrated note 😀"]);
      const withNote = (await old.database.query("select to_jsonb(e) as value from inventory_entry e")).rows;
      await old.database.exec(sql);
      assert.deepEqual((await old.database.query("select to_jsonb(e) as value from inventory_entry e")).rows, withNote);
      assert.deepEqual(await unrelatedState(), before);
      await old.database.exec(await readFile(resolve(migrationDirectory, "015_inventory_lending.sql"), "utf8"));
      const response = await f.handlers.inventoryGet(inventoryRequest(
        "GET", `inventory?ledgerId=${ledgerId}&month=2026-10`, { token }
      ), f.context);
      assertStatus(response, 200);
      assert.equal(response.jsonBody.entries[0].note, "Existing migrated note 😀");
      assert.equal(response.jsonBody.entries[0].carried, true);
    } finally {
      await old.database.close();
    }
  });

  it("constrains stored notes to canonical text and at most 300 UTF-16 units rather than 300 code points", async () => {
    await insertLegacyEntry();
    const update = (note: string | null) => db.database.query(
      "update inventory_entry set note = $1 where ledger_id = $2 and entry_id = $3 returning note",
      [note, ledgerId, entryId]
    );
    for (const note of [
      null, "中文  Ａ e\u0301\t😀\r\n  Second line", "中".repeat(300), "😀".repeat(150),
      `${"a".repeat(298)}😀`, "\u{10ffff}".repeat(150)
    ]) {
      assert.equal((await update(note)).rows[0].note, note);
    }
    const whitespace = [
      " ", "\t", "\n", "\r", "\u00a0", "\u1680", "\u2000", "\u2001", "\u2002", "\u2003",
      "\u2004", "\u2005", "\u2006", "\u2007", "\u2008", "\u2009", "\u200a", "\u2028",
      "\u2029", "\u202f", "\u205f", "\u3000", "\ufeff"
    ];
    const controls = Array.from({ length: 160 }, (_, index) => index)
      .filter((code) => (code > 0 && code < 32 && ![9, 10, 13].includes(code)) || code >= 127)
      .map((code) => `Before${String.fromCharCode(code)}after`);
    for (const note of [
      "", "x".repeat(301), "😀".repeat(151), `${"x".repeat(299)}😀`,
      ...whitespace, ...whitespace.map((space) => `${space}note`),
      ...whitespace.map((space) => `note${space}`), ...controls
    ]) {
      await assert.rejects(() => update(note), sqlCode("23514"), JSON.stringify(note));
    }
    await assert.rejects(() => update("before\u0000after"), sqlCode("22021"));
    assert.equal((await update(null)).rows[0].note, null);
  });

  it("selects only 014 with no new grants and runs note read/write/clear under the existing runtime privileges", async () => {
    const role = "inventory_note_runtime_test";
    const files = await readdir(migrationDirectory);
    const plan = createMigrationPlan(files, [migration], role);
    assert.deepEqual(plan.migrations, [migration]);
    assert.deepEqual(plan.grants, []);
    const f = await inventoryFixture(db);
    await db.database.exec(`create role ${role}; grant usage on schema public to ${role}`);
    for (const statement of runtimeGrantStatements(role)) await db.database.exec(statement);
    await db.database.exec(`grant select on app_user, auth_principal to ${role}`);
    assert.deepEqual((await db.database.query(
      `select has_column_privilege($1, 'inventory_entry', 'note', 'SELECT') as read,
              has_column_privilege($1, 'inventory_entry', 'note', 'INSERT') as create,
              has_column_privilege($1, 'inventory_entry', 'note', 'UPDATE') as edit,
              has_table_privilege($1, 'inventory_entry', 'DELETE') as erase`,
      [role]
    )).rows[0], { read: true, create: true, edit: true, erase: false });
    await db.database.exec(`set role ${role}`);
    try {
      const token = await f.unlock();
      const save = (expectedRevision: number, note: string | null) => f.handlers.inventoryEntryWrite(inventoryRequest(
        "PUT", `inventory/entries/${entryId}?ledgerId=${ledgerId}`, {
          token, id: entryId, body: { ...basicDraft, month: "2026-09", expectedRevision, note }
        }
      ), f.context);
      const saved = await save(0, "Runtime note 😀");
      assertStatus(saved, 200);
      assert.equal(saved.jsonBody.entry.note, "Runtime note 😀");
      const read = await f.handlers.inventoryGet(inventoryRequest(
        "GET", `inventory?ledgerId=${ledgerId}&month=2026-10`, { token }
      ), f.context);
      assertStatus(read, 200);
      assert.equal(read.jsonBody.entries[0].note, "Runtime note 😀");
      const cleared = await save(saved.jsonBody.entry.revision, null);
      assertStatus(cleared, 200);
      assert.equal(cleared.jsonBody.entry.note, null);
    } finally {
      await db.database.exec("reset role");
    }
  });
});
