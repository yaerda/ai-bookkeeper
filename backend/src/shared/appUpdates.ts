import { createHash } from "node:crypto";
import { ReadableStream } from "node:stream/web";
import { z } from "zod";

const repository = "https://github.com/yaerda/ai-bookkeeper";
const releasesApi = "https://api.github.com/repos/yaerda/ai-bookkeeper/releases";
const assetHosts = new Set([
  "github.com",
  "release-assets.githubusercontent.com",
  "objects.githubusercontent.com"
]);
const redirectStatuses = new Set([301, 302, 303, 307, 308]);
const apkContentTypes = new Set([
  "application/vnd.android.package-archive",
  "application/octet-stream",
  "application/zip",
  "application/x-zip-compressed"
]);

export const appUpdateLimits = Object.freeze({
  apkBytes: 200 * 1024 * 1024,
  metadataBytes: 1024 * 1024,
  tagLength: 32,
  redirects: 5,
  cacheEntries: 32,
  pendingMetadata: 8,
  latestTtlMs: 5 * 60 * 1000,
  tagTtlMs: 60 * 60 * 1000
});

export interface AppUpdateAsset {
  readonly name: string;
  readonly browser_download_url: string;
  readonly size: number;
  readonly digest?: string;
}

export interface AppUpdateRelease {
  readonly tag_name: string;
  readonly html_url: string;
  readonly body: string | null;
  readonly published_at: string;
  readonly assets: readonly [AppUpdateAsset];
}

export class AppUpdateError extends Error {
  constructor(
    readonly status: 400 | 404 | 502 | 503,
    readonly code: string,
    message: string
  ) {
    super(message);
    this.name = "AppUpdateError";
  }
}

export interface AppUpdatesDependencies {
  fetch?: (url: string, init: RequestInit) => Promise<Response>;
  now?: () => number;
  metadataTimeoutMs?: number;
  apkTimeoutMs?: number;
  readTimeoutMs?: number;
}

export interface AppUpdateApk {
  release: AppUpdateRelease;
  body?: ReadableStream<Uint8Array>;
}

export interface AppUpdatesService {
  latest(): Promise<AppUpdateRelease>;
  apk(
    tag: string,
    method: "GET" | "HEAD",
    onStreamError?: (code: string) => void
  ): Promise<AppUpdateApk>;
}

const unavailable = () => new AppUpdateError(
  404, "release_not_found", "An official APK is not available for this release."
);
const invalidUpstream = () => new AppUpdateError(
  502, "invalid_upstream_response", "The official release source returned an invalid response."
);
const timedOut = () => new AppUpdateError(
  503, "upstream_timeout", "The official release source timed out. Please try again."
);
const invalidApk = () => new AppUpdateError(
  502, "invalid_apk", "The official APK did not match its release metadata."
);

export function isAppUpdateTag(value: unknown): value is string {
  return typeof value === "string" &&
    value.length <= appUpdateLimits.tagLength &&
    value === value.trim() &&
    /^v?\d+(?:\.\d+){1,3}$/.test(value);
}

function requireTag(value: unknown): asserts value is string {
  if (!isAppUpdateTag(value)) {
    throw new AppUpdateError(400, "invalid_tag", "Use a stable numeric release tag, such as v1.0.7.");
  }
}

function trustedUrl(value: string, base?: string): URL {
  if (value.length > 8192 || /[\u0000-\u0020\u007f\\]/.test(value)) {
    throw invalidUpstream();
  }
  let url: URL;
  try {
    url = base === undefined ? new URL(value) : new URL(value, base);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    throw invalidUpstream();
  }
  if (
    url.protocol !== "https:" || url.username || url.password ||
    url.port || url.hash || !assetHosts.has(url.hostname)
  ) {
    throw invalidUpstream();
  }
  return url;
}

