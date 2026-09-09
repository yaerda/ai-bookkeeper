import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { createAccountProfileHandlers } from "../src/functions/profile.js";
import { listMembers } from "../src/shared/familyService.js";
import { getAccountProfile } from "../src/shared/profileService.js";
import {
  alice, aliceId, assertStatus, basicDraft, bobId, entryId,
  inventoryFixture, inventoryRequest, InventoryTestDatabase, ledgerId, otherOwnedLedgerId,
  type Account
} from "./inventoryTestSupport.js";

const db = new InventoryTestDatabase();
before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());

async function fixture(privacy = false) {
  const inventory = await inventoryFixture(db, privacy);
  const handlers = createAccountProfileHandlers(inventory.dependencies);
  return {
    ...inventory,
    profileHandlers: handlers,
    get: (account: Account = "alice") => handlers.accountProfile(inventoryRequest("GET", "profile", { account }), inventory.context),
    patch: (body: unknown, account: Account = "alice") => handlers.accountProfile(
      inventoryRequest("PATCH", "profile", { body, account }), inventory.context
    ),
    migrate: (displayName: string, account: Account = "alice") => handlers.accountProfileMigrate(
      inventoryRequest("POST", "profile/migrate", { body: { displayName }, account }), inventory.context
    )
  };
}

async function unrelatedState() {
  const result: Record<string, unknown> = {};
  for (const table of [
    "app_user", "auth_principal", "ledger_member", "ledger_invitation", "ledger_transaction", "ledger_category", "user_privacy"
  ]) result[table] = (await db.database.query(`select to_jsonb(t)::text as value from ${table} t order by to_jsonb(t)::text`)).rows;
  return result;
}

