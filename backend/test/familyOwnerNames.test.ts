import assert from "node:assert/strict";
import { after, before, beforeEach, describe, it } from "node:test";
import { createAccountProfileHandlers } from "../src/functions/profile.js";
import { inviteMember, listLedgers } from "../src/shared/familyService.js";
import {
  alice, bob, outsider, viewer, ledgerId, otherOwnedLedgerId,
  inventoryFixture, inventoryRequest, InventoryTestDatabase, assertStatus
} from "./inventoryTestSupport.js";

const db = new InventoryTestDatabase();
before(() => db.initialize());
beforeEach(() => db.reset());
after(() => db.database.close());

async function fixture() {
  const f = await inventoryFixture(db, false);
  const profiles = createAccountProfileHandlers(f.dependencies);
  return {
    rename: (displayName: string | null, version: number, account: "alice" | "bob" = "alice") =>
      profiles.accountProfile(inventoryRequest("PATCH", "profile", { account, body: { displayName, version } }), f.context),
    ledgers: (identity: typeof alice) => db.transaction((client) => listLedgers(client, identity))
  };
}

describe("cloud owner identity in authorized family views", () => {
  it("joins by owner identity, not equal emails, and exposes the current name to editors and viewers", async () => {
    const f = await fixture();
    assertStatus(await f.rename("Owner Alice", 0), 200);
    assertStatus(await f.rename("Different owner Bob", 0, "bob"), 200);
    for (const identity of [bob, viewer]) {
      const response = await f.ledgers(identity);
      const shared = response.ledgers.find((ledger) => ledger.id === ledgerId);
      assert.equal(shared?.ownerDisplayName, "Owner Alice");
      assert.equal(shared?.ownerEmail, alice.email);
      assert.equal(shared?.role, identity === bob ? "EDITOR" : "VIEWER");
      assert.ok(!response.ledgers.some((ledger) => ledger.id === otherOwnedLedgerId));
    }
    const outsiders = await f.ledgers(outsider);
    assert.ok(!outsiders.ledgers.some((ledger) => ledger.id === ledgerId));
  });

  it("propagates later renames and retained clears without renaming ledgers or changing identities", async () => {
    const f = await fixture();
    const before = (await f.ledgers(bob)).ledgers.find((ledger) => ledger.id === ledgerId)!;
    assert.equal(before.ownerDisplayName, undefined);
    assertStatus(await f.rename("First name", 0), 200);
    assert.equal((await f.ledgers(bob)).ledgers.find((ledger) => ledger.id === ledgerId)?.ownerDisplayName, "First name");
    assertStatus(await f.rename("Updated name", 1), 200);
    const updated = (await f.ledgers(bob)).ledgers.find((ledger) => ledger.id === ledgerId)!;
    assert.equal(updated.ownerDisplayName, "Updated name");
    assert.deepEqual({ ...updated, ownerDisplayName: undefined }, { ...before, ownerDisplayName: undefined });
    assertStatus(await f.rename(null, 2), 200);
    assert.deepEqual((await f.ledgers(bob)).ledgers.find((ledger) => ledger.id === ledgerId), before);
  });

  it("uses the same live owner name for invitations while preserving the invitation email and role", async () => {
    const f = await fixture();
    await db.transaction((client) => inviteMember(client, alice, outsider.email, "VIEWER", ledgerId));
    const before = (await f.ledgers(outsider)).invitations[0];
    assert.equal(before.inviterEmail, alice.email);
    assert.equal(before.inviterDisplayName, undefined);
    assertStatus(await f.rename("Invitation owner", 0), 200);
    const named = (await f.ledgers(outsider)).invitations[0];
    assert.equal(named.inviterDisplayName, "Invitation owner");
    assert.deepEqual({ ...named, inviterDisplayName: undefined }, { ...before, inviterDisplayName: undefined });
    assertStatus(await f.rename(null, 1), 200);
    assert.deepEqual((await f.ledgers(outsider)).invitations[0], before);
    assert.ok(!(await f.ledgers(viewer)).invitations.some((invitation) => invitation.id === before.id));
  });
});
