import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { createInventoryHandlers } from "../src/functions/inventory.js";
import { privacyVerify } from "../src/functions/privacy.js";
import { InventoryError } from "../src/shared/inventoryErrors.js";
import {
  inventoryGrantDurationMs,
  inventoryGrantHash,
  inventoryPrivacyDefaults
} from "../src/shared/inventoryPrivacy.js";
import { migratePrivacy, updatePrivacySettings } from "../src/shared/privacyService.js";
import { browserCredential } from "./privacyTestSupport.js";
import {
  alice, aliceId, assertStatus, basicDraft, bobId, entryId, foreignLedgerId,
  inventoryFixture, inventoryRequest, InventoryTestDatabase, ledgerId,
  otherOwnedLedgerId, outsiderId, secondEntryId, viewerId,
  type Account
} from "./inventoryTestSupport.js";
import type { InventoryEntryDraft } from "../src/shared/inventoryModels.js";

type Fixture = Awaited<ReturnType<typeof inventoryFixture>>;
interface ScopeOptions { account?: Account; ledger?: string }
interface SaveOptions extends ScopeOptions {
  id?: string;
  month?: string;
  revision?: number;
  draft?: Partial<InventoryEntryDraft>;
}
const db = new InventoryTestDatabase();
before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());

function get(f: Fixture, token: string, month = "2026-09", options: ScopeOptions = {}) {
  return f.handlers.inventoryGet(inventoryRequest(
    "GET", `inventory?ledgerId=${options.ledger ?? ledgerId}&month=${month}`,
    { token, account: options.account }
  ), f.context);
}

function save(f: Fixture, token: string, options: SaveOptions = {}) {
  return f.handlers.inventoryEntryWrite(inventoryRequest(
    "PUT", `inventory/entries/${options.id ?? entryId}?ledgerId=${options.ledger ?? ledgerId}`,
    {
      token, account: options.account, id: options.id ?? entryId,
      body: { ...basicDraft, ...options.draft, month: options.month ?? "2026-09", expectedRevision: options.revision ?? 0 }
    }
  ), f.context);
}

function remove(f: Fixture, token: string, revision: number, month = "2026-09", options: ScopeOptions = {}) {
  return f.handlers.inventoryEntryWrite(inventoryRequest(
    "DELETE", `inventory/entries/${entryId}?ledgerId=${options.ledger ?? ledgerId}`,
    { token, account: options.account, id: entryId, body: { month, expectedRevision: revision } }
  ), f.context);
}

function createPerson(f: Fixture, token: string, name: string, options: ScopeOptions = {}) {
  return f.handlers.inventoryPeopleCreate(inventoryRequest(
    "POST", `inventory/people?ledgerId=${options.ledger ?? ledgerId}`,
    { token, account: options.account, body: { name } }
  ), f.context);
}

function patchPerson(f: Fixture, token: string, id: string, body: unknown, ledger = ledgerId) {
  return f.handlers.inventoryPeoplePatch(inventoryRequest(
    "PATCH", `inventory/people/${id}?ledgerId=${ledger}`, { token, id, body }
  ), f.context);
}

async function counts() {
  return (await db.database.query(
    `select (select count(*) from app_user)::integer as users,
            (select count(*) from auth_principal)::integer as principals,
            (select count(*) from ledger_member)::integer as members,
            (select count(*) from ledger_invitation)::integer as invitations,
            (select count(*) from ledger_transaction)::integer as transactions`
  )).rows[0];
}

