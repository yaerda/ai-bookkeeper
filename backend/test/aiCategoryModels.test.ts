import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HttpRequest } from "@azure/functions";
import {
  aiCategoryCatalogSignature, aiCategoryLimits, aiCategoryMatchRequestSchema, normalizeAiCategoryMatches,
  prepareAiCategoryInput, type AiCategoryProviderInput
} from "../src/shared/aiCategoryModels.js";
import { readAiCategoryRequest } from "../src/shared/aiCategoryRequest.js";
import { AiError } from "../src/shared/aiErrors.js";
import {
  categoryMatchRequest, categoryModelOutput, categoryProviderInput, categoryStreamRequest, syntheticCategoryCatalog
} from "./aiCategoryTestSupport.js";
import { testAiConfig } from "./aiTestSupport.js";

function errorCode(code: string) { return (error: unknown) => error instanceof AiError && error.code === code; }
const encode = (value: unknown) => Buffer.from(JSON.stringify(value), "utf8");

describe("strict source category data contract", () => {
  it("normalizes UUIDs/whitespace and permits the same name only across different types", () => {
    const input = categoryMatchRequest();
    input.requestId = input.requestId.toUpperCase();
    input.sourceCategories[0].name = " \t保险\u3000服务 \n";
    input.sourceCategories[1].name = "保险  服务";
    const output = aiCategoryMatchRequestSchema.parse(input);
    assert.equal(output.requestId, input.requestId.toLowerCase());
    assert.deepEqual(output.sourceCategories.map(({ name }) => name), ["保险 服务", "保险 服务"]);
    assert.deepEqual(output.sourceCategories.map(({ type }) => type), ["EXPENSE", "INCOME"]);
  });

  it("rejects duplicate source IDs and normalized same-type names", () => {
    for (const source of [
      { sourceId: "expense_appliances", name: "different", type: "INCOME" },
      { sourceId: "unique", name: " \t家电\u3000", type: "EXPENSE" }
    ]) {
      assert.equal(aiCategoryMatchRequestSchema.safeParse({
        ...categoryMatchRequest(), sourceCategories: [...categoryMatchRequest().sourceCategories, source]
      }).success, false);
    }
  });

  it("rejects transaction/privacy/provider fields, non-objects, malformed IDs/names and inferred direction", () => {
    const good = categoryMatchRequest();
    for (const field of ["transactions", "rows", "amount", "merchant", "date", "description", "image",
      "notes", "filename", "ledgerId", "accountId", "catalog", "endpoint", "model", "messages", "passcode"]) {
      assert.equal(aiCategoryMatchRequestSchema.safeParse({ ...good, [field]: "must-not-leave" }).success, false, field);
      assert.equal(aiCategoryMatchRequestSchema.safeParse({
        ...good, sourceCategories: [{ ...good.sourceCategories[0], [field]: "must-not-leave" }]
      }).success, false, field);
    }
    for (const value of [null, [], "", { sourceCategories: good.sourceCategories },
      { ...good, requestId: "not-a-uuid" }, { ...good, sourceCategories: [] }]) {
      assert.equal(aiCategoryMatchRequestSchema.safeParse(value).success, false);
    }
    for (const source of [
      { sourceId: "" }, { sourceId: "x".repeat(65) }, { sourceId: "中文" }, { sourceId: "with space" },
      { sourceId: "../file" }, { sourceId: "has\nnewline" }, { sourceId: 1 },
      { name: "" }, { name: " \t\n " }, { name: "x".repeat(101) }, { name: "\u0000" }, { name: "\ud800" }, { name: null },
      { type: "income" }, { type: "MIXED" }, { type: "TRANSFER" }, { type: null }
    ]) {
      assert.equal(aiCategoryMatchRequestSchema.safeParse({
        ...good, sourceCategories: [{ ...good.sourceCategories[0], ...source }]
      }).success, false, JSON.stringify(source));
    }
  });

  it("accepts exactly 100 bounded sources with opaque ASCII IDs, never a truncated first hundred", () => {
    const sourceCategories = Array.from({ length: 100 }, (_, index) => ({
      sourceId: `s_${index}`.padEnd(64, "-"), name: `${index}`.padEnd(100, "类"), type: "EXPENSE"
    }));
    assert.equal(aiCategoryMatchRequestSchema.parse({ ...categoryMatchRequest(), sourceCategories }).sourceCategories.length, 100);
    assert.equal(aiCategoryMatchRequestSchema.safeParse({
      ...categoryMatchRequest(), sourceCategories: [...sourceCategories, { sourceId: "last", name: "last", type: "EXPENSE" }]
    }).success, false);
  });
});

