import assert from "node:assert/strict";
import { it } from "node:test";
import { parseAccountProfile } from "../../web/src/profile.js";
import {
  parseInventoryEntry, parseInventoryPerson, parseInventoryRates,
  parseInventorySnapshot, parseInventoryUnlock
} from "../../web/src/inventory/validation.js";
import { createAccountProfileHandlers } from "../src/functions/profile.js";
import { listMembers } from "../src/shared/familyService.js";
import {
  alice, aliceId, assertStatus, basicDraft, bobId, entryId, inventoryFixture,
  inventoryRequest, InventoryTestDatabase, ledgerId, secondEntryId
} from "./inventoryTestSupport.js";

it("feeds real profile and inventory SQL/HTTP responses into the shipping Web parsers", async () => {
  const database = new InventoryTestDatabase();
  try {
    await database.initialize();
    await database.reset();
    const fixture = await inventoryFixture(database);
    fixture.clock.now = Date.now();
    const profiles = createAccountProfileHandlers(fixture.dependencies);
    const initial = await profiles.accountProfile(inventoryRequest("GET", "profile"), fixture.context);
    assertStatus(initial, 200);
    assert.deepEqual(parseAccountProfile(initial.jsonBody), { initialized: false, displayName: null, version: 0 });

    const saved = await profiles.accountProfile(inventoryRequest("PATCH", "profile", {
      body: { displayName: "  Cloud   Name  ", version: 0 }
    }), fixture.context);
    assertStatus(saved, 200);
    assert.deepEqual(parseAccountProfile(saved.jsonBody), { initialized: true, displayName: "Cloud Name", version: 1 });
    const member = await profiles.accountProfile(inventoryRequest("PATCH", "profile", {
      account: "bob", body: { displayName: "Family Name", version: 0 }
    }), fixture.context);
    assertStatus(member, 200);
    const family = await database.transaction((client) => listMembers(client, alice, ledgerId));
    assert.equal(family.members.find((person) => person.userId === bobId)?.displayName, "Family Name");

    const unlocked = await fixture.handlers.inventoryUnlock(inventoryRequest("POST", "inventory/unlock", {
      body: { passcode: "2468", version: 1 }
    }), fixture.context);
    assertStatus(unlocked, 200);
    const token = parseInventoryUnlock(unlocked.jsonBody, 1).grant.token;
    const written = await fixture.handlers.inventoryEntryWrite(inventoryRequest(
      "PUT", `inventory/entries/${entryId}?ledgerId=${ledgerId}`, {
        token, id: entryId, body: { ...basicDraft, month: "2026-09", expectedRevision: 0 }
      }
    ), fixture.context);
    assertStatus(written, 200);
    const entry = parseInventoryEntry(written.jsonBody.entry, "2026-09");
    assert.equal(entry.balance, "100.00");
    assert.equal(entry.carried, false);

    const createdPerson = await fixture.handlers.inventoryPeopleCreate(inventoryRequest(
      "POST", `inventory/people?ledgerId=${ledgerId}`, { token, body: { name: "Name Only Relative" } }
    ), fixture.context);
    assertStatus(createdPerson, 200);
    const person = parseInventoryPerson(createdPerson.jsonBody.person);
    assert.equal(person.kind, "PROFILE");
    const insurance = await fixture.handlers.inventoryEntryWrite(inventoryRequest(
      "PUT", `inventory/entries/${secondEntryId}?ledgerId=${ledgerId}`, {
        token, id: secondEntryId,
        body: {
          ...basicDraft, personId: person.id, channelType: "INSURANCE", assetClass: "INVESTMENT",
          insurance: null, balance: null, month: "2026-09", expectedRevision: 0
        }
      }
    ), fixture.context);
    assertStatus(insurance, 200);
    assert.equal(parseInventoryEntry(insurance.jsonBody.entry, "2026-09").balance, null);

    const snapshot = await fixture.handlers.inventoryGet(inventoryRequest(
      "GET", `inventory?ledgerId=${ledgerId}&month=2026-10`, { token }
    ), fixture.context);
    assertStatus(snapshot, 200);
    const parsed = parseInventorySnapshot(snapshot.jsonBody, ledgerId, "2026-10");
    assert.equal(parsed.entries.length, 2);
    assert.ok(parsed.entries.every((item) => item.carried && item.sourceMonth === "2026-09"));
    assert.equal(parsed.people.find((item) => item.id === `user:${aliceId}`)?.name, "Cloud Name");
    assert.equal(parsed.people.find((item) => item.id === `user:${bobId}`)?.name, "Family Name");
    assert.equal(parsed.currentPersonId, `user:${aliceId}`);
    const fx = await fixture.handlers.inventoryFx(inventoryRequest(
      "GET", `inventory/fx?ledgerId=${ledgerId}&month=2026-09`, { token }
    ), fixture.context);
    assertStatus(fx, 200);
    assert.equal(parseInventoryRates(fx.jsonBody, "2026-09").rates.CNY, "1");

    const cleared = await profiles.accountProfile(inventoryRequest("PATCH", "profile", {
      body: { displayName: null, version: 1 }
    }), fixture.context);
    assertStatus(cleared, 200);
    assert.deepEqual(parseAccountProfile(cleared.jsonBody), { initialized: true, displayName: null, version: 2 });
    const staleBrowser = await profiles.accountProfileMigrate(inventoryRequest("POST", "profile/migrate", {
      body: { displayName: "Stale Local Name" }
    }), fixture.context);
    assertStatus(staleBrowser, 200);
    assert.deepEqual(parseAccountProfile(staleBrowser.jsonBody), parseAccountProfile(cleared.jsonBody));
  } finally {
    await database.database.close();
  }
});