describe("authenticated, uncached inventory HTTP boundaries", () => {
  it("authenticates every operation before input parsing or database access", async () => {
    const f = await inventoryFixture(db, false);
    for (const [handler, method] of [
      [f.handlers.inventoryUnlock, "POST"], [f.handlers.inventoryGet, "GET"],
      [f.handlers.inventoryPeopleCreate, "POST"], [f.handlers.inventoryPeoplePatch, "PATCH"],
      [f.handlers.inventoryEntryWrite, "PUT"], [f.handlers.inventoryEntryWrite, "DELETE"],
      [f.handlers.inventoryFx, "GET"]
    ] as const) {
      const response = await handler(inventoryRequest(method, "inventory?ledgerId=invalid", {
        account: "unauthenticated", rawBody: method === "GET" ? undefined : "{"
      }), f.context);
      assertStatus(response, 401);
    }
    assert.equal(db.calls.length, 0);
    assert.equal(f.fxCalls.length, 0);
    assert.equal(JSON.stringify(f.logs).includes("private authentication failure"), false);
  });

  it("requires the grant on every protected method and never reads inventory before validating it", async () => {
    const f = await inventoryFixture(db);
    db.calls.length = 0;
    for (const [handler, method] of [
      [f.handlers.inventoryGet, "GET"], [f.handlers.inventoryPeopleCreate, "POST"],
      [f.handlers.inventoryPeoplePatch, "PATCH"], [f.handlers.inventoryEntryWrite, "PUT"],
      [f.handlers.inventoryEntryWrite, "DELETE"], [f.handlers.inventoryFx, "GET"]
    ] as const) {
      assertStatus(await handler(inventoryRequest(method, "inventory?ledgerId=invalid", {
        rawBody: method === "GET" ? undefined : "{"
      }), f.context), 423);
    }
    assert.equal(db.calls.length, 0);
    assert.equal(f.fxCalls.length, 0);
    assertStatus(await get(f, "z".repeat(43)), 423);
    assert.equal(db.calls.some((call) => /from (inventory_entry|inventory_person|family_ledger)/.test(call.text)), false);
  });

  it("strictly requires explicit scope, UUIDs, month, decimal strings, and no actor injection", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const before = db.calls.length;
    const malformed = [
      f.handlers.inventoryGet(inventoryRequest("GET", "inventory?month=2026-09", { token }), f.context),
      f.handlers.inventoryGet(inventoryRequest("GET", `inventory?ledgerId=${ledgerId}`, { token }), f.context),
      f.handlers.inventoryGet(inventoryRequest("GET", `inventory?ledgerId=${ledgerId}&month=2026-09&month=2026-10`, { token }), f.context),
      f.handlers.inventoryGet(inventoryRequest("GET", `inventory?ledgerId=${ledgerId}&month=2026-09&userId=${bobId}`, { token }), f.context),
      f.handlers.inventoryPeopleCreate(inventoryRequest("POST", `inventory/people?ledgerId=${ledgerId}`, {
        token, body: { name: "Person", email: "not-an-invitation@example.test" }
      }), f.context),
      f.handlers.inventoryPeoplePatch(inventoryRequest("PATCH", `inventory/people/${entryId}?ledgerId=${ledgerId}`, {
        token, id: `profile:${entryId}`, body: { name: "Person", active: true, version: 1 }
      }), f.context),
      f.handlers.inventoryEntryWrite(inventoryRequest("PUT", `inventory/entries/${entryId}?ledgerId=${ledgerId}`, {
        token, id: entryId, body: { ...basicDraft, balance: 123.4, month: "2026-09", expectedRevision: 0 }
      }), f.context),
      f.handlers.inventoryEntryWrite(inventoryRequest("PUT", `inventory/entries/${entryId}?ledgerId=${ledgerId}`, {
        token, id: entryId, rawBody: '{"private-value":'
      }), f.context)
    ];
    for (const response of await Promise.all(malformed)) assertStatus(response, 400);
    assert.equal(db.calls.length, before);
    assert.deepEqual(f.logs, []);
  });

  it("sanitizes unexpected failures and protects FX even though its internal data is public", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const fail = createInventoryHandlers({
      ...f.dependencies,
      transaction: async () => { throw new Error("private token, passcode, amount and SQL values"); }
    });
    const response = await fail.inventoryGet(inventoryRequest(
      "GET", `inventory?ledgerId=${ledgerId}&month=2026-09`, { token }
    ), f.context);
    assertStatus(response, 500);
    assert.deepEqual(f.logs, [["Inventory request failed"]]);
    assert.equal(JSON.stringify(response.jsonBody).includes("private token"), false);
    const fx = (grant: string, ledger = ledgerId) => f.handlers.inventoryFx(inventoryRequest(
      "GET", `inventory/fx?ledgerId=${ledger}&month=2026-09`, { token: grant }
    ), f.context);
    assertStatus(await fx("z".repeat(43)), 423);
    assertStatus(await fx(token, foreignLedgerId), 403);
    assert.deepEqual(f.fxCalls, []);
    assertStatus(await fx(token), 200);
    assert.deepEqual(f.fxCalls, ["2026-09"]);
    const unavailable = createInventoryHandlers({
      ...f.dependencies,
      getFxRates: async () => { throw new InventoryError(503, "fx_unavailable", "Use original currencies."); }
    });
    assertStatus(await unavailable.inventoryFx(inventoryRequest(
      "GET", `inventory/fx?ledgerId=${ledgerId}&month=2026-09`, { token }
    ), f.context), 503);
  });

  it("rechecks grants after ledger-lock waits before returning or changing private rows", async () => {
    for (const operation of ["get", "put", "delete", "create-person", "patch-person"]) {
      await db.reset();
      const f = await inventoryFixture(db);
      const token = await f.unlock();
      const saved = await save(f, token);
      assertStatus(saved, 200);
      const person = await createPerson(f, token, "Existing person");
      assertStatus(person, 200);
      const revision = saved.jsonBody.entry.revision;
      const profileId = person.jsonBody.person.id.slice(8);
      const before = db.calls.length;
      db.afterQuery = (text) => {
        if (text.includes("'monthly_inventory'")) {
          db.afterQuery = undefined;
          f.clock.now += inventoryGrantDurationMs;
        }
      };
      const response = operation === "get" ? await get(f, token)
        : operation === "put" ? await save(f, token, { revision, draft: { balance: "999.00" } })
        : operation === "delete" ? await remove(f, token, revision)
        : operation === "create-person" ? await createPerson(f, token, "New person")
        : await patchPerson(f, token, profileId, { name: "Changed", active: false, version: 1 });
      assertStatus(response, 423);
      assert.equal(db.calls.slice(before).some((call) =>
        /\b(from|into|update) inventory_(entry|person)\b/.test(call.text)
      ), false);
      assert.deepEqual((await db.database.query("select balance::text, removed from inventory_entry")).rows, [
        { balance: "100.00", removed: false }
      ]);
      assert.deepEqual((await db.database.query("select name, active, version from inventory_person")).rows, [
        { name: "Existing person", active: true, version: 1 }
      ]);
    }
  });

  it("rechecks roles after ledger-lock waits rather than writing under an earlier EDITOR role", async () => {
    const f = await inventoryFixture(db);
    const owner = await f.unlock();
    const editor = await f.unlock("bob");
    const saved = await save(f, owner);
    assertStatus(saved, 200);
    db.afterQuery = async (text, client) => {
      if (text.includes("'monthly_inventory'")) {
        db.afterQuery = undefined;
        await client.query("update ledger_member set role = 'VIEWER' where ledger_id = $1 and member_id = $2", [ledgerId, bobId]);
      }
    };
    assertStatus(await save(f, editor, {
      account: "bob", revision: saved.jsonBody.entry.revision, draft: { balance: "999.00" }
    }), 403);
    assert.equal((await db.database.query("select balance::text from inventory_entry")).rows[0].balance, "100.00");
  });

  it("rechecks the grant after an FX response, including expiry or settings changes while the provider runs", async () => {
    for (const reason of ["expired", "settings-changed"]) {
      await db.reset();
      const f = await inventoryFixture(db);
      const token = await f.unlock();
      const original = f.dependencies.getFxRates;
      f.dependencies.getFxRates = async (month) => {
        const result = await original(month);
        if (reason === "expired") f.clock.now += inventoryGrantDurationMs;
        else await db.database.query("update user_privacy set version = version + 1 where user_id = $1", [aliceId]);
        return result;
      };
      const response = await f.handlers.inventoryFx(inventoryRequest(
        "GET", `inventory/fx?ledgerId=${ledgerId}&month=2026-09`, { token }
      ), f.context);
      assertStatus(response, 423);
      assert.equal(response.jsonBody.error, "privacy_locked");
      assert.equal(Object.hasOwn(response.jsonBody, "rates"), false);
      assert.deepEqual(f.fxCalls, ["2026-09"]);
    }
  });
});