describe("bounded UTF-8 category request streaming", () => {
  it("accepts fragmented UTF-8 and a body at exactly 64 KiB", async () => {
    const bytes = encode(categoryMatchRequest());
    const firstChineseByte = bytes.indexOf(Buffer.from("家"));
    const fragments = [bytes.subarray(0, firstChineseByte + 1), bytes.subarray(firstChineseByte + 1)];
    const fragmented = categoryStreamRequest(fragments, { "content-type": 'application/json; charset="UTF-8"', "content-encoding": "identity" });
    assert.deepEqual(await readAiCategoryRequest(fragmented.request, testAiConfig()), categoryMatchRequest());
    assert.equal(fragmented.body.locked, false);
    const padded = Buffer.concat([bytes, Buffer.alloc(aiCategoryLimits.maxRequestBytes - bytes.length, 32)]);
    assert.deepEqual(await readAiCategoryRequest(categoryStreamRequest([padded], {
      "content-length": String(padded.length)
    }).request, testAiConfig()), categoryMatchRequest());
  });

  it("cancels oversized streams even with absent/dishonest Content-Length", async () => {
    for (const headers of [{}, { "content-length": "1" }]) {
      const stream = categoryStreamRequest([Buffer.alloc(65536, 32), Buffer.from("x")], headers);
      await assert.rejects(readAiCategoryRequest(stream.request, testAiConfig()), errorCode("request_too_large"));
      assert.equal(stream.cancelled(), true);
      assert.equal(stream.body.locked, false);
    }
    const advertised = categoryStreamRequest([encode(categoryMatchRequest())], { "content-length": "65537" });
    await assert.rejects(readAiCategoryRequest(advertised.request, testAiConfig()), errorCode("request_too_large"));
    assert.equal(advertised.reads(), 0);
    assert.equal(advertised.cancelled(), true);
  });

  it("rejects unknown properties, invalid JSON/UTF-8, content types, encodings and lengths", async () => {
    for (const bytes of [Buffer.from([0xff]), Buffer.from([0xc0, 0xaf]), Buffer.from("{"), Buffer.from("null"),
      Buffer.from(""), encode({ ...categoryMatchRequest(), rows: [] }),
      encode({ ...categoryMatchRequest(), sourceCategories: [{ ...categoryMatchRequest().sourceCategories[0], name: "\ud800" }] })]) {
      await assert.rejects(readAiCategoryRequest(categoryStreamRequest([bytes]).request, testAiConfig()), errorCode("invalid_request"));
    }
    for (const headers of [
      { "content-type": "" }, { "content-type": "text/plain" }, { "content-type": "application/json; charset=utf-16" },
      { "content-type": "application/json; charset=utf-8; boundary=unknown" },
      { "content-encoding": "gzip" }, { "content-encoding": "br" }, { "content-encoding": "identity,gzip" },
      { "content-length": "-1" }, { "content-length": "1.5" }, { "content-length": "1,2" }, { "content-length": "1e3" }
    ]) {
      const stream = categoryStreamRequest([encode(categoryMatchRequest())], headers);
      await assert.rejects(readAiCategoryRequest(stream.request, testAiConfig()), errorCode("invalid_request"));
      assert.equal(stream.reads(), 0);
      assert.equal(stream.cancelled(), true);
    }
    await assert.rejects(readAiCategoryRequest(categoryStreamRequest([encode(categoryMatchRequest())], {
      "content-length": "1"
    }).request, testAiConfig()), errorCode("invalid_request"));
    await assert.rejects(readAiCategoryRequest({
      headers: new Headers({ "content-type": "application/json" }), body: null
    } as unknown as HttpRequest, testAiConfig()), errorCode("invalid_request"));
  });

  it("cancels and releases a stalled body at the existing configured deadline", async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
    const request = { headers: new Headers({ "content-type": "application/json" }), body } as unknown as HttpRequest;
    await assert.rejects(readAiCategoryRequest(request, { ...testAiConfig(), requestTimeoutMs: 10 }), errorCode("request_timeout"));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(cancelled, true);
    assert.equal(body.locked, false);
  });
});

