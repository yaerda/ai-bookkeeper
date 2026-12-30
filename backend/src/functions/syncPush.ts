import {
  app,
  type HttpRequest,
  type HttpResponseInit,
  type InvocationContext
} from "@azure/functions";
import { ZodError, z } from "zod";
import { authenticate, type AuthenticatedUser } from "../shared/auth.js";
import { getConfig, type Config } from "../shared/config.js";
import { HttpRequestError, readJsonBody, readQuery } from "../shared/httpRequest.js";
import { pushRequestSchema } from "../shared/models.js";
import { InvalidRecordedByError, pushTransactions } from "../shared/syncService.js";
import { TransactionCurrencyClientError } from "../shared/transactionCurrency.js";
import { LedgerAccessDeniedError } from "../shared/ledgerAccess.js";
import {
  pushBodyLimitBytes,
  pushRequestTimeoutMs
} from "../shared/projectModels.js";
import {
  ProjectFeatureDisabledError,
  ProjectValidationError
} from "../shared/projectService.js";

interface SyncPushDependencies {
  getConfig(): Config;
  authenticate(authorization: string | null, config: Config): Promise<AuthenticatedUser>;
  pushTransactions: typeof pushTransactions;
  bodyLimitBytes: number;
  requestTimeoutMs: number;
}

function requestedLedgerId(request: HttpRequest): string | undefined {
  return readQuery(request, z.object({ ledgerId: z.uuid().optional() }).strict()).ledgerId;
}

export function createSyncPushHandler(dependencies: SyncPushDependencies) {
  return async function syncPush(
    request: HttpRequest,
    context: InvocationContext
  ): Promise<HttpResponseInit> {
    const config = dependencies.getConfig();
    let identity: AuthenticatedUser;
    try {
      identity = await dependencies.authenticate(request.headers.get("authorization"), config);
    } catch {
      context.warn("Authentication rejected");
      return { status: 401, jsonBody: { error: "unauthorized" } };
    }

    try {
      const body = pushRequestSchema.parse(await readJsonBody(request, {
        maximumBytes: dependencies.bodyLimitBytes,
        timeoutMs: dependencies.requestTimeoutMs
      }));
      const result = await dependencies.pushTransactions(
        config,
        identity,
        body.transactions,
        requestedLedgerId(request),
        body.recordedByUserId
      );
      return {
        status: result.conflicts.length ? 409 : 200,
        jsonBody: result
      };
    } catch (error) {
      if (error instanceof LedgerAccessDeniedError) {
        return { status: 403, jsonBody: { error: "forbidden" } };
      }
      if (error instanceof ProjectFeatureDisabledError) {
        return { status: 503, jsonBody: { error: "projects_disabled" } };
      }
      if (error instanceof HttpRequestError) {
        return { status: error.status, jsonBody: { error: error.code } };
      }
      if (error instanceof TransactionCurrencyClientError) {
        return { status: 400, jsonBody: { error: "currency_client_update_required", message: error.message } };
      }
      if (error instanceof ZodError || error instanceof SyntaxError || error instanceof ProjectValidationError || error instanceof InvalidRecordedByError) {
        return { status: 400, jsonBody: { error: "invalid_request" } };
      }
      context.error("Push failed");
      return { status: 500, jsonBody: { error: "internal_error" } };
    }
  };
}

export const syncPush = createSyncPushHandler({
  getConfig,
  authenticate,
  pushTransactions,
  bodyLimitBytes: pushBodyLimitBytes,
  requestTimeoutMs: pushRequestTimeoutMs
});

app.http("syncPush", {
  methods: ["POST"],
  authLevel: "anonymous",
  route: "sync/push",
  handler: syncPush
});
