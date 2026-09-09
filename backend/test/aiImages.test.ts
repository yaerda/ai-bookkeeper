import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { HttpRequest } from "@azure/functions";
import { defaultAiLimits } from "../src/shared/aiConfig.js";
import { AiError } from "../src/shared/aiErrors.js";
import { validateAiImage, type AiImageMime } from "../src/shared/aiImages.js";
import { readAiRequest } from "../src/shared/aiRequest.js";
import { extractionRequest, jpegImage, pngImage, testAiConfig, webpImage } from "./aiTestSupport.js";

function status(code: number) { return (error: unknown) => error instanceof AiError && error.status === code; }

describe("structural image validation without native decoding", () => {
  it("recognizes bounded static PNG, JPEG and WebP containers and exact dimensions", () => {
    for (const [mimeType, bytes] of [
      ["image/png", pngImage()], ["image/jpeg", jpegImage(20, 10)], ["image/webp", webpImage(5, 6)]
    ] as const) {
      const image = validateAiImage({ mimeType, data: bytes.toString("base64") }, { ...defaultAiLimits });
      assert.ok(image.width > 0 && image.height > 0);
      assert.equal(image.mimeType, mimeType);
    }
  });

  it("rejects MIME mismatch, animation, concatenation, malformed chunks, bad CRCs and truncation", () => {
    const corrupt = pngImage();
    corrupt[corrupt.length - 1] ^= 1;
    const highBitMagic = webpImage();
    highBitMagic[0] |= 0x80;
    const inputs: [AiImageMime, Buffer][] = [
      ["image/jpeg", pngImage()], ["image/webp", pngImage()], ["image/png", Buffer.from("<svg></svg>")],
      ["image/png", pngImage(1, 1, true)], ["image/webp", webpImage(1, 1, true)],
      ["image/png", corrupt], ["image/png", pngImage().subarray(0, -1)], ["image/jpeg", jpegImage().subarray(0, -1)],
      ["image/webp", highBitMagic],
      ["image/webp", webpImage().subarray(0, -1)],
      ["image/jpeg", Buffer.concat([jpegImage(), jpegImage()])],
      ["image/png", Buffer.concat([pngImage(), Buffer.from([0])])]
    ];
    for (const [mimeType, bytes] of inputs) {
      assert.throws(() => validateAiImage({ mimeType, data: bytes.toString("base64") }, { ...defaultAiLimits }), status(422));
    }
  });

  it("enforces canonical base64 before decoding, including unused trailing bits", () => {
    for (const data of ["", "https://example.test/image.png", "data:image/png;base64,AAAA", "AAA", "AAA_", "AA A",
      "AA\nA", "AAA===", "AB==", "AAB=", ` ${pngImage().toString("base64")}`]) {
      assert.throws(() => validateAiImage({ mimeType: "image/png", data }, { ...defaultAiLimits }), status(400), data);
    }
  });

  it("bounds decoded bytes and pixel counts, not encoded file size alone", () => {
    const data = pngImage().toString("base64");
    assert.throws(() => validateAiImage({ mimeType: "image/png", data }, {
      ...defaultAiLimits, maxImageBytes: pngImage().length - 1
    }), status(413));
    assert.equal(validateAiImage({ mimeType: "image/png", data }, {
      ...defaultAiLimits, maxImageBytes: pngImage().length
    }).width, 1);
    for (const [mimeType, bytes] of [
      ["image/png", pngImage(4001, 3000)], ["image/jpeg", jpegImage(4001, 3000)],
      ["image/webp", webpImage(4001, 3000)]
    ] as const) {
      assert.throws(() => validateAiImage({ mimeType, data: bytes.toString("base64") }, { ...defaultAiLimits }), status(413));
    }
    assert.throws(() => validateAiImage({ mimeType: "image/png", data: pngImage(0, 1).toString("base64") },
      { ...defaultAiLimits }), status(422));
  });
});

describe("bounded streaming JSON reads", () => {
  function request(chunks: Uint8Array[], headers: Record<string, string> = {}) {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); },
      cancel() { cancelled = true; }
    });
    return {
      request: { headers: new Headers({ "content-type": "application/json", ...headers }), body: stream } as unknown as HttpRequest,
      stream, cancelled: () => cancelled
    };
  }
  const encode = (text: string) => new TextEncoder().encode(text);

  it("reads a valid request without requiring Content-Length", async () => {
    const input = extractionRequest();
    const json = JSON.stringify(input);
    const { request: req } = request([encode(json.slice(0, 10)), encode(json.slice(10))]);
    assert.deepEqual(await readAiRequest(req, testAiConfig()), input);
  });

  it("rejects oversize streams with absent/false lengths before JSON/base64 parsing", async () => {
    const config = testAiConfig({ AI_MAX_IMAGE_BYTES: "1024" });
    for (const headers of [{}, { "content-length": "2" }]) {
      const { request: req, stream } = request([encode(" ".repeat(2000)), encode(" ".repeat(2000))], headers);
      await assert.rejects(readAiRequest(req, config), status(413));
      assert.equal(stream.locked, false);
    }
    const { request: req } = request([], { "content-length": "99999999999999999999" });
    await assert.rejects(readAiRequest(req, config), status(413));
  });

  it("rejects extra fields, malformed dates, non-UTF8, compressed requests and invalid JSON", async () => {
    for (const body of [
      { ...extractionRequest(), endpoint: "https://example.test" },
      { ...extractionRequest(), clientDate: "2026-02-30" },
      { ...extractionRequest(), image: { ...extractionRequest().image, url: "https://example.test" } },
      { ...extractionRequest(), requestId: "self" }
    ]) {
      await assert.rejects(readAiRequest(request([encode(JSON.stringify(body))]).request, testAiConfig()), status(400));
    }
    await assert.rejects(readAiRequest(request([Buffer.from([0xff])]).request, testAiConfig()), status(400));
    await assert.rejects(readAiRequest(request([encode("{")]).request, testAiConfig()), status(400));
    await assert.rejects(readAiRequest(request([], { "content-encoding": "gzip" }).request, testAiConfig()), status(400));
    await assert.rejects(readAiRequest(request([], { "content-type": "text/plain" }).request, testAiConfig()), status(400));
  });

  it("cancels a stalled body and releases its reader at the deadline", async () => {
    let cancelled = false;
    const stream = new ReadableStream<Uint8Array>({ cancel() { cancelled = true; } });
    const req = { headers: new Headers({ "content-type": "application/json" }), body: stream } as unknown as HttpRequest;
    await assert.rejects(readAiRequest(req, { ...testAiConfig(), requestTimeoutMs: 10 }), status(400));
    await new Promise((resolve) => setTimeout(resolve, 0));
    assert.equal(cancelled, true);
    assert.equal(stream.locked, false);
  });
});