describe("full bounded model category data and exact typed matches", () => {
  it("projects only category IDs/names/types/isSystem and source IDs/names/types", () => {
    const input = categoryProviderInput();
    const prepared = prepareAiCategoryInput(
      input.sourceCategories.map((source) => ({ ...source, amount: "private", ledgerId: "must-not-leave" })),
      syntheticCategoryCatalog.map((category) => ({ ...category, merchant: "must-not-leave" }))
    );
    assert.deepEqual(prepared.catalog, syntheticCategoryCatalog.map(({ id, name, type, isSystem }) => ({ id, name, type, isSystem })));
    assert.deepEqual(prepared.sourceCategories, input.sourceCategories);
    assert.doesNotMatch(JSON.stringify(prepared), /private|must-not-leave|icon|color|sortOrder|merchant|ledgerId/);
  });

  it("admits a full 500-category catalog, but fails explicitly on 501 or more than 64 KiB of data", () => {
    const sources = Array.from({ length: 100 }, (_, index) => ({
      sourceId: `source_${index}`, name: `source ${index}`, type: "EXPENSE" as const
    }));
    const catalog = Array.from({ length: 500 }, (_, index) => ({
      id: index + 1, name: `category ${index}`, type: "EXPENSE" as const, isSystem: false
    }));
    assert.equal(prepareAiCategoryInput(sources, catalog).catalog.length, 500);
    assert.throws(() => prepareAiCategoryInput(sources, [...catalog, { ...catalog[0], id: 501 }]),
      errorCode("category_limit_exceeded"));
    let remaining = aiCategoryLimits.maxModelDataBytes - Buffer.byteLength(JSON.stringify({ sourceCategories: sources, catalog }));
    for (const category of catalog) {
      const padding = Math.min(remaining, 100 - category.name.length);
      category.name += "x".repeat(padding);
      remaining -= padding;
    }
    assert.equal(remaining, 0);
    assert.equal(Buffer.byteLength(JSON.stringify(prepareAiCategoryInput(sources, catalog))), 65536);
    catalog.at(-1)!.name += "x";
    assert.throws(() => prepareAiCategoryInput(sources, catalog), errorCode("category_payload_too_large"));
    assert.throws(() => prepareAiCategoryInput(sources, catalog.map((category) => ({
      ...category, name: "类".repeat(100)
    }))), errorCode("category_payload_too_large"));
  });

  it("fails closed for invalid canonical IDs/types and hashes semantics, not UI metadata/order", () => {
    const input = categoryProviderInput();
    for (const catalog of [[], [input.catalog[0], input.catalog[0]], [{ ...input.catalog[0], id: 0 }],
      [{ ...input.catalog[0], id: Number.MAX_SAFE_INTEGER + 1 }], [{ ...input.catalog[0], type: "TRANSFER" }]]) {
      assert.throws(() => prepareAiCategoryInput(input.sourceCategories, catalog as AiCategoryProviderInput["catalog"]),
        errorCode("ai_unavailable"));
    }
    const changedMetadata = syntheticCategoryCatalog.map((category) => ({ ...category, icon: "new", sortOrder: 0 })).reverse();
    assert.equal(aiCategoryCatalogSignature(input.catalog), aiCategoryCatalogSignature(changedMetadata));
    for (const change of [{ name: "changed" }, { id: 99 }, { type: "INCOME" as const }, { isSystem: false }]) {
      assert.notEqual(aiCategoryCatalogSignature(input.catalog), aiCategoryCatalogSignature([
        { ...input.catalog[0], ...change }, ...input.catalog.slice(1)
      ]));
    }
  });

  it("selects only same-type IDs, preserves null, clears confidence below 0.8 and orders by request", () => {
    const input = categoryProviderInput();
    assert.deepEqual(normalizeAiCategoryMatches(categoryModelOutput(), input), categoryModelOutput());
    const matches = categoryModelOutput().matches;
    matches[0].confidence = 0.799999;
    matches[1].confidence = 0.8;
    assert.deepEqual(normalizeAiCategoryMatches({ matches: [...matches].reverse() }, input), {
      matches: [{ ...matches[0], categoryId: null }, matches[1]]
    });
    for (const confidence of [0, 0.8, 1]) {
      assert.equal(normalizeAiCategoryMatches({ matches: [{ ...matches[0], categoryId: null, confidence }, matches[1]] }, input)
        .matches[0].categoryId, null);
    }
  });

  it("rejects fabricated/wrong-type IDs even at low confidence, omissions/duplicates/extras and invalid confidence", () => {
    const input = categoryProviderInput();
    const matches = categoryModelOutput().matches;
    for (const invalid of [
      { sourceId: "unknown" }, { categoryId: 999 }, { categoryId: 22 }, { categoryId: 0 },
      { categoryId: -1 }, { categoryId: 1.5 }, { categoryId: "12" }, { categoryId: Number.MAX_SAFE_INTEGER + 1 },
      { categoryId: 999, confidence: 0.1 }, { categoryId: 22, confidence: 0.1 },
      { confidence: NaN }, { confidence: Infinity }, { confidence: -0.01 }, { confidence: 1.01 },
      { confidence: "0.9" }, { confidence: null }, { confidence: undefined },
      { type: "INCOME" }, { categoryName: "invented" }, { reasoning: "private text" }
    ]) {
      assert.throws(() => normalizeAiCategoryMatches({ matches: [{ ...matches[0], ...invalid }, matches[1]] }, input),
        errorCode("category_matching_unreadable"), JSON.stringify(invalid));
    }
    for (const value of [
      { matches: [] }, { matches: [matches[0]] }, { matches: [...matches, matches[0]] },
      { matches: [matches[0], matches[0]] }, { matches: [{ ...matches[0], sourceId: "unknown" }, matches[1]] },
      { matches, complete: false }, { matches, ledgerId: "must-not-leave" }, {}, null
    ]) {
      assert.throws(() => normalizeAiCategoryMatches(value, input), errorCode("category_matching_unreadable"));
    }
  });
});
