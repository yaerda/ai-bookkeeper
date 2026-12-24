import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { it } from "node:test";
import { createMigrationPlan, runtimeGrantStatements } from "../scripts/migrate.js";
import {
  assertStatus, basicDraft, entryId, inventoryFixture, inventoryRequest,
  InventoryTestDatabase, ledgerId, migrationDirectory
} from "./inventoryTestSupport.js";

const migration = "015_inventory_lending.sql";
const constraintError = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "23514";

it("upgrades 014 additively, preserves existing rows and ACLs, and constrains lending without relaxing unsigned balances", async () => {
  const db = new InventoryTestDatabase();
  try {
    await db.initialize("014_inventory_entry_notes.sql");
    await db.reset();
    await db.database.query(
      `insert into inventory_entry
       (ledger_id, month, entry_id, person_user_id, name, channel_type, channel_name, asset_class, balance, note)
       values ($1, '2026-09-01', $2, $1, 'Existing asset', 'BANK', 'Existing bank', 'DEPOSIT', '123.45', 'Keep note')`,
      [ledgerId, entryId]
    );
    const role = "inventory_lending_upgrade_test";
    await db.database.exec(`create role ${role}; grant usage on schema public to ${role}`);
    for (const statement of runtimeGrantStatements(role)) await db.database.exec(statement);
    await db.database.exec(`grant select on app_user, auth_principal to ${role}`);
    const metadata = async () => ({
      acls: (await db.database.query("select relname, relacl::text from pg_class where relnamespace = 'public'::regnamespace order by relname")).rows,
      sequence: (await db.database.query("select last_value::text, is_called from inventory_revision_seq")).rows
    });
    const before = await metadata();
    const entries = (await db.database.query("select to_jsonb(e) as value from inventory_entry e")).rows;
    const sql = await readFile(resolve(migrationDirectory, migration), "utf8");
    await db.database.exec(sql);
    await db.database.exec(sql);
    assert.deepEqual(await metadata(), before);
    assert.deepEqual((await db.database.query("select to_jsonb(e) - 'lending_direction' as value from inventory_entry e")).rows, entries);
    assert.deepEqual((await db.database.query("select lending_direction from inventory_entry")).rows, [{ lending_direction: null }]);
    assert.deepEqual(createMigrationPlan(await readdir(migrationDirectory), [migration], role), {
      migrations: [migration], grants: []
    });
    assert.deepEqual((await db.database.query(
      `select has_column_privilege($1, 'inventory_entry', 'lending_direction', 'SELECT') as read,
              has_column_privilege($1, 'inventory_entry', 'lending_direction', 'INSERT') as create,
              has_column_privilege($1, 'inventory_entry', 'lending_direction', 'UPDATE') as edit,
              has_table_privilege($1, 'inventory_entry', 'DELETE') as erase`,
      [role]
    )).rows[0], { read: true, create: true, edit: true, erase: false });
    for (const [assetClass, direction, balance] of [
      ["LENDING", null, "123.45"], ["LENDING", "INVALID", "123.45"],
      ["DEPOSIT", "BORROWED", "123.45"], ["LENDING", "BORROWED", "-123.45"],
      ["UNKNOWN", null, "123.45"]
    ]) await assert.rejects(() => db.database.query(
      "update inventory_entry set asset_class = $1, lending_direction = $2, balance = $3",
      [assetClass, direction, balance]
    ), constraintError);
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    await db.database.exec(`set role ${role}`);
    try {
      const revision = (await db.database.query("select revision::text from inventory_entry")).rows[0].revision;
      const response = await f.handlers.inventoryEntryWrite(inventoryRequest(
        "PUT", `inventory/entries/${entryId}?ledgerId=${ledgerId}`, {
          token, id: entryId, body: {
            ...basicDraft, month: "2026-09", expectedRevision: Number(revision),
            assetClass: "LENDING", lendingDirection: "BORROWED", balance: "123.45"
          }
        }
      ), f.context);
      assertStatus(response, 200);
      assert.equal(response.jsonBody.entry.note, "Keep note");
      assert.equal(response.jsonBody.entry.lendingDirection, "BORROWED");
      const history = await f.handlers.inventoryHistory(inventoryRequest(
        "GET", `inventory/history?ledgerId=${ledgerId}&month=2026-10&groupBy=CHANNEL`, { token }
      ), f.context);
      assertStatus(history, 200);
      assert.equal(history.jsonBody.points.at(-1).groups[0].total, "-123.45");
    } finally {
      await db.database.exec("reset role");
    }
    const lending = (await db.database.query("select to_jsonb(e) as value from inventory_entry e")).rows;
    await db.database.exec(sql);
    assert.deepEqual((await db.database.query("select to_jsonb(e) as value from inventory_entry e")).rows, lending);
  } finally {
    await db.database.close();
  }
});
