import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { ReadableStream } from "node:stream/web";
import { setImmediate as nextTurn } from "node:timers/promises";
import { describe, it } from "node:test";
import azureFunctions, {
  type HttpFunctionOptions,
  type HttpResponseInit,
  type InvocationContext,
  type SetupOptions
} from "@azure/functions";
import {
  AppUpdateError,
  appUpdateLimits,
  createAppUpdatesService,
  isAppUpdateTag,
  type AppUpdatesDependencies
} from "../src/shared/appUpdates.js";

const { HttpRequest, HttpResponse, app } = azureFunctions;
const registrations: Array<{ name: string; options: HttpFunctionOptions }> = [];
const setupCalls: SetupOptions[] = [];
const registrationOrder: string[] = [];
const originalHttp = app.http;
const originalSetup = Object.getOwnPropertyDescriptor(app, "setup")!;
app.http = (name, options) => {
  registrationOrder.push(name);
  registrations.push({ name, options });
};
Object.defineProperty(app, "setup", {
  configurable: true,
  value: (options: SetupOptions) => {
    registrationOrder.push("setup");
    setupCalls.push(options);
  }
});
const endpoints = await import("../src/functions/appUpdates.js").finally(() => {
  app.http = originalHttp;
  Object.defineProperty(app, "setup", originalSetup);
});
const { appUpdatesLatest, appUpdatesApk } = endpoints;

const tag = "v1.0.7";
const repo = "https://github.com/yaerda/ai-bookkeeper";
const api = "https://api.github.com/repos/yaerda/ai-bookkeeper/releases";
const bytes = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, ...Array.from({ length: 28 }, (_, i) => i)]);
const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const downloadUrl = (version = tag, name = "ai-bookkeeper-latest.apk") =>
  `${repo}/releases/download/${version}/${name}`;

function asset(name = "ai-bookkeeper-latest.apk", version = tag) {
  return {
    name,
    browser_download_url: downloadUrl(version, name),
    size: bytes.length,
    digest,
    state: "uploaded",
    uploader: { token: "never-return-this" },
    url: "https://api.github.com/private-internal-reference"
  };
}

function release(version = tag) {
  return {
    tag_name: version,
    html_url: `${repo}/releases/tag/${version}`,
    body: "Official release notes",
    published_at: "2026-09-01T08:00:00Z",
    draft: false,
    prerelease: false,
    assets: [asset("ai-bookkeeper-latest.apk", version)],
    author: { login: "do-not-return-author" },
    tarball_url: "do-not-return-unselected-links"
  };
}

function json(value: unknown) {
  const body = JSON.stringify(value);
  return new Response(body, {
    headers: { "Content-Type": "application/json", "Content-Length": String(Buffer.byteLength(body)) }
  });
}

function apkHeaders(length = bytes.length): Record<string, string> {
  return {
    "Content-Type": "application/octet-stream",
    "Content-Length": String(length),
    "Set-Cookie": "do-not-forward-cookies=1",
    "X-Upstream-Secret": "do-not-forward-headers"
  };
}

function binary(chunks = [bytes.subarray(0, 4), bytes.subarray(4, 16), bytes.subarray(16)]) {
  let reads = 0;
  let cancellations = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[reads++];
      if (chunk) controller.enqueue(chunk);
      else controller.close();
    },
    cancel() { cancellations++; }
  }, { highWaterMark: 0 });
  return { body, reads: () => reads, cancellations: () => cancellations };
}

function request(method = "GET", version: string | undefined = tag) {
  return new HttpRequest({
    method,
    url: "https://untrusted-client-host.test/api/app-updates/ignored/apk?url=http://127.0.0.1/private",
    params: version === undefined ? {} : { tag: version },
    headers: {
      Authorization: "Bearer do-not-forward",
      Cookie: "session=do-not-forward",
      Range: "bytes=0-1",
      "If-None-Match": "do-not-forward"
    }
  });
}

type Fetcher = NonNullable<AppUpdatesDependencies["fetch"]>;
function fixture(
  respond: (url: string, init: RequestInit) => Response | Promise<Response> = (url, init) =>
    url.startsWith(api) ? json(release()) : new Response(init.method === "HEAD" ? null : bytes, {
      headers: apkHeaders()
    }),
  overrides: Omit<AppUpdatesDependencies, "fetch"> = {}
) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const logs: unknown[][] = [];
  const fetch: Fetcher = async (url, init) => {
    calls.push({ url, init });
    return respond(url, init);
  };
  const updates = createAppUpdatesService({ fetch, ...overrides });
  const dependencies = { updates };
  const context = {
    warn: (...args: unknown[]) => { logs.push(args); },
    error: (...args: unknown[]) => { logs.push(args); }
  } as unknown as InvocationContext;
  return { calls, logs, updates, dependencies, context };
}