function officialAssetUrl(tag: string, name: string): string {
  return `${repository}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;
}

function redirectUrl(value: string, from: string, tag: string, name: string): string {
  const url = trustedUrl(value, from);
  if (
    url.hostname === "github.com" &&
    url.pathname !== new URL(officialAssetUrl(tag, name)).pathname
  ) {
    throw invalidUpstream();
  }
  return url.href;
}

const releaseSchema = z.object({
  tag_name: z.string().refine(isAppUpdateTag),
  html_url: z.string().max(2048),
  body: z.string().max(65536).nullable(),
  published_at: z.iso.datetime({ offset: true }),
  draft: z.boolean(),
  prerelease: z.boolean(),
  assets: z.array(z.unknown()).max(256)
});
const assetSchema = z.object({
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,119}\.apk$/),
  browser_download_url: z.string().max(2048),
  size: z.number().int().positive().max(appUpdateLimits.apkBytes),
  digest: z.string().length(71).regex(/^sha256:[a-fA-F0-9]{64}$/).nullish(),
  state: z.literal("uploaded").optional()
});

function sanitizeRelease(input: unknown, requestedTag?: string): AppUpdateRelease {
  const result = releaseSchema.safeParse(input);
  if (!result.success) throw invalidUpstream();
  const release = result.data;
  if (release.draft || release.prerelease) throw unavailable();
  if (requestedTag !== undefined && release.tag_name !== requestedTag) throw invalidUpstream();
  if (release.html_url !== `${repository}/releases/tag/${encodeURIComponent(release.tag_name)}`) {
    throw invalidUpstream();
  }

  const names = [
    "ai-bookkeeper-latest.apk",
    `ai-bookkeeper-${release.tag_name.replace(/^v/, "")}-release.apk`
  ];
  const candidates = release.assets.filter(
    (asset): asset is Record<string, unknown> =>
      typeof asset === "object" && asset !== null && "name" in asset &&
      typeof asset.name === "string" && (!("state" in asset) || asset.state !== "open") &&
      (names.includes(asset.name) || (
        asset.name.endsWith("-release.apk") && !/(?:debug|unsigned|unaligned)/i.test(asset.name)
      ))
  );
  candidates.sort((left, right) => {
    const rank = (name: unknown) => {
      const index = names.indexOf(String(name));
      return index === -1 ? names.length : index;
    };
    return rank(left.name) - rank(right.name) || String(left.name).localeCompare(String(right.name));
  });
  if (!candidates.length) throw unavailable();
  const selected = assetSchema.safeParse(candidates[0]);
  if (!selected.success) throw invalidUpstream();
  const asset = selected.data;
  if (asset.browser_download_url !== officialAssetUrl(release.tag_name, asset.name)) {
    throw invalidUpstream();
  }
  const publicAsset: AppUpdateAsset = Object.freeze({
    name: asset.name,
    browser_download_url: asset.browser_download_url,
    size: asset.size,
    ...(asset.digest ? { digest: asset.digest } : {})
  });
  return Object.freeze({
    tag_name: release.tag_name,
    html_url: release.html_url,
    body: release.body,
    published_at: release.published_at,
    assets: Object.freeze([publicAsset]) as readonly [AppUpdateAsset]
  });
}

function upstreamError(error: unknown, signal: AbortSignal): AppUpdateError {
  if (signal.aborted && signal.reason instanceof AppUpdateError) return signal.reason;
  if (error instanceof AppUpdateError) return error;
  return new AppUpdateError(
    502, "upstream_error", "The official release source could not be read. Please try again."
  );
}

function checkStatus(response: Response): void {
  if (response.status === 404 || response.status === 410) throw unavailable();
  if ([403, 408, 429].includes(response.status) || response.status >= 500) {
    throw new AppUpdateError(
      503, "upstream_unavailable", "The official release source is temporarily unavailable."
    );
  }
  if (response.status !== 200 || response.redirected) throw invalidUpstream();
}

function contentType(response: Response): string {
  return (response.headers.get("content-type") ?? "").split(";", 1)[0].trim().toLowerCase();
}

function contentLength(response: Response): number | undefined {
  const raw = response.headers.get("content-length");
  if (raw === null) return undefined;
  if (!/^(?:0|[1-9]\d*)$/.test(raw)) throw invalidUpstream();
  const length = Number(raw);
  if (!Number.isSafeInteger(length)) throw invalidUpstream();
  return length;
}

function deadline(timeoutMs: number) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(timedOut()), timeoutMs);
  timer.unref();
  return { controller, stop: () => clearTimeout(timer) };
}

function abortable<T>(signal: AbortSignal, operation: () => Promise<T>): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    operation().then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

async function cancelBody(
  response: Response | undefined,
  reader?: ReadableStreamDefaultReader<Uint8Array>
): Promise<void> {
  // Aborting fetch can make cancel() reject too; preserve the original failure.
  if (reader) {
    await Promise.allSettled([reader.cancel()]);
    reader.releaseLock();
  } else if (response?.body) {
    await Promise.allSettled([response.body.cancel()]);
  }
}

export function createAppUpdatesService(
  dependencies: AppUpdatesDependencies = {}
): AppUpdatesService {
  const fetch = dependencies.fetch ?? globalThis.fetch;
  const now = dependencies.now ?? Date.now;
  const metadataTimeoutMs = dependencies.metadataTimeoutMs ?? 10_000;
  const apkTimeoutMs = dependencies.apkTimeoutMs ?? 180_000;
  const readTimeoutMs = dependencies.readTimeoutMs ?? 30_000;
  for (const timeout of [metadataTimeoutMs, apkTimeoutMs, readTimeoutMs]) {
    if (!Number.isSafeInteger(timeout) || timeout <= 0) throw new RangeError("Invalid update timeout.");
  }
  const cache = new Map<string, { expires: number; release: AppUpdateRelease }>();
  const pending = new Map<string, Promise<AppUpdateRelease>>();

  async function fetchResponse(
    url: string,
    method: "GET" | "HEAD",
    signal: AbortSignal,
    metadata = false
  ): Promise<Response> {
    try {
      return await abortable(signal, async () => {
        const response = await fetch(url, {
          method,
          redirect: "manual",
          credentials: "omit",
          signal,
          headers: {
            Accept: metadata ? "application/vnd.github+json" : "application/octet-stream",
            "Accept-Encoding": "identity",
            "User-Agent": "ai-bookkeeper-update-relay",
            ...(metadata ? { "X-GitHub-Api-Version": "2022-11-28" } : {})
          }
        });
        if (signal.aborted) {
          await cancelBody(response);
          throw signal.reason;
        }
        return response;
      });
    } catch (error) {
      throw upstreamError(error, signal);
    }
  }

  async function fetchRelease(tag?: string): Promise<AppUpdateRelease> {
    const transfer = deadline(metadataTimeoutMs);
    const signal = transfer.controller.signal;
    let response: Response | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    try {
      response = await fetchResponse(
        tag === undefined ? `${releasesApi}/latest` : `${releasesApi}/tags/${encodeURIComponent(tag)}`,
        "GET", signal, true
      );
      checkStatus(response);
      if (!["application/json", "application/vnd.github+json"].includes(contentType(response))) {
        throw invalidUpstream();
      }
      const declaredLength = contentLength(response);
      if (declaredLength !== undefined && declaredLength > appUpdateLimits.metadataBytes) {
        throw invalidUpstream();
      }
      if (!response.body) throw invalidUpstream();
      reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let length = 0;
      for (;;) {
        const chunk = await abortable(signal, () => reader!.read());
        if (chunk.done) break;
        length += chunk.value.byteLength;
        if (length > appUpdateLimits.metadataBytes) throw invalidUpstream();
        chunks.push(chunk.value);
      }
      if (declaredLength !== undefined && declaredLength !== length) throw invalidUpstream();
      let input: unknown;
      try {
        input = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
      } catch (error) {
        if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
        throw invalidUpstream();
      }
      return sanitizeRelease(input, tag);
    } catch (error) {
      throw upstreamError(error, signal);
    } finally {
      transfer.stop();
      transfer.controller.abort();
      await cancelBody(response, reader);
    }
  }

  function release(tag?: string): Promise<AppUpdateRelease> {
    const key = tag === undefined ? "latest" : `tag:${tag}`;
    const timestamp = now();
    for (const [cacheKey, entry] of cache) {
      if (entry.expires <= timestamp) cache.delete(cacheKey);
    }
    const existing = cache.get(key);
    if (existing) {
      cache.delete(key);
      cache.set(key, existing);
      return Promise.resolve(existing.release);
    }
    const inFlight = pending.get(key);
    if (inFlight) return inFlight;
    if (pending.size >= appUpdateLimits.pendingMetadata) {
      return Promise.reject(new AppUpdateError(
        503, "update_service_busy", "The update service is busy. Please try again."
      ));
    }
    const promise = fetchRelease(tag).then((value) => {
      while (cache.size >= appUpdateLimits.cacheEntries) {
        cache.delete(cache.keys().next().value!);
      }
      cache.set(key, {
        release: value,
        expires: now() + (tag === undefined ? appUpdateLimits.latestTtlMs : appUpdateLimits.tagTtlMs)
      });
      return value;
    }).finally(() => pending.delete(key));
    pending.set(key, promise);
    return promise;
  }

  async function apk(
    tag: string,
    method: "GET" | "HEAD",
    onStreamError?: (code: string) => void
  ): Promise<AppUpdateApk> {
    requireTag(tag);
    const metadata = await release(tag);
    const asset = metadata.assets[0];
    const transfer = deadline(apkTimeoutMs);
    const signal = transfer.controller.signal;
    let response: Response | undefined;
    let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
    let handedOff = false;
    try {
      let url = asset.browser_download_url;
      for (let redirects = 0; ; redirects++) {
        response = await fetchResponse(url, method, signal);
        if (!redirectStatuses.has(response.status)) break;
        const location = response.headers.get("location");
        if (!location || redirects >= appUpdateLimits.redirects) throw invalidUpstream();
        const next = redirectUrl(location, url, tag, asset.name);
        await cancelBody(response);
        response = undefined;
        url = next;
      }
      checkStatus(response);
      if (
        !apkContentTypes.has(contentType(response)) ||
        contentLength(response) !== asset.size ||
        response.headers.has("content-range") ||
        !["", "identity"].includes((response.headers.get("content-encoding") ?? "").toLowerCase())
      ) {
        throw invalidUpstream();
      }
      if (method === "HEAD") return { release: metadata };
      if (!response.body) throw invalidApk();
      reader = response.body.getReader();
      const sourceReader = reader;
      const hash = asset.digest ? createHash("sha256") : undefined;
      let received = 0;
      async function nextChunk(): Promise<Uint8Array | undefined> {
        for (;;) {
          const idle = setTimeout(() => transfer.controller.abort(timedOut()), readTimeoutMs);
          idle.unref();
          let result: ReadableStreamReadResult<Uint8Array>;
          try {
            result = await abortable(signal, () => sourceReader.read());
          } finally {
            clearTimeout(idle);
          }
          if (result.done) return undefined;
          if (!(result.value instanceof Uint8Array)) throw invalidApk();
          if (!result.value.byteLength) continue;
          received += result.value.byteLength;
          if (received > asset.size || received > appUpdateLimits.apkBytes) throw invalidApk();
          hash?.update(result.value);
          return result.value;
        }
      }

      const prefix: Uint8Array[] = [];
      let prefixLength = 0;
      while (prefixLength < 4) {
        const chunk = await nextChunk();
        if (!chunk) throw invalidApk();
        prefix.push(chunk);
        prefixLength += chunk.byteLength;
      }
      let held: Uint8Array | undefined = prefix.length === 1 ? prefix[0] : Buffer.concat(prefix);
      if (held[0] !== 0x50 || held[1] !== 0x4b || held[2] !== 0x03 || held[3] !== 0x04) {
        throw invalidApk();
      }

      let finished = false;
      let cleanup: Promise<void> | undefined;
      let output: ReadableStreamDefaultController<Uint8Array>;
      const stop = () => {
        transfer.stop();
        signal.removeEventListener("abort", aborted);
      };
      const fail = (error: AppUpdateError) => {
        if (finished) return;
        finished = true;
        held = undefined;
        stop();
        output.error(error);
        transfer.controller.abort(error);
        cleanup = cancelBody(response, sourceReader);
        onStreamError?.(error.code);
      };
      const aborted = () => fail(upstreamError(signal.reason, signal));
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          output = controller;
          signal.addEventListener("abort", aborted, { once: true });
          if (signal.aborted) aborted();
        },
        async pull(controller) {
          if (finished) return;
          try {
            const next = await nextChunk();
            if (finished) return;
            if (next) {
              const ready = held!;
              held = next;
              controller.enqueue(ready);
              return;
            }
            if (
              received !== asset.size ||
              (hash && hash.digest("hex") !== asset.digest!.slice("sha256:".length).toLowerCase())
            ) {
              throw invalidApk();
            }
            // Keep the final chunk until EOF and digest verification, so a bad upstream
            // cannot complete the advertised Content-Length before the stream errors.
            const finalChunk = held!;
            held = undefined;
            finished = true;
            stop();
            sourceReader.releaseLock();
            controller.enqueue(finalChunk);
            controller.close();
          } catch (error) {
            fail(upstreamError(error, signal));
            await cleanup;
          }
        },
        async cancel() {
          if (finished) return cleanup;
          finished = true;
          held = undefined;
          stop();
          transfer.controller.abort(new AppUpdateError(
            503, "download_cancelled", "The APK download was cancelled."
          ));
          cleanup = cancelBody(response, sourceReader);
          await cleanup;
        }
      }, { highWaterMark: 0 });
      handedOff = true;
      return { release: metadata, body };
    } catch (error) {
      throw upstreamError(error, signal);
    } finally {
      if (!handedOff) {
        transfer.stop();
        transfer.controller.abort();
        await cancelBody(response, reader);
      }
    }
  }

  return { latest: () => release(), apk };
}
