import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AiError } from "../src/shared/aiErrors.js";
import { normalizeAiExtraction } from "../src/shared/aiModels.js";
import { aiLedgerId, aiRequestId, modelItem, modelOutput } from "./aiTestSupport.js";

const scope = { requestId: aiRequestId, ledgerId: aiLedgerId, maxItems: 50 };
const categories = [
  { id: 31, name: "餐饮", type: "EXPENSE" as const },
  { id: 32, name: "其他", type: "EXPENSE" as const },
  { id: 41, name: "其他", type: "INCOME" as const }
];

describe("strict, reviewable financial drafts", () => {
  it("normalizes multiple items with decimal strings, per-type ledger categories and unique stable draft IDs", () => {
    const raw = modelOutput([modelItem({ amount: "10" }), modelItem({ amount: "2.50", categoryName: "其他" })]);
    const result = normalizeAiExtraction(raw, scope, categories);
    assert.deepEqual(result.summary, { amount: "12.50", type: "EXPENSE" });
    assert.deepEqual(result.items.map((item) => item.amount), ["10.00", "2.50"]);
    assert.deepEqual(result.items.map((item) => item.categoryId), [31, 32]);
    assert.equal(new Set(result.items.map((item) => item.id)).size, 2);
    assert.equal(result.source, "AZURE_OPENAI");
    assert.equal(result.requestId, aiRequestId);
    assert.equal(result.ledgerId, aiLedgerId);
    assert.deepEqual(result.warnings, []);
    const snapshot = JSON.parse(JSON.stringify(result));
    assert.deepEqual(snapshot.items.map((item: { id: string }) => item.id), result.items.map((item) => item.id));
    assert.equal("formatted_text" in result, false);
  });

  it("keeps uncertain amounts, invalid/missing dates and foreign or type-mismatched categories null", () => {
    const raw = modelOutput([
      modelItem({ confidence: 0.2, amount: "12.50", date: "2026-09-07" }),
      modelItem({ amount: "-10", categoryName: "Only in another ledger", date: "2026-02-30" }),
      modelItem({ amount: null, date: null, categoryName: null }),
      modelItem({ type: "INCOME", categoryName: "餐饮", amount: "1e3" })
    ]);
    const result = normalizeAiExtraction(raw, scope, categories);
    assert.equal(result.summary.type, "MIXED");
    assert.equal(result.summary.amount, null);
    assert.ok(result.items.every((item) => item.amount === null && item.categoryId === null));
    assert.equal(result.items[0].date, null);
    assert.equal(result.items[1].date, null);
    assert.ok(result.items[0].warnings.includes("LOW_CONFIDENCE"));
    assert.ok(result.items[1].warnings.includes("DATE_REQUIRES_REVIEW"));
    assert.ok(result.warnings.includes("ITEM_AMOUNTS_INCOMPLETE"));
    const income = normalizeAiExtraction(modelOutput([
      modelItem({ type: "INCOME", categoryName: "其他" })
    ]), scope, categories);
    assert.equal(income.items[0].categoryId, 41);
  });

  it("removes explicit/labelled total duplicates and warns rather than double-counting ambiguous totals", () => {
    for (const total of [
      modelItem({ kind: "TOTAL", amount: "12.50" }),
      modelItem({ note: "合计", amount: "12.50" })
    ]) {
      const result = normalizeAiExtraction(modelOutput([
        modelItem({ amount: "10" }), modelItem({ amount: "2.50" }), total
      ]), scope, categories);
      assert.equal(result.items.length, 2);
      assert.ok(result.warnings.includes("TOTAL_ROW_REMOVED"));
      assert.ok(!result.warnings.includes("TOTAL_MISMATCH"));
    }
    const ambiguous = normalizeAiExtraction(modelOutput([
      modelItem({ amount: "10" }), modelItem({ amount: "2.50" }), modelItem({ amount: "12.50", note: null })
    ]), scope, categories);
    assert.equal(ambiguous.items[2].amount, null);
    assert.ok(ambiguous.warnings.includes("POSSIBLE_TOTAL_DUPLICATION"));
    assert.ok(ambiguous.warnings.includes("TOTAL_MISMATCH"));
  });

  it("never represents receipt discounts as separate income and keeps real refunds separate", () => {
    const discounted = normalizeAiExtraction(modelOutput([
      modelItem({ amount: "15" }),
      modelItem({ kind: "DISCOUNT", type: "INCOME", amount: "2.50" }),
      modelItem({ type: "INCOME", amount: "1", note: "优惠券" })
    ]), scope, categories);
    assert.equal(discounted.items.length, 1);
    assert.ok(discounted.warnings.includes("DISCOUNT_REQUIRES_REVIEW"));
    assert.ok(discounted.warnings.includes("TOTAL_MISMATCH"));
    const refund = normalizeAiExtraction(modelOutput([
      modelItem(), modelItem({ type: "INCOME", categoryName: "其他", amount: "2", note: "退款" })
    ]), scope, categories);
    assert.equal(refund.items[1].type, "INCOME");
    assert.equal(refund.items[1].categoryId, 41);
    assert.equal(refund.summary.amount, null);
    assert.ok(refund.warnings.includes("MIXED_DIRECTIONS_REVIEW"));
  });

  it("does not relabel USD/HKD/other receipt numbers as CNY, including a foreign total-only receipt", () => {
    for (const currency of ["USD", "HKD", "JPY", "EUR", "GBP"]) {
      for (const kind of ["ITEM", "TOTAL"] as const) {
        const raw = modelOutput([modelItem({ currency, kind })]);
        raw.summary.currency = currency;
        const result = normalizeAiExtraction(raw, scope, categories);
        assert.equal(result.summary.amount, null, currency);
        assert.equal(result.items[0].amount, null, currency);
        assert.ok(result.items[0].warnings.includes("NON_CNY_CURRENCY_REQUIRES_MANUAL_CONVERSION"), currency);
        assert.ok(result.warnings.includes("NON_CNY_CURRENCY_REQUIRES_MANUAL_CONVERSION"), currency);
        assert.equal(result.items[0].categoryId, 31);
        assert.equal(result.items[0].date, "2026-09-07");
        assert.equal("currency" in result.items[0], false);
        assert.equal("currencyConfidence" in result.items[0], false);
        assert.deepEqual(Object.keys(result.summary).sort(), ["amount", "type"]);
      }
    }
  });

  it("requires manual currency review for ambiguous symbols/context even when the numeric amount is clear", () => {
    for (const currencyFields of [
      { currency: null, currencyConfidence: 0 },
      { currency: "CNY", currencyConfidence: 0.79 },
      { currency: "XXX", currencyConfidence: 1 }
    ]) {
      const raw = modelOutput([modelItem({ ...currencyFields, confidence: 0.99, merchantName: "中文商店", note: "¥12.50" })]);
      Object.assign(raw.summary, currencyFields);
      const result = normalizeAiExtraction(raw, scope, categories);
      assert.equal(result.items[0].amount, null);
      assert.equal(result.summary.amount, null);
      assert.ok(result.items[0].warnings.includes("CURRENCY_REQUIRES_REVIEW"));
    }
  });

  it("keeps clearly identified CNY/RMB amounts normal, but does not total mixed or contradictory currencies", () => {
    for (const currency of ["CNY", "RMB"]) {
      const raw = modelOutput([modelItem({ currency, note: "人民币午餐" })]);
      raw.summary.currency = currency;
      const result = normalizeAiExtraction(raw, scope, categories);
      assert.equal(result.items[0].amount, "12.50");
      assert.equal(result.summary.amount, "12.50");
      assert.deepEqual(result.items[0].warnings, []);
      assert.deepEqual(result.warnings, []);
    }
    const mixed = modelOutput([modelItem(), modelItem({ currency: "HKD", amount: "100.00" })]);
    mixed.summary.amount = "112.50";
    const result = normalizeAiExtraction(mixed, scope, categories);
    assert.deepEqual(result.items.map((item) => item.amount), ["12.50", null]);
    assert.equal(result.summary.amount, null, "Even a claimed CNY summary cannot total unsafe rows");
    assert.ok(!result.warnings.includes("TOTAL_MISMATCH"), "Do not compare unlike currency units");

    const contradictory = modelOutput([modelItem()]);
    contradictory.summary.currency = "USD";
    const review = normalizeAiExtraction(contradictory, scope, categories);
    assert.equal(review.summary.amount, null);
    assert.equal(review.items[0].amount, null);
    assert.ok(review.items[0].warnings.includes("CURRENCY_REQUIRES_REVIEW"));
  });

  it("rejects partial receipts, excess fields/items, malformed types, nonfinite confidence and raw transcripts", () => {
    for (const raw of [
      { ...modelOutput(), complete: false },
      { ...modelOutput(), formatted_text: "Original transcript must not be returned" },
      { ...modelOutput(), items: [] },
      { ...modelOutput(), items: Array.from({ length: 51 }, () => modelItem()) },
      modelOutput([modelItem({ confidence: NaN })]), modelOutput([modelItem({ confidence: 1.1 })]),
      { ...modelOutput(), items: [{ ...modelItem(), amount: 12.5 }] },
      { ...modelOutput(), items: [{ ...modelItem(), categoryId: 999 }] },
      { ...modelOutput(), items: [{ ...modelItem(), currency: undefined }] },
      { ...modelOutput(), summary: { ...modelOutput().summary, currency: undefined } },
      modelOutput([modelItem({ currencyConfidence: NaN })]),
      modelOutput([modelItem({ currencyConfidence: 1.1 })]),
      modelOutput([modelItem({ note: "x".repeat(241) })])
    ]) {
      assert.throws(() => normalizeAiExtraction(raw, scope, categories),
        (error: unknown) => error instanceof AiError && error.status === 422);
    }
  });
});
