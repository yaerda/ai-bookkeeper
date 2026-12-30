import azureFunctions, { type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import { authenticate } from "../shared/auth.js";
import { aiAccessFor, authorizeAiExtraction, type AiLedgerAccess } from "../shared/aiAccess.js";
import {
  aiCategoryCatalogSignature, normalizeAiCategoryMatches, prepareAiCategoryInput,
  type AiCategoryMatchResponse, type AiCategoryProviderInput
} from "../shared/aiCategoryModels.js";
import { matchCategoriesWithAzureAi } from "../shared/aiCategoryProvider.js";
import { readAiCategoryRequest } from "../shared/aiCategoryRequest.js";
import { getAiConfig } from "../shared/aiConfig.js";
import { AiError } from "../shared/aiErrors.js";
import { reserveAzureAiQuota } from "../shared/aiQuota.js";
import { aiLedgerQuery } from "../shared/aiRequest.js";
import { listCategories } from "../shared/categoryService.js";
import { getConfig } from "../shared/config.js";
import { transaction } from "../shared/db.js";
import { LedgerAccessDeniedError } from "../shared/ledgerAccess.js";

const { app } = azureFunctions;
const noStore = { "Cache-Control": "no-store" };
const messages: Record<string, string> = {
  invalid_request: "Check the ledger, request ID and distinct source category names/types.",
  request_timeout: "The category upload did not complete in time. Please try again.",
  unauthorized: "Please sign in again to use category matching.",
  forbidden: "You do not have permission for this ledger operation.",
  not_granted: "Ask the operator to enable your account or this ledger for AI category matching.",
  request_already_submitted: "This request was already reserved. Wait for the original response or explicitly start a new attempt; results are not stored.",
  category_catalog_changed: "The ledger category catalog changed. Review the current categories before explicitly starting a new attempt.",
  request_too_large: "The category matching request exceeds 64 KiB.",
  category_payload_too_large: "The full catalog and source categories exceed the 64 KiB model-data limit.",
  category_matching_unreadable: "A complete, valid category match could not be obtained. Review categories manually or explicitly start a new attempt.",
  daily_limit_reached: "The shared daily AI attempt limit has been reached.",
  service_disabled: "AI category matching has not been enabled by the operator.",
  service_unconfigured: "AI category matching has not been configured by the operator.",
  ai_unavailable: "Category matching is temporarily unavailable. Please try again later.",
  quota_unavailable: "The shared AI attempt limit could not be checked safely. Please try again later.",
  category_limit_exceeded: "The full ledger category catalog exceeds the 500-category matching limit."
};

export interface AiCategoryMatchingDependencies {
  authenticate: typeof authenticate;
  getConfig: typeof getConfig;
  getAiConfig: typeof getAiConfig;
  transaction: typeof transaction;
  listCategories: typeof listCategories;
  reserveQuota: typeof reserveAzureAiQuota;
  match: (config: ReturnType<typeof getAiConfig>, input: AiCategoryProviderInput) => Promise<unknown>;
}

function failure(error: unknown, context: InvocationContext): HttpResponseInit {
  let known = error instanceof AiError && Object.hasOwn(messages, error.code) ? error : undefined;
  if (error instanceof LedgerAccessDeniedError) known = new AiError(403, "forbidden", messages.forbidden);
  if (!known) {
    context.error("AI category matching request failed");
    known = new AiError(503, "ai_unavailable", messages.ai_unavailable);
  }
  return {
    status: known.status,
    headers: known.retryAfterSeconds === undefined ? noStore
      : { ...noStore, "Retry-After": String(known.retryAfterSeconds) },
    jsonBody: { error: known.code, message: messages[known.code] }
  };
}

export function createAiCategoryMatchingHandler(dependencies: AiCategoryMatchingDependencies) {
  return async (request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> => {
    let config: ReturnType<typeof getConfig>;
    let identity: Awaited<ReturnType<typeof authenticate>>;
    try {
      config = dependencies.getConfig();
      identity = await dependencies.authenticate(request.headers.get("authorization"), config);
    } catch {
      return failure(new AiError(401, "unauthorized", messages.unauthorized), context);
    }
    try {
      const ledgerId = aiLedgerQuery(request);
      let accountId: string | undefined;
      let ai = dependencies.getAiConfig();
      const reauthenticate = async () => {
        try {
          const current = await dependencies.authenticate(request.headers.get("authorization"), config);
          if (current.issuer !== identity.issuer || current.subject !== identity.subject) throw new Error("Identity changed");
        } catch {
          throw new AiError(401, "unauthorized", messages.unauthorized);
        }
      };
      const checkCurrentConfig = (access: AiLedgerAccess) => {
        ai = dependencies.getAiConfig();
        const permission = aiAccessFor(access, ai);
        if (access.ledgerId !== ledgerId || (accountId !== undefined && access.userId !== accountId) ||
            permission.blockedReason === "READ_ONLY") throw new LedgerAccessDeniedError();
        if (!permission.allowed) {
          const code = permission.blockedReason === "SERVICE_DISABLED" ? "service_disabled"
            : permission.blockedReason === "SERVICE_UNCONFIGURED" ? "service_unconfigured" : "not_granted";
          throw new AiError(code === "not_granted" ? 403 : 503, code, messages[code]);
        }
        accountId ??= access.userId;
      };
      const authorize = (catalog: boolean) => dependencies.transaction(config, async (client) => {
        ai = dependencies.getAiConfig();
        let access = await authorizeAiExtraction(client, identity, ledgerId, ai);
        checkCurrentConfig(access);
        const categories = catalog ? (await dependencies.listCategories(client, identity, ledgerId)).categories : [];
        if (catalog) {
          ai = dependencies.getAiConfig();
          access = await authorizeAiExtraction(client, identity, ledgerId, ai);
          checkCurrentConfig(access);
        }
        return { access, categories };
      });
      await authorize(false);
      const requestBody = await readAiCategoryRequest(request, ai);
      await reauthenticate();
      const prepared = await authorize(true);
      const input = prepareAiCategoryInput(requestBody.sourceCategories, prepared.categories);
      const signature = aiCategoryCatalogSignature(input.catalog);
      const checkCatalog = (categories: typeof prepared.categories) => {
        if (categories.length !== input.catalog.length || aiCategoryCatalogSignature(categories) !== signature) {
          throw new AiError(409, "category_catalog_changed", messages.category_catalog_changed);
        }
      };
      checkCurrentConfig(prepared.access);
      await dependencies.reserveQuota(ai, {
        accountId: prepared.access.userId, ledgerId: prepared.access.ledgerId,
        requestId: requestBody.requestId, limits: ai.limits
      });
      await reauthenticate();
      const beforeModel = await authorize(true);
      checkCatalog(beforeModel.categories);
      checkCurrentConfig(beforeModel.access);
      const output = await dependencies.match(ai, input);
      await reauthenticate();
      const current = await authorize(true);
      checkCatalog(current.categories);
      checkCurrentConfig(current.access);
      const result: AiCategoryMatchResponse = {
        requestId: requestBody.requestId, ledgerId: current.access.ledgerId, source: "AZURE_OPENAI",
        catalog: current.categories.map(({ id, name, type, icon, color, sortOrder, isSystem }) =>
          ({ id, name, type, icon, color, sortOrder, isSystem })),
        matches: normalizeAiCategoryMatches(output, input).matches
      };
      return { status: 200, headers: noStore, jsonBody: result };
    } catch (error) {
      return failure(error, context);
    }
  };
}

export const aiCategoryMatch = createAiCategoryMatchingHandler({
  authenticate, getConfig, getAiConfig, transaction, listCategories,
  reserveQuota: reserveAzureAiQuota, match: matchCategoriesWithAzureAi
});

app.http("aiCategoryMatch", {
  methods: ["POST"], authLevel: "anonymous", route: "ai/categories/match", handler: aiCategoryMatch
});
