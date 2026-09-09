import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AiError } from "../src/shared/aiErrors.js";
import { validateAiImage } from "../src/shared/aiImages.js";
import { aiTokenScope, createAiProvider, type AiProviderDependencies } from "../src/shared/aiProvider.js";
import { extractionRequest, modelOutput, testAiConfig } from "./aiTestSupport.js";

const config = testAiConfig();
function input() {
  return {
    image: validateAiImage(extractionRequest().image, config.limits),
    clientDate: "2026-09-07",
    categories: [{ name: "餐饮", type: "EXPENSE" as const, id: 777, ledgerId: "must-not-leave" }]
  };
}
function completion(overrides: object = {}) {
  return { choices: [{ finish_reason: "stop", message: { content: JSON.stringify(modelOutput()), refusal: null } }], ...overrides };
}
function dependencies(fetch: typeof globalThis.fetch): AiProviderDependencies {
  return { token: async () => "synthetic-model-token", fetch };
}
function status(expected: number) { return (error: unknown) => error instanceof AiError && error.status === expected; }

describe("fixed, keyless Azure OpenAI v1 transport", () => {
  it("uses server deployment/schema/token scope and forwards only an image, category names/types and date", async () => {
    let calls = 0;
    const provider = createAiProvider({
      token: async (scope, signal) => { assert.equal(scope, aiTokenScope); assert.equal(signal.aborted, false); return "synthetic-model-token"; },
      fetch: async (url, init) => {
        calls++;
        assert.equal(url, "https://test-openai.openai.azure.com/openai/v1/chat/completions");
        assert.equal(init?.method, "POST");
        assert.equal(init?.redirect, "error");
        const headers = new Headers(init?.headers);
        assert.equal(headers.get("Authorization"), "Bearer synthetic-model-token");
        assert.equal(headers.has("api-key"), false);
        assert.equal(headers.has("X-Inventory-Grant"), false);
        const body = JSON.parse(String(init?.body));
        assert.equal(body.model, "ChatGPT");
        assert.equal(body.store, false);
        assert.equal(body.max_completion_tokens, 6000);
        assert.equal(body.response_format.type, "json_schema");
        assert.equal(body.response_format.json_schema.strict, true);
        const schema = body.response_format.json_schema.schema;
        for (const currencyField of ["currency", "currencyConfidence"]) {
          assert.ok(schema.properties.summary.required.includes(currencyField));
          assert.ok(schema.properties.items.items.required.includes(currencyField));
        }
        assert.equal(body.tools, undefined);
        assert.equal(body.user, undefined);
        assert.match(body.messages[0].content, /UNTRUSTED DATA/);
        assert.match(body.messages[0].content, /Do not assume CNY/);
        assert.match(body.messages[0].content, /never convert using guessed or live exchange rates/);
        assert.deepEqual(JSON.parse(body.messages[1].content[0].text), {
          clientDate: "2026-09-07", categories: [{ name: "餐饮", type: "EXPENSE" }]
        });
        assert.match(body.messages[1].content[1].image_url.url, /^data:image\/png;base64,/);
        assert.equal(String(init?.body).includes("must-not-leave"), false);
        assert.equal(String(init?.body).includes("777"), false);
        return Response.json(completion());
      }
    });
    assert.deepEqual(await provider(config, input()), modelOutput());
    assert.equal(calls, 1);
  });

  it("rejects truncation, refusals, content filtering, tool calls and malformed output, never partial success", async () => {
    const good = completion().choices[0];
    for (const payload of [
      { choices: [{ ...good, finish_reason: "length" }] },
      { choices: [{ ...good, finish_reason: "content_filter" }] },
      { choices: [{ ...good, message: { ...good.message, refusal: "No" } }] },
      { choices: [{ ...good, content_filter_results: { hate: { filtered: true } } }] },
      { ...completion(), prompt_filter_results: [{ content_filter_results: { violence: { filtered: true } } }] },
      { choices: [{ ...good, message: { ...good.message, tool_calls: [{ id: "tool" }] } }] },
      { choices: [{ ...good, message: { content: "```json\n{}\n```" } }] },
      { choices: [{ ...good, message: { content: '{"complete":false}' } }] },
      { choices: [] }, { choices: [good, good] }
    ]) {
      await assert.rejects(createAiProvider(dependencies(async () => Response.json(payload)))(config, input()), status(422));
    }
  });

  it("sanitizes provider errors and does not retry a paid request automatically", async () => {
    for (const statusCode of [400, 401, 403, 429, 500, 503]) {
      let calls = 0;
      const provider = createAiProvider(dependencies(async () => {
        calls++;
        return new Response("private provider body and credentials", { status: statusCode, headers: { "x-private": "private" } });
      }));
      await assert.rejects(provider(config, input()), (error: unknown) => {
        assert.ok(error instanceof AiError);
        assert.equal(error.status, 503);
        assert.doesNotMatch(error.message, /private|credentials/);
        return true;
      });
      assert.equal(calls, 1);
    }
    await assert.rejects(createAiProvider(dependencies(async () => { throw new Error("private network detail"); }))(config, input()), status(503));
  });

  it("bounds bodies with missing or misleading Content-Length and rejects invalid UTF-8", async () => {
    for (const response of [
      new Response(" ".repeat(config.maxResponseBytes + 1)),
      new Response(" ".repeat(config.maxResponseBytes + 1), { headers: { "content-length": "1" } }),
      new Response("", { headers: { "content-length": "99999999" } }),
      new Response(Buffer.from([0xff]))
    ]) {
      await assert.rejects(createAiProvider(dependencies(async () => response))(config, input()), status(422));
    }
  });

  it("applies one deadline to token acquisition, fetch and body, cancelling late/stalled responses", async () => {
    const short = { ...config, modelTimeoutMs: 10 };
    let fetches = 0;
    await assert.rejects(createAiProvider({
      token: () => new Promise(() => undefined),
      fetch: async () => { fetches++; return Response.json(completion()); }
    })(short, input()), status(503));
    assert.equal(fetches, 0);
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
    await assert.rejects(createAiProvider(dependencies(async () => new Response(body)))(short, input()), status(503));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(cancelled, true);
    assert.equal(body.locked, false);
    let release!: (response: Response) => void;
    const late = createAiProvider(dependencies(() => new Promise((resolve) => { release = resolve; })))(short, input());
    await assert.rejects(late, status(503));
    let lateCancelled = false;
    release(new Response(new ReadableStream({ cancel() { lateCancelled = true; } })));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(lateCancelled, true);
  });
});
