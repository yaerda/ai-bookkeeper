import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { inventoryGrantDurationMs, inventoryGrantHash } from "../src/shared/inventoryPrivacy.js";
import {
  aliceId, assertStatus, inventoryFixture, inventoryRequest, InventoryTestDatabase, ledgerId, type Account
} from "./inventoryTestSupport.js";

const db = new InventoryTestDatabase();
before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());
type Fixture = Awaited<ReturnType<typeof inventoryFixture>>;
function extend(f: Fixture, token: string | null, body: unknown, account: Account = "alice") {
  return f.handlers.inventoryExtend(inventoryRequest("POST", "inventory/extend", { token, body, account }), f.context);
}
function read(f: Fixture, token: string) {
  return f.handlers.inventoryGet(inventoryRequest("GET", `inventory?ledgerId=${ledgerId}&month=2026-09`, { token }), f.context);
}

describe("explicit account-bound five/ten-minute display renewal", () => {
  it("requires bearer, current grant, strict version/minutes and no ledger/user scope", async () => {
    const f = await inventoryFixture(db);
    assertStatus(await f.handlers.inventoryExtend(inventoryRequest("POST", "inventory/extend", {
      account: "unauthenticated", rawBody: "{"
    }), f.context), 401);
    assertStatus(await extend(f, null, { version: 1, minutes: 5 }), 423);
    const token = await f.unlock();
    for (const body of [
      { version: 1 }, { minutes: 5 }, { version: "1", minutes: 5 }, { version: 1, minutes: "5" },
      { version: 1, minutes: 0 }, { version: 1, minutes: 15 }, { version: -1, minutes: 5 },
      { version: 1, minutes: 5, passcode: "2468" }, { version: 1, minutes: 5, userId: aliceId }
    ]) assertStatus(await extend(f, token, body), 400);
    assertStatus(await f.handlers.inventoryExtend(inventoryRequest(
      "POST", `inventory/extend?ledgerId=${ledgerId}`, { token, body: { version: 1, minutes: 5 } }
    ), f.context), 400);
    assertStatus(await extend(f, token, { version: 0, minutes: 5 }), 409);
    assert.equal((await db.database.query("select extended_at from inventory_privacy_grant")).rows[0].extended_at, null);
  });

  it("keeps initial unlock at five minutes and preserves the old grant's ORIGINAL remaining lifetime", async () => {
    for (const minutes of [5, 10]) {
      await db.reset();
      const f = await inventoryFixture(db);
      const token = await f.unlock();
      const originalTime = f.clock.now;
      const oldExpiry = originalTime + inventoryGrantDurationMs;
      f.clock.now = oldExpiry - 10_000;
      const verifyCalls = f.fast.calls.verify;
      const response = await extend(f, token, { version: 1, minutes });
      assertStatus(response, 200);
      assert.deepEqual(Object.keys(response.jsonBody).sort(), ["grant", "verified", "version"]);
      const renewed = response.jsonBody.grant;
      assert.notEqual(renewed.token, token);
      assert.equal(Date.parse(renewed.expiresAt), f.clock.now + minutes * 60_000);
      const old = (await db.database.query(
        "select created_at, expires_at, extended_at from inventory_privacy_grant where token_hash = $1",
        [inventoryGrantHash(token)]
      )).rows[0];
      assert.equal((old.created_at as Date).getTime(), originalTime);
      assert.equal((old.expires_at as Date).getTime(), oldExpiry);
      assert.equal((old.extended_at as Date).getTime(), f.clock.now);
      assertStatus(await read(f, token), 200);
      assertStatus(await read(f, renewed.token), 200);
      f.clock.now = oldExpiry;
      assertStatus(await read(f, token), 423);
      assertStatus(await read(f, renewed.token), 200);
      assert.equal(f.fast.calls.verify, verifyCalls);
      const rows = (await db.database.query("select * from inventory_privacy_grant")).rows;
      assert.equal(JSON.stringify(rows).includes(renewed.token), false);
      assert.equal(rows.some((row) => row.token_hash === inventoryGrantHash(renewed.token)), true);
    }
  });

  it("consumes renewal rights once, handles concurrent renewals, and permits an explicit renewal of the new token", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const results = await Promise.all([
      extend(f, token, { version: 1, minutes: 5 }),
      extend(f, token, { version: 1, minutes: 10 })
    ]);
    assert.deepEqual(results.map((response) => response.status).sort(), [200, 409]);
    assert.equal(results.find((response) => response.status === 409)!.jsonBody.error, "grant_already_extended");
    assert.equal((await db.database.query("select count(*)::int as count from inventory_privacy_grant")).rows[0].count, 2);
    const next = results.find((response) => response.status === 200)!.jsonBody.grant.token;
    assertStatus(await extend(f, token, { version: 1, minutes: 10 }), 409);
    assertStatus(await read(f, token), 200);
    assertStatus(await extend(f, next, { version: 1, minutes: 10 }), 200);
  });

  it("never renews foreign, expired, revoked, future-issued or changed-policy grants", async () => {
    const changes = [
      "update user_privacy set version = version + 1 where user_id = $1",
      "update user_privacy set require_for_income = false where user_id = $1",
      `update user_privacy set salt = null, passcode_hash = null, iterations = null,
        require_for_income = false, require_on_login = false where user_id = $1`,
      "delete from inventory_privacy_grant where user_id = $1",
      "update inventory_privacy_grant set created_at = created_at + interval '1 hour', expires_at = expires_at + interval '1 hour' where user_id = $1"
    ];
    for (const change of changes) {
      await db.reset();
      const f = await inventoryFixture(db);
      const token = await f.unlock();
      await db.database.query(change, [aliceId]);
      assertStatus(await extend(f, token, { version: 1, minutes: 10 }), 423);
      assert.equal((await db.database.query("select * from inventory_privacy_grant where extended_at is not null")).rows.length, 0);
    }
    await db.reset();
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    assertStatus(await extend(f, token, { version: 1, minutes: 10 }, "bob"), 423);
    f.clock.now += inventoryGrantDurationMs;
    assertStatus(await extend(f, token, { version: 1, minutes: 10 }), 423);
    assert.equal((await db.database.query("select count(*)::int as count from inventory_privacy_grant")).rows[0].count, 1);
  });

  it("rechecks expiry after the renewal row lock and does not reset the shared password throttle", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    await db.database.query("update user_privacy set failed_attempts = 3 where user_id = $1", [aliceId]);
    const privacyBefore = (await db.database.query("select * from user_privacy where user_id = $1", [aliceId])).rows;
    const verifyCalls = f.fast.calls.verify;
    db.afterQuery = (text) => {
      if (text.includes("from inventory_privacy_grant") && text.endsWith("for update")) {
        db.afterQuery = undefined;
        f.clock.now += inventoryGrantDurationMs;
      }
    };
    assertStatus(await extend(f, token, { version: 1, minutes: 10 }), 423);
    assert.equal((await db.database.query("select extended_at from inventory_privacy_grant")).rows[0].extended_at, null);
    assert.deepEqual((await db.database.query("select * from user_privacy where user_id = $1", [aliceId])).rows, privacyBefore);
    assert.equal(f.fast.calls.verify, verifyCalls);
  });

  it("does not verify passcodes or change failed-attempt state on a successful renewal", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    await db.database.query("update user_privacy set failed_attempts = 3 where user_id = $1", [aliceId]);
    const before = (await db.database.query("select * from user_privacy where user_id = $1", [aliceId])).rows;
    const calls = f.fast.calls.verify;
    assertStatus(await extend(f, token, { version: 1, minutes: 10 }), 200);
    assert.deepEqual((await db.database.query("select * from user_privacy where user_id = $1", [aliceId])).rows, before);
    assert.equal(f.fast.calls.verify, calls);
  });

  it("rolls back the consumed marker if issuing the replacement fails, without logging any token", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const original = f.runtime.createToken;
    f.runtime.createToken = () => token;
    assertStatus(await extend(f, token, { version: 1, minutes: 10 }), 500);
    assert.equal((await db.database.query("select extended_at from inventory_privacy_grant")).rows[0].extended_at, null);
    assert.deepEqual(f.logs, [["Inventory request failed"]]);
    assert.equal(JSON.stringify(f.logs).includes(token), false);
    f.runtime.createToken = original;
    assertStatus(await extend(f, token, { version: 1, minutes: 10 }), 200);
  });
});
