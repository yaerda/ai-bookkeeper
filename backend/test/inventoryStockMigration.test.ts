import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { resolve } from "node:path";
import { after, before, beforeEach, describe, it } from "node:test";
import { createMigrationPlan, runtimeGrantStatements } from "../scripts/migrate.js";
import {
  aliceId, assertStatus, entryId, inventoryFixture, inventoryRequest,
  InventoryTestDatabase, ledgerId, migrationDirectory, secondEntryId
} from "./inventoryTestSupport.js";

const db = new InventoryTestDatabase();
before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());
const stockColumns = [
  "stock_market", "stock_symbol", "stock_shares", "stock_unit_price", "stock_quote_month", "stock_quoted_at",
  "stock_fetched_at", "stock_quote_source", "stock_quote_name", "stock_quote_kind", "stock_delay_minutes", "stock_time_zone"
];
const valid: Record<string, unknown> = {
  ledger_id: ledgerId, month: "2026-09-01", entry_id: entryId, person_user_id: aliceId,
  name: "Stock account", channel_type: "BROKER", channel_name: "Broker", asset_class: "INVESTMENT",
  currency: "USD", balance: "250.63", stock_market: "US", stock_symbol: "AAPL", stock_shares: "2.5",
  stock_unit_price: "100.25", stock_quote_month: "2026-09-01",
  stock_quoted_at: "2026-09-04T20:00:00Z", stock_fetched_at: "2026-09-06T14:00:00Z",
  stock_quote_source: "Public price", stock_quote_name: "Apple Inc.", stock_quote_kind: "LATEST",
  stock_delay_minutes: null, stock_time_zone: "America/New_York"
};
async function insertStock(overrides: Record<string, unknown> = {}) {
  const row = { ...valid, ...overrides };
  return db.database.query(
    `insert into inventory_entry (${Object.keys(row).join(",")}) values (${Object.keys(row).map((_, i) => `$${i + 1}`).join(",")})`,
    Object.values(row)
  );
}
const sqlCode = (...codes: string[]) => (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && codes.includes(String(error.code));

describe("additive stock and session-extension migrations", () => {
  it("upgrades existing 009/010 data without changing old values, privacy rows, grant expiries or prior ACLs", async () => {
    const old = new InventoryTestDatabase();
    try {
      await old.initialize("010_account_profile.sql");
      await old.reset();
      const f = await inventoryFixture(old);
      await f.unlock();
      await old.database.query(
        `insert into inventory_entry (ledger_id, month, entry_id, person_user_id, name, channel_type, channel_name, asset_class, balance)
         values ($1, '2026-09-01', $2, $1, 'Manual broker', 'BROKER', 'Broker', 'DEPOSIT', '123.45')`,
        [ledgerId, entryId]
      );
      const beforeEntry = (await old.database.query("select to_jsonb(e) as value from inventory_entry e")).rows;
      const beforeGrant = (await old.database.query("select to_jsonb(g) as value from inventory_privacy_grant g")).rows;
      const beforePrivacy = (await old.database.query("select to_jsonb(p) as value from user_privacy p order by user_id")).rows;
      const acls = (await old.database.query(
        "select relname, relacl::text from pg_class where relname in ('inventory_entry','inventory_privacy_grant','account_profile','user_privacy') order by relname"
      )).rows;
      for (let pass = 0; pass < 2; pass++) {
        for (const file of ["011_inventory_stock_positions.sql", "012_inventory_grant_extension.sql"]) {
          await old.database.exec(await readFile(resolve(migrationDirectory, file), "utf8"));
        }
      }
      assert.deepEqual((await old.database.query("select to_jsonb(e) - $1::text[] as value from inventory_entry e", [stockColumns])).rows, beforeEntry);
      assert.deepEqual((await old.database.query("select to_jsonb(g) - 'extended_at' as value from inventory_privacy_grant g")).rows, beforeGrant);
      assert.deepEqual((await old.database.query("select to_jsonb(p) as value from user_privacy p order by user_id")).rows, beforePrivacy);
      assert.deepEqual((await old.database.query(
        "select relname, relacl::text from pg_class where relname in ('inventory_entry','inventory_privacy_grant','account_profile','user_privacy') order by relname"
      )).rows, acls);
    } finally { await old.database.close(); }
  });

  it("enforces complete metadata, market currency/symbol, finite decimals and exact half-up value", async () => {
    for (const override of [
      { stock_market: null }, { stock_symbol: null }, { stock_shares: null }, { stock_unit_price: null },
      { stock_quote_month: null }, { stock_quoted_at: null }, { stock_fetched_at: null },
      { stock_quote_source: null }, { stock_quote_kind: null }, { stock_time_zone: null },
      { balance: null }, { balance: "250.62" }, { currency: "CNY" }, { channel_type: "BANK" },
      { asset_class: "DEPOSIT" }, { stock_symbol: "aapl" }, { stock_symbol: "AAPL/../secret" },
      { stock_market: "HK" }, { stock_quote_month: "2026-10-01" }, { stock_quote_month: "2026-09-02" },
      { stock_quote_kind: "ADJUSTED" }, { stock_quoted_at: "infinity" },
      { stock_fetched_at: "infinity" }, { stock_quoted_at: "2026-09-07T20:00:00Z" },
      { stock_quote_kind: "MONTH_END", stock_quoted_at: "2026-08-31T20:00:00Z" },
      { stock_quote_source: "" }, { stock_quote_name: "" }, { stock_delay_minutes: -1 },
      { stock_shares: "-1" }, { stock_shares: "NaN" }, { stock_unit_price: "NaN" },
      { stock_shares: "1000000000000" }, { stock_unit_price: "100000000" }, { stock_unit_price: "0" }
    ]) await assert.rejects(() => insertStock(override), sqlCode("23514", "22003"));
    await insertStock();
    const row = (await db.database.query("select balance::text, stock_shares::text, stock_unit_price::text from inventory_entry")).rows[0];
    assert.deepEqual(row, { balance: "250.63", stock_shares: "2.50000000", stock_unit_price: "100.250000" });
    await insertStock({
      entry_id: secondEntryId, month: "2026-11-01",
      stock_shares: "0.00000001", stock_unit_price: "99999999.999999", balance: "1.00"
    });
  });

  it("permits only five/ten-minute finite grants and renewal markers within the old original lifetime", async () => {
    await inventoryFixture(db);
    const insert = (minutes: number, marker: string | null) => db.database.query(
      `insert into inventory_privacy_grant (token_hash, user_id, settings_version, created_at, expires_at, extended_at)
       values ($1, $2, 1, '2026-09-06T08:00:00Z', '2026-09-06T08:00:00Z'::timestamptz + $3 * interval '1 minute', $4)`,
      [String(minutes).padStart(64, "0"), aliceId, minutes, marker]
    );
    for (const minutes of [0, 1, 6, 11, 15]) await assert.rejects(() => insert(minutes, null), sqlCode("23514"));
    await assert.rejects(() => insert(5, "infinity"), sqlCode("23514"));
    await assert.rejects(() => insert(5, "2026-09-06T07:59:59Z"), sqlCode("23514"));
    await assert.rejects(() => insert(5, "2026-09-06T08:05:00Z"), sqlCode("23514"));
    await insert(5, "2026-09-06T08:04:50Z");
    await insert(10, null);
  });

  it("selects only 011/012 and only the extended_at column grant, leaving table and unrelated column ACLs untouched", async () => {
    const files = await readdir(migrationDirectory);
    const role = "stock_extension_runtime_test";
    assert.deepEqual(createMigrationPlan(files, ["011_inventory_stock_positions.sql"], role).grants, []);
    const plan = createMigrationPlan(files, ["012_inventory_grant_extension.sql", "011_inventory_stock_positions.sql"], role);
    assert.deepEqual(plan.migrations, ["011_inventory_stock_positions.sql", "012_inventory_grant_extension.sql"]);
    assert.deepEqual(plan.grants, [`grant update (extended_at) on inventory_privacy_grant to "${role}"`]);
    await db.database.exec(`create role ${role}; grant usage on schema public to ${role}`);
    for (const statement of runtimeGrantStatements(role, ["009_monthly_inventory.sql", "010_account_profile.sql"])) await db.database.exec(statement);
    await db.database.exec(
      `grant select on app_user, auth_principal, family_ledger, ledger_member to ${role};
       grant select, insert, update on user_privacy to ${role}`
    );
    const tableAcls = async () => (await db.database.query(
      `select relname, relacl::text from pg_class where relnamespace = 'public'::regnamespace order by relname`
    )).rows;
    const baseline = await tableAcls();
    for (const statement of plan.grants) await db.database.exec(statement);
    assert.deepEqual(await tableAcls(), baseline);
    const permissions = (await db.database.query(
      `select has_table_privilege($1, 'inventory_privacy_grant', 'UPDATE') as entire_table,
              has_column_privilege($1, 'inventory_privacy_grant', 'extended_at', 'UPDATE') as marker,
              has_column_privilege($1, 'inventory_privacy_grant', 'expires_at', 'UPDATE') as expiry,
              has_column_privilege($1, 'inventory_privacy_grant', 'created_at', 'UPDATE') as created,
              has_column_privilege($1, 'inventory_privacy_grant', 'settings_version', 'UPDATE') as version`,
      [role]
    )).rows[0];
    assert.deepEqual(permissions, { entire_table: false, marker: true, expiry: false, created: false, version: false });
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    await db.database.exec(`set role ${role}`);
    try {
      const extended = await f.handlers.inventoryExtend(inventoryRequest("POST", "inventory/extend", {
        token, body: { version: 1, minutes: 10 }
      }), f.context);
      assertStatus(extended, 200);
      const written = await f.handlers.inventoryEntryWrite(inventoryRequest("PUT", `inventory/entries/${entryId}?ledgerId=${ledgerId}`, {
        token, id: entryId,
        body: {
          personId: `user:${aliceId}`, name: "Stock", channelType: "BROKER", channelName: "Broker",
          assetClass: "INVESTMENT", currency: "USD", balance: null, insurance: null,
          position: { market: "US", symbol: "AAPL", shares: "2.5" }, month: "2026-09", expectedRevision: 0
        }
      }), f.context);
      assertStatus(written, 200);
      assert.equal(written.jsonBody.entry.balance, "250.63");
      await assert.rejects(() => db.database.query("update inventory_privacy_grant set expires_at = expires_at + interval '5 minutes'"), sqlCode("42501"));
    } finally { await db.database.exec("reset role"); }
  });
});
