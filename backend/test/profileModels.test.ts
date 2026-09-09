import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  accountProfileMigrationSchema,
  accountProfilePatchSchema,
  accountProfileSchema,
  displayNameSchema,
  normalizeDisplayName
} from "../src/shared/profileModels.js";

describe("canonical account profile DTOs and strict bodies", () => {
  it("accepts only initialized positive versions or the exact absent-profile state", () => {
    for (const value of [
      { initialized: false, displayName: null, version: 0 },
      { initialized: true, displayName: null, version: 1 },
      { initialized: true, displayName: "李 明", version: Number.MAX_SAFE_INTEGER }
    ]) assert.deepEqual(accountProfileSchema.parse(value), value);
    for (const value of [
      null, [], {}, { displayName: "Person", version: 1 },
      { initialized: true, version: 1 }, { initialized: true, displayName: "Person" },
      { initialized: false, displayName: "Person", version: 0 },
      { initialized: false, displayName: null, version: 1 },
      { initialized: true, displayName: null, version: 0 },
      { initialized: "true", displayName: "Person", version: 1 },
      { initialized: true, displayName: " Person ", version: 1 },
      { initialized: true, displayName: "Person  Name", version: 1 },
      { initialized: true, displayName: "", version: 1 },
      { initialized: true, displayName: 123, version: 1 },
      { initialized: true, displayName: "Person", version: 1, userId: "caller-chosen" }
    ]) assert.equal(accountProfileSchema.safeParse(value).success, false);
    for (const version of [-1, 1.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1, "1", null]) {
      assert.equal(accountProfileSchema.safeParse({ initialized: true, displayName: "Person", version }).success, false);
    }
  });

  it("matches Web trim/whitespace semantics without NFKC or case changes", () => {
    assert.equal(normalizeDisplayName("  李\t 明 \n 王  "), "李 明 王");
    assert.equal(displayNameSchema.parse("\uFEFF\u00A0Ａｌｉｃｅ\u2003李\u3000"), "Ａｌｉｃｅ 李");
    assert.equal(displayNameSchema.parse("É e\u0301"), "É e\u0301");
    for (const whitespace of [
      "\t", "\n", "\v", "\f", "\r", " ", "\u00A0", "\u1680",
      "\u2000", "\u2001", "\u2002", "\u2003", "\u2004", "\u2005", "\u2006",
      "\u2007", "\u2008", "\u2009", "\u200A", "\u2028", "\u2029", "\u202F", "\u205F", "\u3000", "\uFEFF"
    ]) assert.equal(displayNameSchema.parse(`${whitespace}A${whitespace}${whitespace}B${whitespace}`), "A B");
    assert.equal(displayNameSchema.parse("A\u200BB"), "A\u200BB");
  });

  it("uses normalized JavaScript UTF-16 length, preserves valid Unicode, and rejects unstoreable text", () => {
    assert.equal(displayNameSchema.parse(` ${"李".repeat(50)} `).length, 50);
    assert.equal(displayNameSchema.parse("😀".repeat(25)).length, 50);
    assert.equal(displayNameSchema.parse("😀".repeat(24) + "AB").length, 50);
    for (const name of [
      "", "   ", "\t\uFEFF\n", "x".repeat(51), "李".repeat(51), "😀".repeat(26),
      "😀".repeat(25) + "A", "name\u0000", "\uD800", "\uDC00", "A\uD800B", 123, null, false
    ]) assert.equal(displayNameSchema.safeParse(name).success, false, JSON.stringify(name));
  });

  it("requires explicit optimistic versions and uses null only for PATCH clear", () => {
    assert.deepEqual(accountProfilePatchSchema.parse({ displayName: " A  B ", version: 0 }), {
      displayName: "A B", version: 0
    });
    assert.deepEqual(accountProfilePatchSchema.parse({ displayName: null, version: 1 }), {
      displayName: null, version: 1
    });
    assert.deepEqual(accountProfileMigrationSchema.parse({ displayName: " Local  Name " }), {
      displayName: "Local Name"
    });
    for (const body of [
      {}, { displayName: "Person" }, { version: 0 }, { displayName: "", version: 0 },
      { displayName: "Person", version: null }, { displayName: "Person", version: "0" },
      { displayName: "Person", version: -1 }, { displayName: "Person", version: 1.1 },
      { displayName: "Person", version: Number.MAX_SAFE_INTEGER + 1 },
      { displayName: "Person", version: 0, userId: "someone" },
      { displayName: "Person", version: 0, accountId: "someone" },
      { displayName: "Person", version: 0, email: "another@example.test" }
    ]) assert.equal(accountProfilePatchSchema.safeParse(body).success, false);
    for (const body of [
      {}, { displayName: null }, { displayName: "" }, { displayName: "Name", version: 0 },
      { displayName: "Name", ledgerId: "foreign" }, { displayName: "Name", userId: "foreign" }
    ]) assert.equal(accountProfileMigrationSchema.safeParse(body).success, false);
  });
});