describe("authenticated account profile endpoints", () => {
  it("authenticates before malformed requests, does not require passcodes/grants, and returns uncached defaults", async () => {
    const f = await fixture();
    for (const [handler, method] of [
      [f.profileHandlers.accountProfile, "GET"],
      [f.profileHandlers.accountProfile, "PATCH"],
      [f.profileHandlers.accountProfileMigrate, "POST"]
    ] as const) {
      assertStatus(await handler(inventoryRequest(method, "profile?userId=foreign", {
        account: "unauthenticated", rawBody: method === "GET" ? undefined : "{"
      }), f.context), 401);
    }
    assert.equal(db.calls.length, 0);
    const response = await f.get();
    assertStatus(response, 200);
    assert.deepEqual(response.jsonBody, { initialized: false, displayName: null, version: 0 });
    assert.equal((await db.database.query("select * from account_profile")).rows.length, 0);
    assert.equal((await db.database.query("select * from user_privacy")).rows.length, 0);
    assert.equal(db.calls.some((call) => /user_privacy|inventory_privacy_grant/.test(call.text)), false);
    assert.equal(JSON.stringify(f.logs).includes("private authentication failure"), false);
  });

  it("rejects missing versions, malformed JSON and actor/account injection without writes or private logs", async () => {
    const f = await fixture();
    const responses = [
      await f.patch({ displayName: "Name" }),
      await f.patch({ displayName: "Name", version: 0, userId: bobId }),
      await f.patch({ displayName: "Name", version: 0, accountId: bobId }),
      await f.patch({ displayName: "Name", version: 0, email: "not-a-rename@example.test" }),
      await f.patch({ displayName: "Name", version: 0, ledgerId }),
      await f.profileHandlers.accountProfile(inventoryRequest("GET", `profile?userId=${bobId}`), f.context),
      await f.profileHandlers.accountProfile(inventoryRequest("GET", `profile?ledgerId=${ledgerId}`), f.context),
      await f.profileHandlers.accountProfile(inventoryRequest("PATCH", "profile", { rawBody: '{"displayName":"private-name",' }), f.context),
      await f.profileHandlers.accountProfileMigrate(inventoryRequest("POST", "profile/migrate", {
        body: { displayName: "Legacy", version: 0 }
      }), f.context),
      await f.profileHandlers.accountProfileMigrate(inventoryRequest("POST", "profile/migrate", {
        body: { displayName: null }
      }), f.context)
    ];
    for (const response of responses) {
      assertStatus(response, 400);
      assert.equal(JSON.stringify(response.jsonBody).includes("private-name"), false);
    }
    assert.equal(db.calls.length, 0);
    assert.deepEqual(f.logs, []);
  });

  it("persists the canonical name with safe versions and retains explicit clear without touching identity or finance", async () => {
    const f = await fixture();
    const baseline = await unrelatedState();
    const created = await f.patch({ displayName: "  Ａlice\t 李  ", version: 0 });
    assertStatus(created, 200);
    assert.deepEqual(created.jsonBody, { initialized: true, displayName: "Ａlice 李", version: 1 });
    const fetched = await f.get();
    assertStatus(fetched, 200);
    assert.deepEqual(fetched.jsonBody, created.jsonBody);
    const maximumName = "😀".repeat(25);
    const updated = await f.patch({ displayName: maximumName, version: 1 });
    assertStatus(updated, 200);
    assert.deepEqual(updated.jsonBody, { initialized: true, displayName: maximumName, version: 2 });
    const cleared = await f.patch({ displayName: null, version: 2 });
    assertStatus(cleared, 200);
    assert.deepEqual(cleared.jsonBody, { initialized: true, displayName: null, version: 3 });
    assert.deepEqual((await f.get()).jsonBody, cleared.jsonBody);
    assert.equal((await db.database.query("select * from account_profile where user_id = $1", [aliceId])).rows.length, 1);
    assert.deepEqual(await unrelatedState(), baseline);
    assert.deepEqual(f.logs, []);
  });

  it("isolates immutable principals with identical emails and follows an account across email/browser changes", async () => {
    const f = await fixture();
    assertStatus(await f.patch({ displayName: "Alice Cloud", version: 0 }), 200);
    assert.deepEqual((await f.get("bob")).jsonBody, { initialized: false, displayName: null, version: 0 });
    assertStatus(await f.patch({ displayName: "Bob Cloud", version: 0 }, "bob"), 200);
    assert.equal((await f.get()).jsonBody.displayName, "Alice Cloud");
    assert.equal((await f.get("bob")).jsonBody.displayName, "Bob Cloud");
    const samePrincipal = await db.transaction((client) =>
      getAccountProfile(client, { ...alice, email: "new-login-email@example.test" })
    );
    assert.equal(samePrincipal.displayName, "Alice Cloud");
    assert.equal((await db.database.query("select count(*)::integer as count from app_user")).rows[0].count, 4);
    assertStatus(await f.patch({ displayName: "Viewer's own profile", version: 0 }, "viewer"), 200);
  });

  it("rejects stale/absent state conflicts and version overflow rather than losing writes", async () => {
    const f = await fixture();
    assertStatus(await f.patch({ displayName: "Wrong expected version", version: 1 }), 409);
    assertStatus(await f.patch({ displayName: "First", version: 0 }), 200);
    assertStatus(await f.patch({ displayName: "Stale", version: 0 }), 409);
    assert.equal((await f.get()).jsonBody.displayName, "First");
    await db.database.query("update account_profile set version = $2::bigint where user_id = $1", [aliceId, String(Number.MAX_SAFE_INTEGER)]);
    const max = await f.get();
    assertStatus(max, 200);
    assert.equal(max.jsonBody.version, Number.MAX_SAFE_INTEGER);
    assertStatus(await f.patch({ displayName: null, version: Number.MAX_SAFE_INTEGER }), 409);
    assert.equal((await f.get()).jsonBody.displayName, "First");
  });

  it("sanitizes unexpected database failures without logging or echoing display names", async () => {
    const f = await fixture();
    const failed = createAccountProfileHandlers({
      ...f.dependencies,
      transaction: async () => { throw new Error("private-profile-name SQL credential"); }
    });
    const response = await failed.accountProfile(inventoryRequest("PATCH", "profile", {
      body: { displayName: "private-profile-name", version: 0 }
    }), f.context);
    assertStatus(response, 500);
    assert.deepEqual(f.logs, [["Account profile request failed"]]);
    assert.equal(JSON.stringify(response.jsonBody).includes("private-profile-name"), false);
  });
});