describe("account-scoped inventory grants and committed shared privacy throttling", () => {
  it("requires both an existing passcode and the income flag without silently configuring privacy", async () => {
    const f = await inventoryFixture(db, false);
    const unlock = () => f.handlers.inventoryUnlock(inventoryRequest("POST", "inventory/unlock", {
      body: { version: 0, passcode: "2468" }
    }), f.context);
    const missing = await unlock();
    assertStatus(missing, 412);
    assert.equal(missing.jsonBody.error, "privacy_setup_required");
    assert.equal((await db.database.query("select * from user_privacy")).rows.length, 0);
    await db.transaction((client) => updatePrivacySettings(client, alice, {
      version: 0, newPasscode: "2468", requireOnLogin: true, requireForIncome: false
    }, f.fast.runtime));
    assertStatus(await unlock(), 412);
    assert.equal((await db.database.query("select * from inventory_privacy_grant")).rows.length, 0);
  });

  it("returns only a random 32-byte token and five-minute expiry while persisting only its hash", async () => {
    const f = await inventoryFixture(db);
    f.runtime.createToken = inventoryPrivacyDefaults.createToken;
    const response = await f.handlers.inventoryUnlock(inventoryRequest("POST", "inventory/unlock", {
      body: { version: 1, passcode: "2468" }
    }), f.context);
    assertStatus(response, 200);
    assert.deepEqual(Object.keys(response.jsonBody).sort(), ["grant", "verified", "version"]);
    assert.deepEqual(Object.keys(response.jsonBody.grant).sort(), ["expiresAt", "token"]);
    const { token, expiresAt } = response.jsonBody.grant;
    assert.match(token, /^[A-Za-z0-9_-]{43}$/);
    assert.equal(Buffer.from(token, "base64url").byteLength, 32);
    assert.equal(Date.parse(expiresAt), f.clock.now + inventoryGrantDurationMs);
    const rows = (await db.database.query("select * from inventory_privacy_grant")).rows;
    assert.equal(rows.length, 1);
    assert.deepEqual(Object.keys(rows[0]).sort(), ["created_at", "expires_at", "extended_at", "settings_version", "token_hash", "user_id"]);
    assert.equal(rows[0].token_hash, inventoryGrantHash(token));
    assert.equal(rows[0].user_id, aliceId);
    assert.equal(rows[0].settings_version, 1);
    assert.equal(JSON.stringify(rows).includes(token), false);
    assert.equal(db.calls.some((call) => call.values.includes(token)), false);
    assert.deepEqual(f.logs, []);
  });

  it("uses exact account/version checks and leaves the old verification response unchanged", async () => {
    const f = await inventoryFixture(db, false);
    const legacy = await browserCredential("2468");
    await db.transaction((client) => migratePrivacy(client, alice, {
      salt: legacy.salt, passcodeHash: legacy.passcodeHash,
      requireOnLogin: true, requireForIncome: true
    }));
    f.runtime.privacy = undefined;
    f.clock.now = Date.now();
    const stale = await f.handlers.inventoryUnlock(inventoryRequest("POST", "inventory/unlock", {
      body: { version: 0, passcode: "wrong" }
    }), f.context);
    assertStatus(stale, 409);
    assert.equal(stale.jsonBody.error, "settings_changed");
    const token = await f.unlock();
    const stored = (await db.database.query("select iterations, version, failed_attempts from user_privacy where user_id = $1", [aliceId])).rows[0];
    assert.deepEqual(stored, { iterations: 600000, version: 1, failed_attempts: 0 });
    assertStatus(await get(f, token), 200);
    const oldResponse = await privacyVerify(inventoryRequest("POST", "privacy/verify", {
      body: { version: 1, passcode: "2468" }
    }), f.context, f.dependencies);
    assertStatus(oldResponse, 200);
    assert.deepEqual(oldResponse.jsonBody, { verified: true, version: 1 });
    assert.equal((await db.database.query("select count(*)::integer as count from inventory_privacy_grant")).rows[0].count, 1);
  });

  it("commits failed attempts across old/new verification, shares lockout, and isolates family passcodes", async () => {
    const f = await inventoryFixture(db);
    f.clock.now = Date.now();
    const attempt = () => f.handlers.inventoryUnlock(inventoryRequest("POST", "inventory/unlock", {
      body: { version: 1, passcode: "wrong" }
    }), f.context);
    const oldAttempt = () => privacyVerify(inventoryRequest("POST", "privacy/verify", {
      body: { version: 1, passcode: "wrong" }
    }), f.context, f.dependencies);
    for (let index = 0; index < 4; index++) {
      assertStatus(await (index % 2 ? oldAttempt() : attempt()), 403);
      assert.equal(db.outcomes.at(-1), "commit");
      const stored = (await db.database.query("select failed_attempts from user_privacy where user_id = $1", [aliceId])).rows[0];
      assert.equal(stored.failed_attempts, index + 1);
    }
    const locked = await attempt();
    assertStatus(locked, 429);
    assert.equal(locked.jsonBody.error, "locked");
    assert.equal(new Headers(locked.headers).get("retry-after"), "300");
    assert.equal(db.outcomes.at(-1), "commit");
    assertStatus(await oldAttempt(), 429);
    assert.equal(db.outcomes.at(-1), "commit");
    assert.equal((await db.database.query("select * from inventory_privacy_grant")).rows.length, 0);
    const wrongFamilyPasscode = await f.handlers.inventoryUnlock(inventoryRequest("POST", "inventory/unlock", {
      account: "bob", body: { version: 1, passcode: "2468" }
    }), f.context);
    assertStatus(wrongFamilyPasscode, 403);
    const bobToken = await f.unlock("bob");
    assertStatus(await get(f, bobToken, "2026-09", { account: "bob" }), 200);
    f.clock.now += inventoryGrantDurationMs + 1;
    await f.unlock();
    const stored = (await db.database.query("select failed_attempts, locked_until from user_privacy where user_id = $1", [aliceId])).rows[0];
    assert.deepEqual(stored, { failed_attempts: 0, locked_until: null });
  });

  it("scopes grants to immutable accounts, not email or ledger, while still enforcing membership", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    assertStatus(await save(f, token), 200);
    const before = db.calls.length;
    assertStatus(await get(f, token, "2026-09", { account: "bob" }), 423);
    assert.equal(db.calls.slice(before).some((call) => call.text.includes("from inventory_entry")), false);
    assertStatus(await get(f, token, "2026-09", { ledger: foreignLedgerId }), 403);
    const secondOwned = await get(f, token, "2026-09", { ledger: otherOwnedLedgerId });
    assertStatus(secondOwned, 200);
    assert.deepEqual(secondOwned.jsonBody.entries, []);
    const bobToken = await f.unlock("bob");
    const shared = await get(f, bobToken, "2026-09", { account: "bob" });
    assertStatus(shared, 200);
    assert.equal(shared.jsonBody.currentPersonId, `user:${bobId}`);
    assert.equal(shared.jsonBody.role, "EDITOR");
    assert.equal(shared.jsonBody.entries.length, 1);
    const outsiderToken = await f.unlock("outsider");
    assertStatus(await get(f, outsiderToken, "2026-09", { account: "outsider" }), 403);
    f.clock.now += inventoryGrantDurationMs;
    assertStatus(await get(f, token), 423);
  });

  it("checks CURRENT version, credential presence, income flag, and grant revocation on every read", async () => {
    const mutations = [
      "update user_privacy set version = version + 1 where user_id = $1",
      "update user_privacy set require_for_income = false where user_id = $1",
      `update user_privacy set salt = null, passcode_hash = null, iterations = null,
         require_for_income = false, require_on_login = false where user_id = $1`,
      "update inventory_privacy_grant set settings_version = settings_version + 1 where user_id = $1",
      "delete from inventory_privacy_grant where user_id = $1"
    ];
    for (const mutation of mutations) {
      await db.reset();
      const f = await inventoryFixture(db);
      const token = await f.unlock();
      assertStatus(await get(f, token), 200);
      await db.database.query(mutation, [aliceId]);
      const before = db.calls.length;
      const response = await get(f, token);
      assertStatus(response, 423);
      assert.equal(response.jsonBody.error, "privacy_locked");
      assert.equal(db.calls.slice(before).some((call) => call.text.includes("from inventory_entry")), false);
    }
  });

  it("bounds expired grant cleanup to 100 rows for only the issuing account", async () => {
    const f = await inventoryFixture(db);
    const activeToken = await f.unlock();
    await db.database.query(
      `insert into inventory_privacy_grant
       (token_hash, user_id, settings_version, created_at, expires_at)
       select lpad(to_hex(i), 64, '0'), case when i <= 125 then $1::uuid else $2::uuid end,
              1, $3::timestamptz, $4::timestamptz from generate_series(1, 250) i`,
      [aliceId, bobId, new Date(f.clock.now - 3_600_000), new Date(f.clock.now - 3_300_000)]
    );
    await f.unlock();
    const remaining = (await db.database.query(
      `select user_id, count(*)::integer as count from inventory_privacy_grant
        where expires_at <= $1 group by user_id order by user_id`,
      [new Date(f.clock.now)]
    )).rows;
    assert.deepEqual(remaining, [{ user_id: aliceId, count: 25 }, { user_id: bobId, count: 125 }]);
    assertStatus(await get(f, activeToken), 200);
  });
});

