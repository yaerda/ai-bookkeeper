import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { createMigrationPlan } from "../scripts/migrate.js";

describe("project migration runtime permissions", () => {
  it("selects only project013 and its minimum grants without restoring unrelated permissions", () => {
    const plan = createMigrationPlan(
      ["009_monthly_inventory.sql", "010_account_profile.sql", "012_inventory_grant_extension.sql", "013_projects.sql"],
      ["013_projects.sql"],
      "runtime-app"
    );
    assert.deepEqual(plan.migrations, ["013_projects.sql"]);
    assert.deepEqual(plan.grants, [
      'grant select, insert on project_definition to "runtime-app"',
      'grant select, insert, update on project_ledger_binding to "runtime-app"'
    ]);
    assert.equal(plan.grants.some((grant) => /delete|inventory|family_ledger/i.test(grant)), false);
  });
});