describe("atomic one-time cloud name migration and concurrent edits", () => {
  it("migrates only when absent and returns existing named or explicitly cleared state unchanged", async () => {
    const f = await fixture();
    const first = await f.migrate(" Legacy  Name ");
    assertStatus(first, 200);
    assert.deepEqual(first.jsonBody, { initialized: true, displayName: "Legacy Name", version: 1 });
    const before = (await db.database.query("select * from account_profile")).rows;
    assert.deepEqual((await f.migrate("Stale browser")).jsonBody, first.jsonBody);
    assert.deepEqual((await db.database.query("select * from account_profile")).rows, before);
    const cleared = await f.patch({ displayName: null, version: 1 });
    assertStatus(cleared, 200);
    const afterClear = (await db.database.query("select * from account_profile")).rows;
    assert.deepEqual((await f.migrate("Do not resurrect")).jsonBody, cleared.jsonBody);
    assert.deepEqual((await db.database.query("select * from account_profile")).rows, afterClear);
  });

  it("retains a versioned null row even when the very first action is clearing", async () => {
    const f = await fixture();
    const cleared = await f.patch({ displayName: null, version: 0 });
    assertStatus(cleared, 200);
    assert.deepEqual(cleared.jsonBody, { initialized: true, displayName: null, version: 1 });
    const migration = await f.migrate("Old local name");
    assertStatus(migration, 200);
    assert.deepEqual(migration.jsonBody, cleared.jsonBody);
  });

  it("permits only one competing initial creation and one edit for the same expected version", async () => {
    const f = await fixture();
    const created = await Promise.all([
      f.patch({ displayName: "Device A", version: 0 }),
      f.patch({ displayName: "Device B", version: 0 })
    ]);
    assert.deepEqual(created.map((result) => result.status).sort(), [200, 409]);
    const winner = created.find((result) => result.status === 200)!.jsonBody;
    const edits = await Promise.all([
      f.patch({ displayName: "Updated A", version: winner.version }),
      f.patch({ displayName: "Updated B", version: winner.version })
    ]);
    assert.deepEqual(edits.map((result) => result.status).sort(), [200, 409]);
    assert.equal((await f.get()).jsonBody.version, 2);
    assert.ok(db.calls.some((call) => call.text.includes("'account_profile'") && call.text.includes("pg_advisory_xact_lock")));
    assert.ok(db.calls.some((call) => call.text.includes("from account_profile") && call.text.endsWith("for update")));
  });

  it("serializes competing migrations and never lets a late migration overwrite a clear", async () => {
    const f = await fixture();
    const migrations = await Promise.all([f.migrate("Browser A"), f.migrate("Browser B")]);
    for (const response of migrations) assertStatus(response, 200);
    assert.deepEqual(migrations[0].jsonBody, migrations[1].jsonBody);
    const [clear, legacy] = await Promise.all([
      f.patch({ displayName: null, version: 1 }), f.migrate("Outdated browser")
    ]);
    assertStatus(clear, 200);
    assertStatus(legacy, 200);
    assert.deepEqual(legacy.jsonBody, clear.jsonBody);
    assert.deepEqual((await f.get()).jsonBody, { initialized: true, displayName: null, version: 2 });
  });

  it("does not overwrite first-time clearing or an existing remote name in concurrent migration races", async () => {
    const f = await fixture();
    const [clear, legacy] = await Promise.all([
      f.patch({ displayName: null, version: 0 }), f.migrate("Old browser")
    ]);
    assertStatus(clear, 200);
    assertStatus(legacy, 200);
    assert.deepEqual(legacy.jsonBody, { initialized: true, displayName: null, version: 1 });
    const [name, migrate] = await Promise.all([
      f.patch({ displayName: "Cloud choice", version: 1 }), f.migrate("Old browser again")
    ]);
    assertStatus(name, 200);
    assertStatus(migrate, 200);
    assert.deepEqual(migrate.jsonBody, name.jsonBody);
  });
});

