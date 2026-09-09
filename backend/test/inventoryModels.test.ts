import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  inventoryCreatePersonSchema,
  inventoryDeleteSchema,
  inventoryDraftSchema,
  inventoryInsuranceSchema,
  inventoryLedgerQuerySchema,
  inventoryMoneySchema,
  inventoryMonthQuerySchema,
  inventoryMonthSchema,
  inventoryPatchPersonSchema,
  inventoryPutSchema,
  inventoryUnlockSchema
} from "../src/shared/inventoryModels.js";
import { aliceId } from "./privacyTestSupport.js";

const draft = {
  personId: `user:${aliceId}`,
  name: "Main account",
  channelType: "BANK",
  channelName: "Bank",
  assetClass: "DEPOSIT",
  currency: "CNY",
  balance: "123.40",
  insurance: null
};
const plan = {
  premiumStartYear: 2020,
  premiumYears: 20,
  premiumMonth: 3,
  annualPremium: "1000.00",
  benefitStartYear: 2040,
  benefitYears: null,
  benefitMonth: 9,
  annualBenefit: "0"
};

describe("strict inventory DTO validation", () => {
  it("accepts exact decimal strings without floating-point conversion and preserves null valuation", () => {
    for (const [input, expected] of [
      ["0", "0.00"], ["0.1", "0.10"], ["0.01", "0.01"],
      ["99999999999999.99", "99999999999999.99"]
    ]) assert.equal(inventoryMoneySchema.parse(input), expected);
    for (const value of [
      1, 0, NaN, Infinity, null, "-1", "-0", "+1", "01", "00.00", "1e2",
      "1.", ".50", "1.001", "100000000000000", " 1", "1 ", "", "NaN", "Infinity", "１.２"
    ]) assert.equal(inventoryMoneySchema.safeParse(value).success, false, String(value));
    assert.equal(inventoryDraftSchema.parse({ ...draft, balance: null }).balance, null);
    assert.equal(inventoryDraftSchema.parse({ ...draft, balance: "0" }).balance, "0.00");
  });

  it("bounds and normalizes names, requires real person prefixes, and rejects client-selected ownership", () => {
    assert.deepEqual(inventoryCreatePersonSchema.parse({ name: "  Ｍum \n 李  " }), { name: "Mum 李" });
    const normalized = inventoryDraftSchema.parse({ ...draft, name: " A  B ", channelName: " 银行　卡 " });
    assert.equal(normalized.name, "A B");
    assert.equal(normalized.channelName, "银行 卡");
    for (const name of ["", "   ", "x".repeat(101), "name\u0000", 123, null]) {
      assert.equal(inventoryCreatePersonSchema.safeParse({ name }).success, false);
    }
    for (const personId of [aliceId, `USER:${aliceId}`, "user:bad", "profile:bad", `other:${aliceId}`, "user:00000000-0000-0000-0000-000000000000"]) {
      assert.equal(inventoryDraftSchema.safeParse({ ...draft, personId }).success, false);
    }
    for (const extra of [{ email: "a@example.test" }, { userId: aliceId }, { active: true }, { role: "OWNER" }]) {
      assert.equal(inventoryCreatePersonSchema.safeParse({ name: "Person", ...extra }).success, false);
    }
    for (const extra of [{ id: aliceId }, { ledgerId: aliceId }, { revision: 1 }, { sourceMonth: "2026-09" }, { carried: false }]) {
      assert.equal(inventoryPutSchema.safeParse({ ...draft, month: "2026-09", expectedRevision: 0, ...extra }).success, false);
    }
  });

  it("limits currencies/channels/classes, defaults currency to CNY, and bounds optimistic revisions", () => {
    const { currency: _currency, ...withoutCurrency } = draft;
    assert.equal(inventoryDraftSchema.parse(withoutCurrency).currency, "CNY");
    for (const currency of ["CNY", "HKD", "USD"]) {
      assert.equal(inventoryDraftSchema.safeParse({ ...draft, currency }).success, true);
    }
    for (const currency of ["EUR", "cny", "", null, 1]) {
      assert.equal(inventoryDraftSchema.safeParse({ ...draft, currency }).success, false);
    }
    for (const channelType of ["WECHAT", "ALIPAY", "BANK", "BROKER", "OTHER"]) {
      assert.equal(inventoryDraftSchema.safeParse({ ...draft, channelType }).success, true);
    }
    for (const invalid of [
      { channelType: "CRYPTO" }, { assetClass: "INSURANCE" }, { balance: undefined }, { insurance: undefined }
    ]) assert.equal(inventoryDraftSchema.safeParse({ ...draft, ...invalid }).success, false);
    for (const expectedRevision of [-1, 1.2, Number.MAX_SAFE_INTEGER + 1, "1", null]) {
      assert.equal(inventoryPutSchema.safeParse({ ...draft, month: "2026-09", expectedRevision }).success, false);
    }
    assert.equal(inventoryPutSchema.safeParse({ ...draft, month: "2026-09", expectedRevision: Number.MAX_SAFE_INTEGER }).success, true);
    assert.equal(inventoryDeleteSchema.safeParse({ month: "2026-09", expectedRevision: 0 }).success, false);
    assert.equal(inventoryDeleteSchema.safeParse({ month: "2026-09", expectedRevision: 1 }).success, true);
  });

  it("validates insurance schedules independently from nullable cash value", () => {
    assert.equal(inventoryInsuranceSchema.parse(plan).annualBenefit, "0.00");
    const noBenefits = { ...plan, premiumYears: null, benefitStartYear: null, annualBenefit: null };
    assert.equal(inventoryInsuranceSchema.safeParse(noBenefits).success, true);
    for (const invalid of [
      { premiumStartYear: 1899 }, { premiumStartYear: 2201 }, { premiumYears: 0 },
      { premiumYears: 201 }, { premiumYears: 1.5 }, { premiumMonth: 0 }, { premiumMonth: 13 },
      { annualPremium: "0.00" }, { annualPremium: 100 }, { annualPremium: "-1" },
      { benefitStartYear: 2019 }, { benefitStartYear: 2201 }, { benefitYears: 0 },
      { benefitYears: 201 }, { benefitMonth: 0 }, { benefitMonth: 13 },
      { annualBenefit: "-0.01" }, { benefitStartYear: null }, { annualBenefit: null },
      { cashValue: "100" }
    ]) assert.equal(inventoryInsuranceSchema.safeParse({ ...plan, ...invalid }).success, false);
    assert.equal(inventoryInsuranceSchema.safeParse({ ...noBenefits, benefitYears: 10 }).success, true);
    assert.equal(inventoryInsuranceSchema.safeParse({ ...noBenefits, benefitYears: 201 }).success, false);
    const insurance = { ...draft, channelType: "INSURANCE", assetClass: "INVESTMENT", balance: null, insurance: plan };
    assert.equal(inventoryDraftSchema.safeParse(insurance).success, true);
    assert.equal(inventoryDraftSchema.safeParse({ ...insurance, insurance: null }).success, true);
    assert.equal(inventoryDraftSchema.safeParse({ ...insurance, channelType: "BANK" }).success, false);
    assert.equal(inventoryDraftSchema.safeParse({ ...insurance, assetClass: "WEALTH" }).success, false);
    assert.equal(inventoryDraftSchema.safeParse({ ...insurance, assetClass: "DEPOSIT", insurance: null }).success, false);
  });

  it("requires explicit ledger/month and exact account-unlock/profile version shapes", () => {
    for (const month of ["1900-01", "2026-09", "2200-12"]) {
      assert.equal(inventoryMonthSchema.safeParse(month).success, true);
    }
    for (const month of ["2026-9", "2026-13", "2026-00", "1899-12", "2201-01", "2026-09-01", "", null]) {
      assert.equal(inventoryMonthSchema.safeParse(month).success, false);
    }
    assert.equal(inventoryLedgerQuerySchema.safeParse({}).success, false);
    assert.equal(inventoryMonthQuerySchema.safeParse({ ledgerId: aliceId }).success, false);
    assert.equal(inventoryMonthQuerySchema.safeParse({ ledgerId: aliceId, month: "2026-09", userId: aliceId }).success, false);
    assert.deepEqual(inventoryUnlockSchema.parse({ passcode: " 2468 ", version: 1 }), { passcode: " 2468 ", version: 1 });
    for (const invalid of [
      { passcode: "", version: 1 }, { passcode: "x".repeat(65), version: 1 },
      { passcode: "2468", version: -1 }, { passcode: "2468", version: "1" },
      { passcode: "2468", version: 1, ledgerId: aliceId }
    ]) assert.equal(inventoryUnlockSchema.safeParse(invalid).success, false);
    for (const invalid of [
      { name: "Person", version: 1 }, { name: "Person", active: "false", version: 1 },
      { name: "Person", active: false, version: 0 }, { name: "Person", active: true, version: 2_147_483_648 }
    ]) assert.equal(inventoryPatchPersonSchema.safeParse(invalid).success, false);
  });
});