function status(response: HttpResponseInit, expected: number) {
  assert.equal(response.status, expected);
  if (expected >= 400) {
    assert.equal(new Headers(response.headers).get("cache-control"), "no-store");
    assert.equal(response.body, undefined);
  }
}

async function collectFailed(response: HttpResponseInit) {
  const chunks: Uint8Array[] = [];
  const reader = new HttpResponse(response).body!.getReader();
  let failure: unknown;
  try {
    for (;;) {
      const result = await reader.read();
      if (result.done) break;
      chunks.push(result.value);
    }
  } catch (error) {
    failure = error;
  } finally {
    reader.releaseLock();
  }
  assert.ok(failure instanceof AppUpdateError, "A corrupt stream must error, not close successfully");
  assert.ok(Buffer.concat(chunks).length < Number(new Headers(response.headers).get("content-length")));
  return failure;
}

describe("public app update routes", () => {
  it("enables real Functions streaming at startup and registers only the contracted public methods", () => {
    assert.deepEqual(setupCalls, [{ enableHttpStream: true }]);
    assert.equal(registrationOrder[0], "setup");
    assert.deepEqual(registrations.map(({ name, options }) => ({
      name, route: options.route, methods: options.methods, authLevel: options.authLevel
    })), [
      { name: "appUpdatesLatest", route: "app-updates/latest", methods: ["GET"], authLevel: "anonymous" },
      { name: "appUpdatesApk", route: "app-updates/{tag}/apk", methods: ["GET", "HEAD"], authLevel: "anonymous" }
    ]);
    assert.equal(registrations[0].options.handler, appUpdatesLatest);
    assert.equal(registrations[1].options.handler, appUpdatesApk);
  });

  it("returns only GitHub-compatible public metadata, preferring the latest APK without rewriting its URL", async () => {
    const input = release();
    input.assets.unshift(asset("ai-bookkeeper-1.0.7-release.apk"));
    input.assets[1].digest = `sha256:${digest.slice(7).toUpperCase()}`;
    const f = fixture(() => json(input));
    const response = await appUpdatesLatest(request(), f.context, f.dependencies);
    status(response, 200);
    assert.equal(new Headers(response.headers).get("cache-control"), "public, max-age=300");
    assert.deepEqual(response.jsonBody, {
      tag_name: tag,
      html_url: `${repo}/releases/tag/${tag}`,
      body: input.body,
      published_at: input.published_at,
      assets: [{
        name: "ai-bookkeeper-latest.apk",
        browser_download_url: downloadUrl(),
        size: bytes.length,
        digest: input.assets[1].digest
      }]
    });
    assert.equal(f.calls[0].url, `${api}/latest`);
    assert.ok(Object.isFrozen(response.jsonBody));
    assert.ok(Object.isFrozen(response.jsonBody.assets[0]));
    assert.equal(f.logs.length, 0);
    for (const { init } of f.calls) {
      const headers = new Headers(init.headers);
      for (const name of ["authorization", "cookie", "range", "if-none-match"]) {
        assert.equal(headers.get(name), null);
      }
      assert.equal(init.redirect, "manual");
      assert.equal(init.credentials, "omit");
      assert.ok(init.signal);
    }
  });

  it("uses a versioned or other release APK, omits an absent digest, and never chooses debug APKs", async () => {
    for (const name of ["ai-bookkeeper-1.0.7-release.apk", "app-release.apk"]) {
      const input = release();
      input.assets = [asset("app-debug.apk"), asset(name)];
      (input.assets[1] as { digest?: string | null }).digest = null;
      (input as { body: string | null }).body = null;
      const f = fixture(() => json(input));
      const response = await appUpdatesLatest(request(), f.context, f.dependencies);
      status(response, 200);
      assert.equal(response.jsonBody.assets[0].name, name);
      assert.equal(response.jsonBody.body, null);
      assert.equal("digest" in response.jsonBody.assets[0], false);
    }
    for (const assets of [
      [], [asset("app-debug.apk")], [asset("app-unsigned-release.apk")],
      [{ ...asset(), state: "open" }]
    ]) {
      const f = fixture(() => json({ ...release(), assets }));
      status(await appUpdatesLatest(request(), f.context, f.dependencies), 404);
    }
  });

  it("rejects invalid tags before contacting GitHub, including HEAD requests", async () => {
    for (const value of ["1.0", "v1.0.7", "v1.2.3.4", "12345.67890", "v0.0"]) {
      assert.equal(isAppUpdateTag(value), true, value);
    }
    for (const value of [
      "", "v1", "1", "V1.0", "v1.2.3.4.5", "v1.0-beta", "latest", "../v1.0",
      "v1.0\n", "v1.0\r", " v1.0", "v1.0 ", "v1%2e0", "v1.0/../latest",
      "v1.0?url=http://127.0.0.1", `v${"1".repeat(32)}.0`
    ]) {
      assert.equal(isAppUpdateTag(value), false, JSON.stringify(value));
      for (const method of ["GET", "HEAD"]) {
        const f = fixture();
        const response = await appUpdatesApk(request(method, value), f.context, f.dependencies);
        status(response, 400);
        assert.equal(f.calls.length, 0);
        if (method === "HEAD") assert.equal(response.jsonBody, undefined);
      }
    }
    const f = fixture();
    const missing = new HttpRequest({ method: "GET", url: "https://app.test/api/app-updates/apk" });
    status(await appUpdatesApk(missing, f.context, f.dependencies), 400);
    assert.equal(f.calls.length, 0);
  });

  it("does not accept unregistered methods or disclose unexpected failures", async () => {
    const f = fixture();
    status(await appUpdatesLatest(request("POST"), f.context, f.dependencies), 405);
    const apk = await appUpdatesApk(request("POST"), f.context, f.dependencies);
    status(apk, 405);
    assert.equal(new Headers(apk.headers).get("allow"), "GET, HEAD");
    assert.equal(f.calls.length, 0);
    const response = await appUpdatesLatest(request(), f.context, {
      updates: { ...f.updates, latest: async () => { throw new Error("signed-url-or-secret"); } }
    });
    status(response, 500);
    assert.ok(!JSON.stringify([response, f.logs]).includes("signed-url-or-secret"));
  });

  it("pins downloads to the requested tag, independently of the latest metadata cache", async () => {
    const older = "v1.0.6";
    const f = fixture((url, init) => {
      if (url === `${api}/latest`) return json(release());
      if (url === `${api}/tags/${older}`) return json(release(older));
      assert.equal(url, downloadUrl(older));
      assert.equal(init.method, "HEAD");
      return new Response(null, { headers: apkHeaders() });
    });
    await f.updates.latest();
    const response = await appUpdatesApk(request("HEAD", older), f.context, f.dependencies);
    status(response, 200);
    assert.deepEqual(f.calls.map((call) => call.url), [
      `${api}/latest`, `${api}/tags/${older}`, downloadUrl(older)
    ]);
    const mismatch = fixture(() => json(release()));
    status(await appUpdatesApk(request("HEAD", older), mismatch.context, mismatch.dependencies), 502);
    assert.equal(mismatch.calls.length, 1);
  });
});