describe("family and inventory cloud display-name propagation", () => {
  it("overrides only member displayName and inventory USER names while preserving ids, email, roles and scopes", async () => {
    const f = await fixture(true);
    const before = await db.transaction((client) => listMembers(client, alice, ledgerId));
    const token = await f.unlock();
    assertStatus(await f.patch({ displayName: "Alice Cloud", version: 0 }), 200);
    assertStatus(await f.patch({ displayName: "Bob Cloud", version: 0 }, "bob"), 200);
    assertStatus(await f.patch({ displayName: "Unrelated private name", version: 0 }, "outsider"), 200);
    const family = await db.transaction((client) => listMembers(client, alice, ledgerId));
    const beforeBob = before.members.find((member) => member.userId === bobId)!;
    const namedBob = family.members.find((member) => member.userId === bobId)!;
    assert.deepEqual(namedBob, { ...beforeBob, displayName: "Bob Cloud" });
    assert.deepEqual(family.ledger, before.ledger);
    assert.deepEqual(family.invitations, before.invitations);
    const snapshot = await f.handlers.inventoryGet(inventoryRequest(
      "GET", `inventory?ledgerId=${ledgerId}&month=2026-09`, { token }
    ), f.context);
    assertStatus(snapshot, 200);
    const people = snapshot.jsonBody.people as Array<{ id: string; name: string; version: number | null }>;
    assert.equal(people.find((person) => person.id === `user:${aliceId}`)?.name, "Alice Cloud");
    assert.equal(people.find((person) => person.id === `user:${bobId}`)?.name, "Bob Cloud");
    assert.equal(people.find((person) => person.id === `user:${bobId}`)?.version, null);
    assert.equal(JSON.stringify(snapshot.jsonBody).includes("Unrelated private name"), false);
    const secondLedger = await f.handlers.inventoryGet(inventoryRequest(
      "GET", `inventory?ledgerId=${otherOwnedLedgerId}&month=2026-09`, { token }
    ), f.context);
    assertStatus(secondLedger, 200);
    assert.equal(secondLedger.jsonBody.people.find((person: { id: string }) => person.id === `user:${aliceId}`).name, "Alice Cloud");
    assert.equal(secondLedger.jsonBody.people.some((person: { id: string }) => person.id === `user:${bobId}`), false);
    assertStatus(await f.patch({ displayName: null, version: 1 }, "bob"), 200);
    const clearedFamily = await db.transaction((client) => listMembers(client, alice, ledgerId));
    assert.deepEqual(clearedFamily.members.find((member) => member.userId === bobId), beforeBob);
    const clearedSnapshot = await f.handlers.inventoryGet(inventoryRequest(
      "GET", `inventory?ledgerId=${ledgerId}&month=2026-09`, { token }
    ), f.context);
    assertStatus(clearedSnapshot, 200);
    assert.equal(clearedSnapshot.jsonBody.people.find((person: { id: string }) => person.id === `user:${bobId}`).name, beforeBob.email);
  });

  it("keeps historical member overrides and inventory-only profiles separate from account identities", async () => {
    const f = await fixture(true);
    const token = await f.unlock();
    const unchanged = await unrelatedState();
    const person = await f.handlers.inventoryPeopleCreate(inventoryRequest(
      "POST", `inventory/people?ledgerId=${ledgerId}`, { token, body: { name: "Inventory-only relative" } }
    ), f.context);
    assertStatus(person, 200);
    assert.deepEqual(await unrelatedState(), unchanged);
    assert.equal((await db.database.query("select * from account_profile")).rows.length, 0);
    assertStatus(await f.patch({ displayName: "Former member name", version: 0 }, "bob"), 200);
    const saved = await f.handlers.inventoryEntryWrite(inventoryRequest(
      "PUT", `inventory/entries/${entryId}?ledgerId=${ledgerId}`,
      { token, id: entryId, body: { ...basicDraft, personId: `user:${bobId}`, month: "2026-09", expectedRevision: 0 } }
    ), f.context);
    assertStatus(saved, 200);
    await db.database.query("delete from ledger_member where ledger_id = $1 and member_id = $2", [ledgerId, bobId]);
    const response = await f.handlers.inventoryGet(inventoryRequest(
      "GET", `inventory?ledgerId=${ledgerId}&month=2026-10`, { token }
    ), f.context);
    assertStatus(response, 200);
    const former = response.jsonBody.people.find((item: { id: string }) => item.id === `user:${bobId}`);
    assert.equal(former.name, "Former member name");
    assert.equal(former.active, false);
    const relative = response.jsonBody.people.find((item: { id: string }) => item.id === person.jsonBody.person.id);
    assert.equal(relative.name, "Inventory-only relative");
    assert.equal(relative.kind, "PROFILE");
    assert.equal((await db.database.query("select count(*)::integer as count from app_user")).rows[0].count, 4);
  });
});