describe("ledger-only inventory people and permissions", () => {
  it("lets only the OWNER create name-only profiles without users, principals, membership or invitations", async () => {
    const f = await inventoryFixture(db);
    const baseline = await counts();
    const ownerToken = await f.unlock();
    const editorToken = await f.unlock("bob");
    const viewerToken = await f.unlock("viewer");
    assertStatus(await createPerson(f, editorToken, "Parent", { account: "bob" }), 403);
    assertStatus(await createPerson(f, viewerToken, "Parent", { account: "viewer" }), 403);
    assertStatus(await createPerson(f, ownerToken, "Parent", { ledger: foreignLedgerId }), 403);
    const response = await createPerson(f, ownerToken, "  Ｍum　 李  ");
    assertStatus(response, 200);
    const person = response.jsonBody.person;
    assert.match(person.id, /^profile:[0-9a-f-]{36}$/);
    assert.deepEqual(person, { id: person.id, name: "Mum 李", kind: "PROFILE", active: true, version: 1 });
    assert.deepEqual(await counts(), baseline);
    const snapshot = await get(f, ownerToken);
    assertStatus(snapshot, 200);
    assert.equal(snapshot.jsonBody.currentPersonId, `user:${aliceId}`);
    const people = snapshot.jsonBody.people;
    assert.deepEqual(people.filter((item: { kind: string }) => item.kind === "USER").map((item: { id: string }) => item.id).sort(), [
      `user:${aliceId}`, `user:${bobId}`, `user:${viewerId}`
    ]);
    assert.equal(people.some((item: { id: string }) => item.id === `user:${outsiderId}`), false);
    assert.equal(people.every((item: { kind: string; version: unknown }) => item.kind !== "USER" || item.version === null), true);
  });

  it("normalizes duplicate names, reserves archived names, and uses scoped optimistic profile versions", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const created = await createPerson(f, token, "  Mum   李 ");
    assertStatus(created, 200);
    const id = created.jsonBody.person.id.slice("profile:".length);
    const duplicate = await createPerson(f, token, "MUM 李");
    assertStatus(duplicate, 409);
    assert.equal(duplicate.jsonBody.error, "person_exists");
    assertStatus(await patchPerson(f, token, id, { name: "Mum 李", active: false, version: 1 }, otherOwnedLedgerId), 409);
    const archived = await patchPerson(f, token, id, { name: "Mum 李", active: false, version: 1 });
    assertStatus(archived, 200);
    assert.equal(archived.jsonBody.person.version, 2);
    assert.equal(archived.jsonBody.person.active, false);
    assertStatus(await patchPerson(f, token, id, { name: "Changed", active: true, version: 1 }), 409);
    assertStatus(await createPerson(f, token, "Mum 李"), 409);
    assertStatus(await createPerson(f, token, "Mum 李", { ledger: otherOwnedLedgerId }), 200);
    const restored = await patchPerson(f, token, id, { name: "Parent", active: true, version: 2 });
    assertStatus(restored, 200);
    assert.equal(restored.jsonBody.person.version, 3);
    assert.equal(restored.jsonBody.person.name, "Parent");
  });

  it("allows EDITOR inventory writes and VIEWER reads but no viewer modifications", async () => {
    const f = await inventoryFixture(db);
    const editor = await f.unlock("bob");
    const viewer = await f.unlock("viewer");
    const saved = await save(f, editor, { account: "bob", draft: { personId: `user:${bobId}` } });
    assertStatus(saved, 200);
    const revision = saved.jsonBody.entry.revision;
    const viewed = await get(f, viewer, "2026-09", { account: "viewer" });
    assertStatus(viewed, 200);
    assert.equal(viewed.jsonBody.role, "VIEWER");
    assert.equal(viewed.jsonBody.entries.length, 1);
    assertStatus(await save(f, viewer, { account: "viewer", revision, draft: { balance: "500.00" } }), 403);
    assertStatus(await remove(f, viewer, revision, "2026-09", { account: "viewer" }), 403);
    assert.equal((await get(f, editor, "2026-09", { account: "bob" })).jsonBody.entries[0].balance, "100.00");
    assert.equal((await counts()).transactions, 0);
  });

  it("rejects foreign users/profiles, deleted ledgers and cross-ledger entry revisions without leaking history", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const bobToken = await f.unlock("bob");
    const foreignProfile = await createPerson(f, bobToken, "Foreign person", { account: "bob", ledger: foreignLedgerId });
    assertStatus(foreignProfile, 200);
    for (const personId of [`user:${outsiderId}`, foreignProfile.jsonBody.person.id, `user:${secondEntryId}`]) {
      assertStatus(await save(f, token, { draft: { personId } }), 400);
    }
    const foreignEntry = await save(f, bobToken, {
      ledger: foreignLedgerId, account: "bob", draft: { personId: `user:${bobId}`, balance: "900.00" }
    });
    assertStatus(foreignEntry, 200);
    const revision = foreignEntry.jsonBody.entry.revision;
    assertStatus(await save(f, token, { ledger: foreignLedgerId }), 403);
    assertStatus(await save(f, token, { revision }), 409);
    assertStatus(await remove(f, token, revision), 409);
    assert.deepEqual((await get(f, token)).jsonBody.entries, []);
    await db.database.query("update family_ledger set deleted_at = now() where id = $1", [otherOwnedLedgerId]);
    assertStatus(await get(f, token, "2026-09", { ledger: otherOwnedLedgerId }), 403);
  });
});

