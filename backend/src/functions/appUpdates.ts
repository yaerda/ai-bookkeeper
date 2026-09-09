import {
  app,
  type HttpRequest,
  type HttpResponseInit,
  type InvocationContext
} from "@azure/functions";
import {
  AppUpdateError,
  appUpdateLimits,
  createAppUpdatesService,
  type AppUpdateRelease,
  type AppUpdatesService
} from "../shared/appUpdates.js";

export interface AppUpdateEndpointDependencies {
  updates: AppUpdatesService;
}

const defaults: AppUpdateEndpointDependencies = { updates: createAppUpdatesService() };

function failure(error: unknown, context: InvocationContext, head: boolean): HttpResponseInit {
  const known = error instanceof AppUpdateError;
  if (!known) context.error("App update request failed unexpectedly");
  else if (error.status >= 500) context.warn("App update upstream request failed", error.code);
  return {
    status: known ? error.status : 500,
    headers: {
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
      ...(known && error.status === 503 ? { "Retry-After": "60" } : {})
    },
    ...(head ? {} : {
      jsonBody: {
        error: known ? error.code : "internal_error",
        message: known ? error.message : "The update service is temporarily unavailable."
      }
    })
  };
}

function methodNotAllowed(allow: string): HttpResponseInit {
  return { status: 405, headers: { Allow: allow, "Cache-Control": "no-store" } };
}

function apkHeaders(release: AppUpdateRelease): Record<string, string> {
  const asset = release.assets[0];
  const headers: Record<string, string> = {
    "Content-Type": "application/vnd.android.package-archive",
    "Content-Length": String(asset.size),
    "Content-Disposition": `attachment; filename="${asset.name}"`,
    "Cache-Control": `public, max-age=${appUpdateLimits.tagTtlMs / 1000}, no-transform`,
    "Last-Modified": new Date(release.published_at).toUTCString(),
    "X-Content-Type-Options": "nosniff",
    "Accept-Ranges": "none"
  };
  if (asset.digest) {
    const hex = asset.digest.slice("sha256:".length).toLowerCase();
    headers.ETag = `"sha256-${hex}"`;
    headers["Content-Digest"] = `sha-256=:${Buffer.from(hex, "hex").toString("base64")}:`;
  }
  return headers;
}

export async function appUpdatesLatest(
  request: HttpRequest,
  context: InvocationContext,
  dependencies: AppUpdateEndpointDependencies = defaults
): Promise<HttpResponseInit> {
  if (request.method !== "GET") return methodNotAllowed("GET");
  try {
    return {
      status: 200,
      headers: {
        "Cache-Control": `public, max-age=${appUpdateLimits.latestTtlMs / 1000}`,
        "Content-Type": "application/json",
        "X-Content-Type-Options": "nosniff"
      },
      jsonBody: await dependencies.updates.latest()
    };
  } catch (error) {
    return failure(error, context, false);
  }
}

export async function appUpdatesApk(
  request: HttpRequest,
  context: InvocationContext,
  dependencies: AppUpdateEndpointDependencies = defaults
): Promise<HttpResponseInit> {
  if (request.method !== "GET" && request.method !== "HEAD") return methodNotAllowed("GET, HEAD");
  try {
    const result = await dependencies.updates.apk(
      request.params.tag,
      request.method,
      (code) => context.warn("App update APK stream failed", code)
    );
    return { status: 200, headers: apkHeaders(result.release), body: result.body };
  } catch (error) {
    return failure(error, context, request.method === "HEAD");
  }
}

// Without this startup opt-in the Functions SDK buffers response bodies for RPC.
app.setup({ enableHttpStream: true });
app.http("appUpdatesLatest", {
  methods: ["GET"],
  authLevel: "anonymous",
  route: "app-updates/latest",
  handler: appUpdatesLatest
});
app.http("appUpdatesApk", {
  methods: ["GET", "HEAD"],
  authLevel: "anonymous",
  route: "app-updates/{tag}/apk",
  handler: appUpdatesApk
});