describe("release metadata validation and bounded caching", () => {
  it("excludes draft and prerelease releases for latest and pinned requests", async () => {
    for (const flag of ["draft", "prerelease"]) {
      for (const pinned of [false, true]) {
        const f = fixture(() => json({ ...release(), [flag]: true }));
        status(await (pinned
          ? appUpdatesApk(request("HEAD"), f.context, f.dependencies)
          : appUpdatesLatest(request(), f.context, f.dependencies)), 404);
        assert.equal(f.calls.length, 1);
      }
    }
  });

  it("rejects unsafe official URLs, malformed metadata, sizes, and digests", async () => {
    const wrongAssets = [
      ...[
        "http://github.com/yaerda/ai-bookkeeper/releases/download/v1.0.7/ai-bookkeeper-latest.apk",
        "https://github.com/other/ai-bookkeeper/releases/download/v1.0.7/ai-bookkeeper-latest.apk",
        "https://github.com/yaerda/other/releases/download/v1.0.7/ai-bookkeeper-latest.apk",
        "https://github.com/yaerda/ai-bookkeeper/releases/download/v1.0.6/ai-bookkeeper-latest.apk",
        "https://github.com@evil.test/yaerda/ai-bookkeeper/releases/download/v1.0.7/ai-bookkeeper-latest.apk",
        "https://release-assets.githubusercontent.com/anything.apk",
        "https://127.0.0.1/private.apk",
        `${downloadUrl()}?token=do-not-return`,
        `${downloadUrl()}#fragment`,
        `${downloadUrl()}\n`
      ].map((browser_download_url) => ({ ...asset(), browser_download_url })),
      ...[0, -1, 1.5, appUpdateLimits.apkBytes + 1, Number.MAX_SAFE_INTEGER, "32", null]
        .map((size) => ({ ...asset(), size })),
      ...["sha256:abc", digest + "\n", digest + "0", "sha512:" + "a".repeat(64), 42]
        .map((digest) => ({ ...asset(), digest })),
      ...['app"evil-release.apk', "../app-release.apk", "app\\foo-release.apk", "app\t-release.apk"]
        .map((name) => ({ ...asset(name) }))
    ];
    const wrongReleases = [
      { ...release(), html_url: "https://evil.test/release" },
      { ...release(), tag_name: "v1.0-beta" },
      { ...release(), published_at: "not-a-date" },
      { ...release(), draft: undefined },
      { ...release(), prerelease: "false" },
      { ...release(), assets: null },
      ...wrongAssets.map((asset) => ({ ...release(), assets: [asset] }))
    ];
    for (const input of wrongReleases) {
      const f = fixture(() => json(input));
      const response = await appUpdatesLatest(request(), f.context, f.dependencies);
      status(response, 502);
      assert.equal(f.calls.length, 1);
      assert.ok(!JSON.stringify([response, f.logs]).includes("do-not-return"));
    }
    const max = fixture(() => json({ ...release(), assets: [{ ...asset(), size: appUpdateLimits.apkBytes }] }));
    status(await appUpdatesLatest(request(), max.context, max.dependencies), 200);
  });

  it("bounds metadata bytes and rejects bad JSON, HTML, redirects, and length mismatches", async () => {
    const responses = [
      () => new Response("{}", { headers: { "Content-Type": "text/html" } }),
      () => new Response("{", { headers: { "Content-Type": "application/json" } }),
      () => new Response(Uint8Array.from([0xff]), { headers: { "Content-Type": "application/json" } }),
      () => new Response("{}", {
        headers: { "Content-Type": "application/json", "Content-Length": "1" }
      }),
      () => new Response("{}", {
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(appUpdateLimits.metadataBytes + 1)
        }
      }),
      () => new Response("x".repeat(appUpdateLimits.metadataBytes + 1), {
        headers: { "Content-Type": "application/json" }
      }),
      () => new Response(null, { status: 302, headers: { Location: "https://evil.test/metadata" } })
    ];
    for (const make of responses) {
      const f = fixture(make);
      status(await appUpdatesLatest(request(), f.context, f.dependencies), 502);
      assert.equal(f.calls.length, 1);
    }
  });

  it("coalesces latest fetches, caches only sanitized metadata, and expires it after five minutes", async () => {
    let now = 1000;
    let resolve!: (value: Response) => void;
    const f = fixture(() => new Promise<Response>((done) => { resolve = done; }), { now: () => now });
    const requests = Array.from({ length: 20 }, () => f.updates.latest());
    assert.equal(f.calls.length, 1);
    resolve(json(release()));
    const values = await Promise.all(requests);
    assert.ok(values.every((value) => value === values[0]));
    assert.equal(await f.updates.latest(), values[0]);
    now += appUpdateLimits.latestTtlMs - 1;
    await f.updates.latest();
    assert.equal(f.calls.length, 1);
    now++;
    const refreshed = f.updates.latest();
    assert.equal(f.calls.length, 2);
    resolve(json(release("v1.0.8")));
    assert.equal((await refreshed).tag_name, "v1.0.8");
  });

  it("keeps per-tag metadata longer but never caches APK bytes or signed redirect URLs", async () => {
    let now = 0;
    const f = fixture(undefined, { now: () => now });
    await f.updates.latest();
    await f.updates.apk(tag, "HEAD");
    now = appUpdateLimits.latestTtlMs;
    await f.updates.latest();
    await f.updates.apk(tag, "HEAD");
    assert.equal(f.calls.filter((call) => call.url === `${api}/latest`).length, 2);
    assert.equal(f.calls.filter((call) => call.url === `${api}/tags/${tag}`).length, 1);
    assert.equal(f.calls.filter((call) => call.url === downloadUrl()).length, 2);
    now = appUpdateLimits.tagTtlMs;
    await f.updates.apk(tag, "HEAD");
    assert.equal(f.calls.filter((call) => call.url === `${api}/tags/${tag}`).length, 2);
  });

  it("coalesces metadata for the same pinned tag without sharing a download body between callers", async () => {
    let resolve!: (value: Response) => void;
    const f = fixture((url) => url.startsWith(api)
      ? new Promise<Response>((done) => { resolve = done; })
      : new Response(bytes, { headers: apkHeaders() }));
    const first = f.updates.apk(tag, "GET");
    const second = f.updates.apk(tag, "GET");
    assert.equal(f.calls.length, 1);
    resolve(json(release()));
    const downloads = await Promise.all([first, second]);
    assert.equal(f.calls.filter((call) => call.url.startsWith(api)).length, 1);
    assert.equal(f.calls.filter((call) => call.url === downloadUrl()).length, 2);
    assert.notEqual(downloads[0].body, downloads[1].body);
    await Promise.all(downloads.map((download) => download.body!.cancel()));
  });

  it("bounds the cache with LRU eviction and bounds distinct in-flight metadata requests", async () => {
    const f = fixture((url) => {
      if (url.startsWith(`${api}/tags/`)) return json(release(url.slice(`${api}/tags/`.length)));
      return new Response(null, { headers: apkHeaders() });
    });
    for (let i = 0; i <= appUpdateLimits.cacheEntries; i++) {
      await f.updates.apk(`v1.${i}`, "HEAD");
    }
    const count = () => f.calls.filter((call) => call.url.startsWith(api)).length;
    assert.equal(count(), appUpdateLimits.cacheEntries + 1);
    await f.updates.apk("v1.1", "HEAD");
    assert.equal(count(), appUpdateLimits.cacheEntries + 1);
    await f.updates.apk("v1.0", "HEAD");
    assert.equal(count(), appUpdateLimits.cacheEntries + 2);

    const resolvers: Array<(value: Response) => void> = [];
    const busy = fixture(() => new Promise<Response>((resolve) => { resolvers.push(resolve); }));
    const pending = Array.from({ length: appUpdateLimits.pendingMetadata }, (_, i) =>
      busy.updates.apk(`v2.${i}`, "HEAD")
    );
    const settled = Promise.allSettled(pending);
    await assert.rejects(busy.updates.apk("v3.0", "HEAD"), {
      status: 503, code: "update_service_busy"
    });
    assert.equal(busy.calls.length, appUpdateLimits.pendingMetadata);
    for (const resolve of resolvers) resolve(new Response(null, { status: 404 }));
    assert.ok((await settled).every((result) => result.status === "rejected"));
    const retry = busy.updates.latest();
    resolvers.at(-1)!(json(release()));
    assert.equal((await retry).tag_name, tag);
  });

  it("does not cache failures and reports rate limiting and transport failures without leaking details", async () => {
    for (const [upstream, expected] of [[404, 404], [410, 404], [403, 503], [429, 503], [503, 503], [401, 502]]) {
      const f = fixture(() => f.calls.length === 1
        ? new Response("signed-url-or-token", { status: upstream })
        : json(release()));
      const response = await appUpdatesLatest(request(), f.context, f.dependencies);
      status(response, expected);
      if (expected === 503) assert.equal(new Headers(response.headers).get("retry-after"), "60");
      assert.ok(!JSON.stringify([response, f.logs]).includes("signed-url-or-token"));
      status(await appUpdatesLatest(request(), f.context, f.dependencies), 200);
      assert.equal(f.calls.length, 2);
    }
    const f = fixture(() => { throw new TypeError("network error containing signed-url-or-token"); });
    status(await appUpdatesLatest(request(), f.context, f.dependencies), 502);
    assert.ok(!JSON.stringify(f.logs).includes("signed-url-or-token"));
  });

  it("times out metadata fetches and stalled metadata bodies, cancels them, and permits retry", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fixture(() => new Promise<Response>(() => {}), { metadataTimeoutMs: 100 });
    const waiting = appUpdatesLatest(request(), f.context, f.dependencies);
    t.mock.timers.tick(100);
    status(await waiting, 503);
    assert.equal(f.calls[0].init.signal!.aborted, true);

    let cancelled = false;
    const stalled = fixture(() => new Response(new ReadableStream<Uint8Array>({
      pull() { return new Promise<void>(() => {}); },
      cancel() { cancelled = true; }
    }, { highWaterMark: 0 }), { headers: { "Content-Type": "application/json" } }), {
      metadataTimeoutMs: 100
    });
    const reading = appUpdatesLatest(request(), stalled.context, stalled.dependencies);
    await nextTurn();
    t.mock.timers.tick(100);
    status(await reading, 503);
    assert.equal(cancelled, true);
  });
});