describe("monthly PostgreSQL snapshots, inheritance, history and optimistic revisions", () => {
  it("inherits without writes, keeps original decimals/currency, and does not overwrite later explicit snapshots", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const september = await save(f, token, { draft: { balance: "99999999999999.99", currency: "HKD" } });
    assertStatus(september, 200);
    const septemberEntry = september.jsonBody.entry;
    assert.equal(septemberEntry.sourceMonth, "2026-09");
    assert.equal(septemberEntry.carried, false);
    assert.equal(septemberEntry.balance, "99999999999999.99");
    const initialRows = (await db.database.query("select count(*)::integer as count from inventory_entry")).rows[0].count;
    const october = await get(f, token, "2026-10");
    assertStatus(october, 200);
    assert.deepEqual(october.jsonBody.entries[0], { ...septemberEntry, month: "2026-10", carried: true });
    assert.deepEqual((await get(f, token, "2026-08")).jsonBody.entries, []);
    assert.equal((await db.database.query("select count(*)::integer as count from inventory_entry")).rows[0].count, initialRows);
    const november = await save(f, token, {
      month: "2026-11", revision: septemberEntry.revision, draft: { balance: "300.00", currency: "USD" }
    });
    assertStatus(november, 200);
    const corrected = await save(f, token, {
      revision: septemberEntry.revision, draft: { balance: "200.00", currency: "HKD" }
    });
    assertStatus(corrected, 200);
    assert.ok(corrected.jsonBody.entry.revision > november.jsonBody.entry.revision);
    assert.equal((await get(f, token, "2026-10")).jsonBody.entries[0].balance, "200.00");
    assert.deepEqual((await get(f, token, "2026-11")).jsonBody.entries[0], november.jsonBody.entry);
    assert.equal((await get(f, token, "2026-12")).jsonBody.entries[0].sourceMonth, "2026-11");
    assertStatus(await save(f, token, { month: "2026-10", revision: septemberEntry.revision }), 409);
    assert.equal((await counts()).transactions, 0);
  });

  it("writes month-specific tombstones, never erases prior values, and preserves future explicit rows", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const created = await save(f, token);
    assertStatus(created, 200);
    const original = created.jsonBody.entry;
    const november = await save(f, token, { month: "2026-11", revision: original.revision, draft: { balance: "300.00" } });
    assertStatus(november, 200);
    assertStatus(await remove(f, token, original.revision, "2026-10"), 200);
    assert.deepEqual((await get(f, token, "2026-09")).jsonBody.entries[0], original);
    assert.deepEqual((await get(f, token, "2026-10")).jsonBody.entries, []);
    assert.deepEqual((await get(f, token, "2026-11")).jsonBody.entries[0], november.jsonBody.entry);
    assert.equal((await get(f, token, "2026-12")).jsonBody.entries[0].balance, "300.00");
    const stored = (await db.database.query(
      `select to_char(month, 'YYYY-MM') as month, removed, balance::text from inventory_entry
        where ledger_id = $1 and entry_id = $2 order by month`, [ledgerId, entryId]
    )).rows;
    assert.deepEqual(stored, [
      { month: "2026-09", removed: false, balance: "100.00" },
      { month: "2026-10", removed: true, balance: "100.00" },
      { month: "2026-11", removed: false, balance: "300.00" }
    ]);
    assertStatus(await remove(f, token, original.revision, "2026-10"), 409);
    assertStatus(await save(f, token, { month: "2026-10", revision: original.revision }), 409);
    assertStatus(await save(f, token, { month: "2026-10", revision: 0 }), 409);
    assertStatus(await save(f, token, { month: "2026-08", revision: 0 }), 409);
    assertStatus(await remove(f, token, november.jsonBody.entry.revision, "2026-11"), 200);
    assert.deepEqual((await get(f, token, "2026-12")).jsonBody.entries, []);
  });

  it("uses new globally increasing safe revisions and rejects concurrent stale same-month edits/creates", async () => {
    const f = await inventoryFixture(db);
    const owner = await f.unlock();
    const editor = await f.unlock("bob");
    const creates = await Promise.all([
      save(f, owner, { draft: { balance: "111.00" } }),
      save(f, editor, { account: "bob", draft: { balance: "222.00" } })
    ]);
    assert.deepEqual(creates.map((response) => response.status).sort(), [200, 409]);
    const created = creates.find((response) => response.status === 200)!.jsonBody.entry;
    const updates = await Promise.all([
      save(f, owner, { month: "2026-10", revision: created.revision, draft: { balance: "333.00" } }),
      save(f, editor, { account: "bob", month: "2026-10", revision: created.revision, draft: { balance: "444.00" } })
    ]);
    assert.deepEqual(updates.map((response) => response.status).sort(), [200, 409]);
    const updated = updates.find((response) => response.status === 200)!.jsonBody.entry;
    assert.ok(updated.revision > created.revision);
    const another = await save(f, owner, { id: secondEntryId });
    assertStatus(another, 200);
    assert.ok(another.jsonBody.entry.revision > updated.revision);
    const rows = (await db.database.query("select revision::text from inventory_entry order by revision")).rows;
    assert.equal(new Set(rows.map((row) => row.revision)).size, 3);
    assert.equal(rows.every((row) => Number.isSafeInteger(Number(row.revision))), true);
    assertStatus(await get(f, owner), 200);
    assert.ok(db.calls.some((call) => call.text.includes("pg_advisory_xact_lock(") && call.text.includes("'monthly_inventory'")));
    assert.ok(db.calls.some((call) => call.text.includes("pg_advisory_xact_lock_shared(") && call.text.includes("'monthly_inventory'")));
  });

  it("carries insurance schedules without inferring cash value or ledger transactions from premiums/benefits", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const plan = {
      premiumStartYear: 2020, premiumYears: null, premiumMonth: 3, annualPremium: "12345678901234.56",
      benefitStartYear: 2040, benefitYears: 20, benefitMonth: 9, annualBenefit: "0.00"
    };
    const saved = await save(f, token, {
      draft: { channelType: "INSURANCE", channelName: "Insurer", assetClass: "INVESTMENT", balance: null, insurance: plan }
    });
    assertStatus(saved, 200);
    assert.deepEqual(saved.jsonBody.entry.insurance, plan);
    assert.equal(saved.jsonBody.entry.balance, null);
    const carried = (await get(f, token, "2027-04")).jsonBody.entries[0];
    assert.equal(carried.carried, true);
    assert.equal(carried.sourceMonth, "2026-09");
    assert.equal(carried.balance, null);
    assert.deepEqual(carried.insurance, plan);
    const valued = await save(f, token, {
      month: "2027-04", revision: saved.jsonBody.entry.revision,
      draft: { channelType: "INSURANCE", assetClass: "INVESTMENT", balance: "400.00", insurance: plan }
    });
    assertStatus(valued, 200);
    assert.equal(valued.jsonBody.entry.balance, "400.00");
    assert.equal((await get(f, token, "2027-03")).jsonBody.entries[0].balance, null);
    assert.equal((await counts()).transactions, 0);
    assert.deepEqual(f.fxCalls, []);
  });

  it("retains inactive historical references but cannot attach a departed member or archived profile to a new row", async () => {
    const f = await inventoryFixture(db);
    const token = await f.unlock();
    const created = await save(f, token, { draft: { personId: `user:${bobId}` } });
    assertStatus(created, 200);
    await db.database.query("delete from ledger_member where ledger_id = $1 and member_id = $2", [ledgerId, bobId]);
    const read = await get(f, token);
    assertStatus(read, 200);
    assert.equal(read.jsonBody.people.find((person: { id: string }) => person.id === `user:${bobId}`).active, false);
    const preserved = await save(f, token, {
      month: "2026-10", revision: created.jsonBody.entry.revision, draft: { personId: `user:${bobId}` }
    });
    assertStatus(preserved, 200);
    assertStatus(await save(f, token, { id: secondEntryId, draft: { personId: `user:${bobId}` } }), 400);
    const profile = await createPerson(f, token, "Parent");
    assertStatus(profile, 200);
    const profileId = profile.jsonBody.person.id;
    const profileEntry = await save(f, token, { id: secondEntryId, draft: { personId: profileId } });
    assertStatus(profileEntry, 200);
    assertStatus(await patchPerson(f, token, profileId.slice(8), { name: "Parent", active: false, version: 1 }), 200);
    assertStatus(await save(f, token, {
      id: secondEntryId, month: "2026-10", revision: profileEntry.jsonBody.entry.revision, draft: { personId: profileId }
    }), 200);
    assertStatus(await save(f, token, {
      month: "2026-10", revision: preserved.jsonBody.entry.revision, draft: { personId: profileId }
    }), 400);
    const people = (await get(f, token, "2026-10")).jsonBody.people;
    assert.equal(people.find((person: { id: string }) => person.id === profileId).active, false);
    assert.equal((await counts()).users, 4);
  });
});
