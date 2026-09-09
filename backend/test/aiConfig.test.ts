import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { aiAccessFor } from "../src/shared/aiAccess.js";
import { defaultAiLimits, getAiConfig, parseAiAllowlist } from "../src/shared/aiConfig.js";
import { aiAccountId, aiEnvironment, aiLedgerId, testAiConfig } from "./aiTestSupport.js";

describe("isolated, default-deny AI configuration", () => {
  it("defaults to disabled, unconfigured, no grants and bounded advertised limits", () => {
    const config = getAiConfig({});
    assert.equal(config.enabled, false);
    assert.equal(config.configured, false);
    assert.deepEqual(config.limits, defaultAiLimits);
    assert.equal(config.allowedAccountIds.size + config.allowedLedgerIds.size, 0);
    assert.equal(testAiConfig().configured, true);
    assert.equal(testAiConfig().allowedAccountIds.size, 0);
    assert.equal(testAiConfig().deployment, "ChatGPT");
  });

  it("strictly parses full UUIDs, normalizes case, deduplicates and rejects wildcard/empty segments", () => {
    const upper = "AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA";
    assert.deepEqual([...parseAiAllowlist(` ${upper},${upper.toLowerCase()} `)], [upper.toLowerCase()]);
    for (const blank of ["", " ", undefined]) assert.equal(parseAiAllowlist(blank).size, 0);
    for (const value of ["*", "all", "true", "self", "user@example.test", `${aiAccountId},`, `,${aiAccountId}`,
      `${aiAccountId},,${aiLedgerId}`, `${aiAccountId};${aiLedgerId}`, "00000000-0000-0000-0000-00000000000X"]) {
      assert.throws(() => parseAiAllowlist(value), value);
    }
  });

  it("fails closed on any invalid setting, clearing otherwise valid grants without throwing", () => {
    for (const override of [
      { AI_ALLOWED_LEDGER_IDS: "*" }, { AI_ENABLED: "yes" },
      { AI_MAX_IMAGE_BYTES: "Infinity" }, { AI_MAX_IMAGE_BYTES: "" }, { AI_MAX_PIXELS: "0" },
      { AI_MAX_ITEMS: "51" }, { AI_PER_ACCOUNT_DAILY: "-1" }, { AI_GLOBAL_DAILY: "1e2" },
      { AI_OUTPUT_TOKENS: "12001" }, { AI_MODEL_TIMEOUT_MS: "0" }, { AI_MAX_RESPONSE_BYTES: "0" },
      { AI_REQUEST_TIMEOUT_MS: "30001" }, { AI_QUOTA_TABLE: "othertable" },
      { AI_CREDENTIAL_MODE: "default" }, { AI_CREDENTIAL_MODE: "azure-cli", WEBSITE_HOSTNAME: "host" },
      { AI_OPENAI_ENDPOINT: "https://localhost" }, { AI_OPENAI_ENDPOINT: "http://test.openai.azure.com" },
      { AI_OPENAI_ENDPOINT: "https://test.openai.azure.com.attacker.test" },
      { AI_OPENAI_ENDPOINT: "https://test.openai.azure.com/path" },
      { AI_OPENAI_ENDPOINT: "https://test.openai.azure.com?x=1" },
      { AI_OPENAI_ENDPOINT: "https://user:password@test.openai.azure.com" },
      { AI_QUOTA_TABLE_ENDPOINT: "https://testaistore.table.core.windows.net?sig=synthetic" },
      { AI_OPENAI_DEPLOYMENT: "../other" }
    ]) {
      const config = getAiConfig(aiEnvironment({ AI_ALLOWED_ACCOUNT_IDS: aiAccountId, ...override }));
      assert.equal(config.configured, false, JSON.stringify(override));
      assert.equal(config.allowedAccountIds.size, 0);
      assert.equal(config.allowedLedgerIds.size, 0);
    }
    assert.equal(testAiConfig({ AI_CREDENTIAL_MODE: "azure-cli" }).credentialMode, "azure-cli");
  });

  it("implements account OR ledger eligibility without owner-account inheritance or viewer elevation", () => {
    const access = { userId: aiAccountId, ledgerId: aiLedgerId, ownerId: aiLedgerId, role: "EDITOR" as const };
    for (const [accountGrant, ledgerGrant] of [[false, false], [true, false], [false, true], [true, true]]) {
      const config = testAiConfig({
        AI_ALLOWED_ACCOUNT_IDS: accountGrant ? aiAccountId : "",
        AI_ALLOWED_LEDGER_IDS: ledgerGrant ? aiLedgerId : ""
      });
      assert.equal(aiAccessFor(access, config).allowed, accountGrant || ledgerGrant);
      const viewer = aiAccessFor({ ...access, role: "VIEWER" }, config);
      assert.equal(viewer.allowed, false);
      assert.equal(viewer.blockedReason, "READ_ONLY");
    }
    assert.equal(aiAccessFor(access, testAiConfig({ AI_ALLOWED_ACCOUNT_IDS: access.ownerId })).allowed, false);
    assert.equal(aiAccessFor(access, testAiConfig({ AI_ENABLED: "false" })).blockedReason, "SERVICE_DISABLED");
    assert.equal(aiAccessFor(access, testAiConfig({ AI_OPENAI_ENDPOINT: "" })).blockedReason, "SERVICE_UNCONFIGURED");
  });
});
