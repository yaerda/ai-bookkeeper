import { randomUUID } from "node:crypto";
import azureFunctions, { type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import { authenticate } from "../shared/auth.js";
import { aiAccessFor, authorizeAiExtraction } from "../shared/aiAccess.js";
import { getAiConfig } from "../shared/aiConfig.js";
import { AiError } from "../shared/aiErrors.js";
import { validateAiImage } from "../shared/aiImages.js";
import { normalizeAiExtraction } from "../shared/aiModels.js";
import { extractWithAzureAi, type AiProviderInput } from "../shared/aiProvider.js";
import { reserveAzureAiQuota } from "../shared/aiQuota.js";
import { aiLedgerQuery, readAiRequest } from "../shared/aiRequest.js";
import { listCategories } from "../shared/categoryService.js";
import { getConfig } from "../shared/config.js";
import { transaction } from "../shared/db.js";
import { LedgerAccessDeniedError, resolveLedgerAccess } from "../shared/ledgerAccess.js";

const { app } = azureFunctions;
const noStore = { "Cache-Control": "no-store" };

export interface AiEndpointDependencies {
  authenticate: typeof authenticate;
  getConfig: typeof getConfig;
  getAiConfig: typeof getAiConfig;
  transaction: typeof transaction;
  reserveQuota: typeof reserveAzureAiQuota;
  extract: (config: ReturnType<typeof getAiConfig>, input: AiProviderInput) => Promise<unknown>;
  createId: () => string;
}

function success(value: unknown): HttpResponseInit {
  return { status: 200, headers: noStore, jsonBody: value };
}

function failure(error: unknown, context: InvocationContext): HttpResponseInit {
  if (error instanceof AiError) {
    return {
      status: error.status,
      headers: error.retryAfterSeconds === undefined ? noStore
        : { ...noStore, "Retry-After": String(error.retryAfterSeconds) },
      jsonBody: { error: error.code, message: error.message }
    };
  }
  if (error instanceof LedgerAccessDeniedError) {
    return {
      status: 403, headers: noStore,
      jsonBody: { error: "forbidden", message: "You do not have permission for this ledger operation." }
    };
  }
  context.error("AI request failed");
  return {
    status: 503, headers: noStore,
    jsonBody: { error: "ai_unavailable", message: "Image extraction is temporarily unavailable. Please try again later." }
  };
}

export function createAiHandlers(dependencies: AiEndpointDependencies) {
  async function run(request: HttpRequest, context: InvocationContext, extract: boolean): Promise<HttpResponseInit> {
    let config: ReturnType<typeof getConfig>;
    let identity: Awaited<ReturnType<typeof authenticate>>;
    try {
      config = dependencies.getConfig();
      identity = await dependencies.authenticate(request.headers.get("authorization"), config);
    } catch {
      context.warn("AI authentication rejected");
      return {
        status: 401, headers: noStore,
        jsonBody: { error: "unauthorized", message: "Please sign in to use image extraction." }
      };
    }
    try {
      const ledgerId = aiLedgerQuery(request);
      let ai = dependencies.getAiConfig();
      if (!extract) {
        const access = await dependencies.transaction(config, (client) =>
          resolveLedgerAccess(client, identity, ledgerId, false)
        );
        return success(aiAccessFor(access, ai));
      }
      const authorize = async (catalog = false) => {
        ai = dependencies.getAiConfig();
        return dependencies.transaction(config, async (client) => {
          let access = await authorizeAiExtraction(client, identity, ledgerId, ai);
          const categories = catalog ? (await listCategories(client, identity, ledgerId)).categories : [];
          if (categories.length > 200) {
            throw new AiError(503, "category_limit_exceeded", "The ledger category catalog is too large for safe image extraction.");
          }
          if (catalog) {
            access = await authorizeAiExtraction(client, identity, ledgerId, ai);
          }
          return { access, categories };
        });
      };
      await authorize();
      const input = await readAiRequest(request, ai);
      const image = validateAiImage(input.image, ai.limits);
      const prepared = await authorize(true);
      await dependencies.reserveQuota(ai, {
        accountId: prepared.access.userId,
        ledgerId: prepared.access.ledgerId,
        requestId: input.requestId,
        limits: ai.limits
      });
      // Permissions may change while uploading or reserving quota.
      await authorize();
      const result = await dependencies.extract(ai, {
        image, clientDate: input.clientDate,
        categories: prepared.categories.map(({ name, type }) => ({ name, type }))
      });
      try {
        const current = await dependencies.authenticate(request.headers.get("authorization"), config);
        if (current.issuer !== identity.issuer || current.subject !== identity.subject) throw new Error("Identity changed");
      } catch {
        throw new AiError(401, "unauthorized", "Your sign-in expired. Sign in again before viewing a draft.");
      }
      const current = await authorize(true);
      return success(normalizeAiExtraction(result, {
        requestId: input.requestId, ledgerId: current.access.ledgerId, maxItems: ai.limits.maxItems
      }, current.categories, dependencies.createId));
    } catch (error) {
      return failure(error, context);
    }
  }
  return {
    aiAccess: (request: HttpRequest, context: InvocationContext) => run(request, context, false),
    aiExtract: (request: HttpRequest, context: InvocationContext) => run(request, context, true)
  };
}

export const { aiAccess, aiExtract } = createAiHandlers({
  authenticate, getConfig, getAiConfig, transaction,
  reserveQuota: reserveAzureAiQuota, extract: extractWithAzureAi,
  createId: randomUUID
});

app.http("aiAccess", {
  methods: ["GET"], authLevel: "anonymous", route: "ai/access", handler: aiAccess
});
app.http("aiExtract", {
  methods: ["POST"], authLevel: "anonymous", route: "ai/ocr/extract", handler: aiExtract
});