describe("trusted APK relay and streaming", () => {
  it("serves HEAD using only GitHub metadata and upstream HEAD, with safe length and digest headers", async () => {
    const stream = binary();
    const signed = "https://release-assets.githubusercontent.com/github-production-release-asset/123?sig=never-log";
    const f = fixture((url, init) => {
      if (url.startsWith(api)) return json(release());
      assert.equal(init.method, "HEAD");
      if (url === downloadUrl()) return new Response(null, { status: 302, headers: { Location: signed } });
      assert.equal(url, signed);
      return new Response(stream.body, { headers: apkHeaders() });
    });
    const response = await appUpdatesApk(request("HEAD"), f.context, f.dependencies);
    status(response, 200);
    assert.equal(response.body, undefined);
    assert.equal(response.jsonBody, undefined);
    assert.equal(stream.reads(), 0);
    assert.equal(stream.cancellations(), 1);
    const headers = new Headers(response.headers);
    assert.equal(headers.get("content-type"), "application/vnd.android.package-archive");
    assert.equal(headers.get("content-length"), String(bytes.length));
    assert.equal(headers.get("content-disposition"), 'attachment; filename="ai-bookkeeper-latest.apk"');
    assert.equal(headers.get("etag"), `"sha256-${digest.slice(7)}"`);
    assert.equal(headers.get("content-digest"), `sha-256=:${Buffer.from(digest.slice(7), "hex").toString("base64")}:`);
    assert.equal(headers.get("cache-control"), "public, max-age=3600, no-transform");
    assert.equal(headers.get("accept-ranges"), "none");
    assert.equal(headers.get("set-cookie"), null);
    assert.equal(headers.get("x-upstream-secret"), null);
    assert.equal(headers.get("location"), null);
    assert.ok(!JSON.stringify([response, f.logs]).includes("never-log"));
    assert.ok(f.calls.slice(1).every(({ init }) => init.method === "HEAD" && init.signal!.aborted));
  });

  it("streams validated bytes through the Functions response body without buffering the whole APK", async () => {
    const source = binary();
    const signed = "https://objects.githubusercontent.com/github-production-release-asset/123?sig=never-log";
    const f = fixture((url, init) => {
      if (url.startsWith(api)) return json(release());
      assert.equal(init.method, "GET");
      assert.equal(new Headers(init.headers).get("authorization"), null);
      assert.equal(new Headers(init.headers).get("cookie"), null);
      if (url === downloadUrl()) return new Response(null, { status: 307, headers: { Location: signed } });
      return new Response(source.body, { headers: apkHeaders() });
    });
    const response = await appUpdatesApk(request(), f.context, f.dependencies);
    status(response, 200);
    assert.equal(source.reads(), 1, "Only the ZIP prefix is read before returning the response");
    const body = new HttpResponse(response).body!;
    const reader = body.getReader();
    const first = await reader.read();
    assert.deepEqual(first.value, bytes.subarray(0, 4));
    assert.equal(source.reads(), 2);
    const chunks = [first.value!];
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      chunks.push(chunk.value);
    }
    reader.releaseLock();
    assert.deepEqual(Buffer.concat(chunks), Buffer.from(bytes));
    assert.equal(f.logs.length, 0);
  });

  it("accepts ZIP magic split across upstream chunks and handles releases without a digest", async () => {
    const source = binary([bytes.subarray(0, 1), bytes.subarray(1, 3), bytes.subarray(3)]);
    const input = release();
    delete (input.assets[0] as { digest?: string }).digest;
    const f = fixture((url) => url.startsWith(api)
      ? json(input)
      : new Response(source.body, { headers: apkHeaders() }));
    const response = await appUpdatesApk(request(), f.context, f.dependencies);
    status(response, 200);
    assert.equal(new Headers(response.headers).get("etag"), null);
    assert.deepEqual(Buffer.from(await new HttpResponse(response).arrayBuffer()), Buffer.from(bytes));
  });

  it("allows bounded redirects only to HTTPS GitHub asset hosts and the same repository/tag on github.com", async () => {
    const rejected = [
      "http://release-assets.githubusercontent.com/apk",
      "https://release-assets.githubusercontent.com.evil.test/apk",
      "https://github.com.evil.test/apk",
      "https://evil.test/apk",
      "https://raw.githubusercontent.com/apk",
      "https://github.com/other/repo/releases/download/v1.0.7/app-release.apk",
      downloadUrl("v1.0.6"),
      "https://github.com/login",
      "https://user:password@release-assets.githubusercontent.com/apk",
      "https://release-assets.githubusercontent.com:444/apk",
      "https://release-assets.githubusercontent.com./apk",
      "https://release-assets.githubusercontent.com/apk#fragment",
      "https://127.0.0.1/apk",
      "https://2130706433/apk",
      "https://[::1]/apk",
      "https://[::ffff:127.0.0.1]/apk",
      "https://10.0.0.1/apk",
      "https://169.254.169.254/metadata/identity/oauth2/token",
      "https://localhost/apk",
      "https://github.com\\@evil.test/apk",
      "file:///etc/passwd"
    ];
    for (const location of rejected) {
      const f = fixture((url) => url.startsWith(api) ? json(release()) : new Response(null, {
        status: 302, headers: { Location: location }
      }));
      status(await appUpdatesApk(request("HEAD"), f.context, f.dependencies), 502);
      assert.equal(f.calls.length, 2, location);
    }
    const valid = fixture((url) => {
      if (url.startsWith(api)) return json(release());
      if (url === downloadUrl()) return new Response(null, {
        status: 301, headers: { Location: `${new URL(downloadUrl()).pathname}?download=1` }
      });
      if (url.startsWith(repo)) return new Response(null, {
        status: 308, headers: { Location: "https://release-assets.githubusercontent.com/asset?sig=secret" }
      });
      return new Response(null, { headers: apkHeaders() });
    });
    status(await appUpdatesApk(request("HEAD"), valid.context, valid.dependencies), 200);
    assert.equal(valid.calls.length, 4);

    const loop = fixture((url) => url.startsWith(api) ? json(release()) : new Response(null, {
      status: 302, headers: { Location: downloadUrl() }
    }));
    status(await appUpdatesApk(request("HEAD"), loop.context, loop.dependencies), 502);
    assert.equal(loop.calls.length, appUpdateLimits.redirects + 2);
    const missing = fixture((url) => url.startsWith(api)
      ? json(release()) : new Response(null, { status: 302 }));
    status(await appUpdatesApk(request("HEAD"), missing.context, missing.dependencies), 502);
  });

  it("rejects upstream errors, wrong types, compressed or partial bodies, and unverified lengths before success", async () => {
    for (const [upstream, expected] of [
      [404, 404], [410, 404], [403, 503], [429, 503], [500, 503], [503, 503], [401, 502], [206, 502], [204, 502]
    ]) {
      const f = fixture((url) => url.startsWith(api) ? json(release()) : new Response(null, { status: upstream }));
      status(await appUpdatesApk(request(), f.context, f.dependencies), expected);
    }
    const headerChanges: Array<Record<string, string | undefined>> = [
      { "Content-Type": "text/html; charset=utf-8" },
      { "Content-Type": "application/json" },
      { "Content-Type": undefined },
      { "Content-Length": undefined },
      { "Content-Length": "0" },
      { "Content-Length": "-1" },
      { "Content-Length": "32.0" },
      { "Content-Length": "31" },
      { "Content-Length": "33" },
      { "Content-Length": String(appUpdateLimits.apkBytes + 1) },
      { "Content-Length": "9007199254740992" },
      { "Content-Encoding": "gzip" },
      { "Content-Range": `bytes 0-${bytes.length - 1}/${bytes.length}` }
    ];
    for (const changes of headerChanges) {
      const source = binary();
      const headers = new Headers(apkHeaders());
      for (const [name, value] of Object.entries(changes)) {
        if (value === undefined) headers.delete(name);
        else headers.set(name, value);
      }
      const f = fixture((url) => url.startsWith(api) ? json(release()) : new Response(source.body, { headers }));
      status(await appUpdatesApk(request(), f.context, f.dependencies), 502);
      assert.equal(source.reads(), 0);
      assert.equal(source.cancellations(), 1);
      assert.equal(f.calls.at(-1)!.init.signal!.aborted, true);
    }
  });

  it("rejects empty and non-APK/HTML bytes even when labeled as binary", async () => {
    for (const chunks of [[], [new TextEncoder().encode("<html>not an apk</html>")], [Uint8Array.from([1, 2, 3])]]) {
      const source = binary(chunks);
      const f = fixture((url) => url.startsWith(api)
        ? json(release()) : new Response(source.body, { headers: apkHeaders() }));
      status(await appUpdatesApk(request(), f.context, f.dependencies), 502);
      assert.equal(f.calls.at(-1)!.init.signal!.aborted, true);
    }
  });

  it("aborts truncation, oversize, and digest mismatches before emitting the full advertised length", async () => {
    const scenarios = [
      { chunks: [bytes.subarray(0, 4), bytes.subarray(4, 16)], digest },
      { chunks: [bytes.subarray(0, 4), bytes.subarray(4), Uint8Array.of(1)], digest },
      { chunks: [bytes.subarray(0, 4), bytes.subarray(4)], digest: `sha256:${"0".repeat(64)}` }
    ];
    for (const scenario of scenarios) {
      const source = binary(scenario.chunks);
      const input = release();
      input.assets[0].digest = scenario.digest;
      const f = fixture((url) => url.startsWith(api)
        ? json(input) : new Response(source.body, { headers: apkHeaders() }));
      const response = await appUpdatesApk(request(), f.context, f.dependencies);
      status(response, 200);
      assert.equal((await collectFailed(response)).code, "invalid_apk");
      assert.equal(f.calls.at(-1)!.init.signal!.aborted, true);
      assert.deepEqual(f.logs, [["App update APK stream failed", "invalid_apk"]]);
    }
    const tooLarge = fixture((url) => url.startsWith(api) ? json(release()) : new Response(
      Uint8Array.from([...bytes, 1]), { headers: apkHeaders() }
    ));
    status(await appUpdatesApk(request(), tooLarge.context, tooLarge.dependencies), 502);
  });

  it("propagates upstream read errors safely and cancels upstream when the consumer disconnects", async () => {
    let reads = 0;
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (reads++ === 0) controller.enqueue(bytes.subarray(0, 4));
        else controller.error(new Error("signed-secret-url-from-network"));
      }
    }, { highWaterMark: 0 });
    const f = fixture((url) => url.startsWith(api) ? json(release()) : new Response(source, { headers: apkHeaders() }));
    const response = await appUpdatesApk(request(), f.context, f.dependencies);
    assert.equal((await collectFailed(response)).code, "upstream_error");
    assert.ok(!JSON.stringify(f.logs).includes("signed-secret-url-from-network"));

    for (const startReading of [false, true]) {
      const stream = binary();
      const cancelled = fixture((url) => url.startsWith(api)
        ? json(release()) : new Response(stream.body, { headers: apkHeaders() }));
      const result = await appUpdatesApk(request(), cancelled.context, cancelled.dependencies);
      const reader = new HttpResponse(result).body!.getReader();
      if (startReading) await reader.read();
      await reader.cancel("client disconnected");
      assert.equal(stream.cancellations(), 1);
      assert.equal(cancelled.calls.at(-1)!.init.signal!.aborted, true);
      assert.equal(cancelled.logs.length, 0);
    }
  });

  it("cancels an in-flight upstream read rather than waiting for it to finish", async () => {
    let reads = 0;
    let cancelled = false;
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (reads++ === 0) controller.enqueue(bytes.subarray(0, 4));
        else return new Promise<void>(() => {});
      },
      cancel() { cancelled = true; }
    }, { highWaterMark: 0 });
    const f = fixture((url) => url.startsWith(api) ? json(release()) : new Response(source, { headers: apkHeaders() }));
    const response = await appUpdatesApk(request(), f.context, f.dependencies);
    const reader = new HttpResponse(response).body!.getReader();
    const pending = reader.read();
    await nextTurn();
    await reader.cancel();
    assert.equal((await pending).done, true);
    assert.equal(cancelled, true);
    assert.equal(f.calls.at(-1)!.init.signal!.aborted, true);
  });

  it("has finite APK idle and total timeouts, including when a returned response is not consumed", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let reads = 0;
    let cancelled = false;
    const source = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (reads++ === 0) controller.enqueue(bytes.subarray(0, 4));
        else return new Promise<void>(() => {});
      },
      cancel() { cancelled = true; }
    }, { highWaterMark: 0 });
    const f = fixture((url) => url.startsWith(api) ? json(release()) : new Response(source, { headers: apkHeaders() }), {
      readTimeoutMs: 100, apkTimeoutMs: 1000
    });
    const response = await appUpdatesApk(request(), f.context, f.dependencies);
    const failed = collectFailed(response);
    await nextTurn();
    t.mock.timers.tick(100);
    assert.equal((await failed).code, "upstream_timeout");
    assert.equal(cancelled, true);

    const unread = binary();
    const total = fixture((url) => url.startsWith(api)
      ? json(release()) : new Response(unread.body, { headers: apkHeaders() }), { apkTimeoutMs: 1000 });
    const unreadResponse = await appUpdatesApk(request(), total.context, total.dependencies);
    t.mock.timers.tick(1000);
    assert.equal((await collectFailed(unreadResponse)).code, "upstream_timeout");
    assert.equal(unread.cancellations(), 1);
  });
});
