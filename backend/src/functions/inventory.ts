import azureFunctions, {
  type HttpRequest,
  type HttpResponseInit,
  type InvocationContext
} from "@azure/functions";
import { z, ZodError } from "zod";
import { authenticate, type AuthenticatedUser } from "../shared/auth.js";
import { getConfig, type Config } from "../shared/config.js";
import { transaction } from "../shared/db.js";
import { InventoryError } from "../shared/inventoryErrors.js";
import { getInventoryFxRates } from "../shared/inventoryFx.js";
import {
  inventoryCreatePersonSchema,
  inventoryConfirmSchema,
  inventoryDeleteSchema,
  inventoryExtendSchema,
  inventoryHistoryQuerySchema,
  inventoryLedgerQuerySchema,
  inventoryMonthQuerySchema,
  inventoryMonthSchema,
  inventoryPatchPersonSchema,
  inventoryPutSchema,
  inventoryUnlockSchema,
  inventoryUuidSchema
} from "../shared/inventoryModels.js";
import {
  inventoryPrivacyDefaults,
  extendInventoryGrant,
  type InventoryPrivacyRuntime,
  requireInventoryToken,
  unlockInventory
} from "../shared/inventoryPrivacy.js";
import {
  authorizeInventory,
  confirmInventoryEntry,
  createInventoryPerson,
  deleteInventoryEntry,
  getInventorySnapshot,
  getInventoryHistory,
  patchInventoryPerson,
  prepareInventoryEntryWrite,
  putInventoryEntry
} from "../shared/inventoryService.js";
import { LedgerAccessDeniedError } from "../shared/ledgerAccess.js";
import type { PrivacyResult } from "../shared/privacyService.js";
import { getStockQuote } from "../shared/stockQuoteService.js";
import { stockMarkets, stockQuoteRequestSchema, validateRequestedQuote, type StockQuote } from "../shared/stockModels.js";

const { app } = azureFunctions;
const noStore = { "Cache-Control": "no-store" };

export interface InventoryEndpointDependencies {
  authenticate: typeof authenticate;
  getConfig: typeof getConfig;
  transaction: typeof transaction;
  privacyRuntime: InventoryPrivacyRuntime;
  getFxRates: typeof getInventoryFxRates;
  getStockQuote: typeof getStockQuote;
}

function success(value: unknown): HttpResponseInit {
  return { status: 200, headers: noStore, jsonBody: value };
}

function unlockResponse<T>(result: PrivacyResult<T>): HttpResponseInit {
  if (result.ok) return success(result.value);
  return {
    status: { invalid_request: 400, invalid_passcode: 403, settings_changed: 409, locked: 429 }[result.error],
    headers: result.error === "locked"
      ? { ...noStore, "Retry-After": String(result.retryAfterSeconds) }
      : noStore,
    jsonBody: { error: result.error, message: result.message }
  };
}

function queryInput<T>(request: HttpRequest, schema: z.ZodType<T>): T {
  const input: Record<string, string> = Object.create(null) as Record<string, string>;
  for (const [key, value] of request.query) {
    if (Object.hasOwn(input, key)) {
      throw new InventoryError(400, "invalid_request", "Inventory query parameters must not be repeated.");
    }
    input[key] = value;
  }
  return schema.parse(input);
}

function failure(error: unknown, context: InvocationContext): HttpResponseInit {
  if (error instanceof ZodError || error instanceof SyntaxError) {
    return {
      status: 400, headers: noStore,
      jsonBody: { error: "invalid_request", message: "The inventory request is invalid. Check the fields and try again." }
    };
  }
  if (error instanceof InventoryError) {
    return { status: error.status, headers: noStore, jsonBody: { error: error.code, message: error.message } };
  }
  if (error instanceof LedgerAccessDeniedError) {
    return {
      status: 403, headers: noStore,
      jsonBody: { error: "forbidden", message: "You do not have permission for this ledger operation." }
    };
  }
  context.error("Inventory request failed");
  return {
    status: 500, headers: noStore,
    jsonBody: { error: "internal_error", message: "Inventory is temporarily unavailable. Please try again." }
  };
}

export function createInventoryHandlers(dependencies: InventoryEndpointDependencies) {
  async function authenticated(
    request: HttpRequest,
    context: InvocationContext,
    operation: (identity: AuthenticatedUser, config: Config) => Promise<HttpResponseInit>
  ): Promise<HttpResponseInit> {
    let identity: AuthenticatedUser;
    let config: Config;
    try {
      config = dependencies.getConfig();
      identity = await dependencies.authenticate(request.headers.get("authorization"), config);
    } catch {
      context.warn("Inventory authentication rejected");
      return {
        status: 401, headers: noStore,
        jsonBody: { error: "unauthorized", message: "Please sign in to use inventory." }
      };
    }
    try {
      return await operation(identity, config);
    } catch (error) {
      return failure(error, context);
    }
  }

  return {
    inventoryUnlock(request: HttpRequest, context: InvocationContext) {
      return authenticated(request, context, async (identity, config) => {
        queryInput(request, z.object({}).strict());
        const input = inventoryUnlockSchema.parse(await request.json());
        const result = await dependencies.transaction(config, (client) =>
          unlockInventory(client, identity, input, dependencies.privacyRuntime)
        );
        return unlockResponse(result);
      });
    },
    inventoryGet(request: HttpRequest, context: InvocationContext) {
      return authenticated(request, context, async (identity, config) => {
        const token = requireInventoryToken(request.headers.get("X-Inventory-Grant"));
        const { ledgerId, month } = queryInput(request, inventoryMonthQuerySchema);
        return success(await dependencies.transaction(config, (client) =>
          getInventorySnapshot(client, { identity, ledgerId, token }, month, dependencies.privacyRuntime.now)
        ));
      });
    },
    inventoryExtend(request: HttpRequest, context: InvocationContext) {
      return authenticated(request, context, async (identity, config) => {
        const token = requireInventoryToken(request.headers.get("X-Inventory-Grant"));
        queryInput(request, z.object({}).strict());
        const input = inventoryExtendSchema.parse(await request.json());
        return success(await dependencies.transaction(config, (client) =>
          extendInventoryGrant(client, identity, token, input, dependencies.privacyRuntime)
        ));
      });
    },
    inventoryHistory(request: HttpRequest, context: InvocationContext) {
      return authenticated(request, context, async (identity, config) => {
        const token = requireInventoryToken(request.headers.get("X-Inventory-Grant"));
        const { ledgerId, month, groupBy } = queryInput(request, inventoryHistoryQuerySchema);
        return success(await dependencies.transaction(config, (client) =>
          getInventoryHistory(client, { identity, ledgerId, token }, month, groupBy, dependencies.privacyRuntime.now)
        ));
      });
    },
    inventoryStockQuote(request: HttpRequest, context: InvocationContext) {
      return authenticated(request, context, async (identity, config) => {
        const token = requireInventoryToken(request.headers.get("X-Inventory-Grant"));
        const { ledgerId, ...stock } = queryInput(request, z.object({
          ledgerId: inventoryUuidSchema, month: inventoryMonthSchema,
          market: z.enum(stockMarkets), symbol: z.string().max(32)
        }).strict());
        const input = stockQuoteRequestSchema.parse(stock);
        const authorize = () => dependencies.transaction(config, (client) =>
          authorizeInventory(client, { identity, ledgerId, token }, "read", dependencies.privacyRuntime.now)
        );
        await authorize();
        const quote = validateRequestedQuote(await dependencies.getStockQuote(input), input, dependencies.privacyRuntime.now());
        await authorize();
        return success(quote);
      });
    },
    inventoryPeopleCreate(request: HttpRequest, context: InvocationContext) {
      return authenticated(request, context, async (identity, config) => {
        const token = requireInventoryToken(request.headers.get("X-Inventory-Grant"));
        const { ledgerId } = queryInput(request, inventoryLedgerQuerySchema);
        const input = inventoryCreatePersonSchema.parse(await request.json());
        return success(await dependencies.transaction(config, (client) =>
          createInventoryPerson(client, { identity, ledgerId, token }, input.name, dependencies.privacyRuntime.now)
        ));
      });
    },
    inventoryPeoplePatch(request: HttpRequest, context: InvocationContext) {
      return authenticated(request, context, async (identity, config) => {
        const token = requireInventoryToken(request.headers.get("X-Inventory-Grant"));
        const { ledgerId } = queryInput(request, inventoryLedgerQuerySchema);
        const id = inventoryUuidSchema.parse(request.params.id);
        const input = inventoryPatchPersonSchema.parse(await request.json());
        return success(await dependencies.transaction(config, (client) =>
          patchInventoryPerson(client, { identity, ledgerId, token }, id, input, dependencies.privacyRuntime.now)
        ));
      });
    },
    inventoryEntryWrite(request: HttpRequest, context: InvocationContext) {
      return authenticated(request, context, async (identity, config) => {
        const token = requireInventoryToken(request.headers.get("X-Inventory-Grant"));
        const { ledgerId } = queryInput(request, inventoryLedgerQuerySchema);
        const id = inventoryUuidSchema.parse(request.params.id);
        if (request.method === "DELETE") {
          const input = inventoryDeleteSchema.parse(await request.json());
          return success(await dependencies.transaction(config, (client) =>
            deleteInventoryEntry(client, { identity, ledgerId, token }, id, input, dependencies.privacyRuntime.now)
          ));
        }
        const input = inventoryPutSchema.parse(await request.json());
        let quote: StockQuote | undefined;
        if (input.position) {
          await dependencies.transaction(config, (client) =>
            prepareInventoryEntryWrite(client, { identity, ledgerId, token }, id, input, dependencies.privacyRuntime.now)
          );
          quote = await dependencies.getStockQuote({
            market: input.position.market, symbol: input.position.symbol, month: input.month
          });
        }
        return success(await dependencies.transaction(config, (client) =>
          putInventoryEntry(client, { identity, ledgerId, token }, id, input, dependencies.privacyRuntime.now, quote)
        ));
      });
    },
    inventoryEntryConfirm(request: HttpRequest, context: InvocationContext) {
      return authenticated(request, context, async (identity, config) => {
        const token = requireInventoryToken(request.headers.get("X-Inventory-Grant"));
        const { ledgerId } = queryInput(request, inventoryLedgerQuerySchema);
        const id = inventoryUuidSchema.parse(request.params.id);
        const input = inventoryConfirmSchema.parse(await request.json());
        return success(await dependencies.transaction(config, (client) =>
          confirmInventoryEntry(client, { identity, ledgerId, token }, id, input, dependencies.privacyRuntime.now)
        ));
      });
    },
    inventoryFx(request: HttpRequest, context: InvocationContext) {
      return authenticated(request, context, async (identity, config) => {
        const token = requireInventoryToken(request.headers.get("X-Inventory-Grant"));
        const { ledgerId, month } = queryInput(request, inventoryMonthQuerySchema);
        const authorize = () => dependencies.transaction(config, (client) =>
          authorizeInventory(client, { identity, ledgerId, token }, "read", dependencies.privacyRuntime.now)
        );
        await authorize();
        const rates = await dependencies.getFxRates(month);
        await authorize();
        return success(rates);
      });
    }
  };
}

export const {
  inventoryUnlock, inventoryGet, inventoryPeopleCreate,
  inventoryPeoplePatch, inventoryEntryWrite, inventoryFx,
  inventoryExtend, inventoryHistory, inventoryStockQuote, inventoryEntryConfirm
} = createInventoryHandlers({
  authenticate, getConfig, transaction,
  privacyRuntime: inventoryPrivacyDefaults,
  getFxRates: getInventoryFxRates,
  getStockQuote
});

app.http("inventoryUnlock", {
  methods: ["POST"], authLevel: "anonymous", route: "inventory/unlock", handler: inventoryUnlock
});
app.http("inventoryGet", {
  methods: ["GET"], authLevel: "anonymous", route: "inventory", handler: inventoryGet
});
app.http("inventoryPeopleCreate", {
  methods: ["POST"], authLevel: "anonymous", route: "inventory/people", handler: inventoryPeopleCreate
});
app.http("inventoryPeoplePatch", {
  methods: ["PATCH"], authLevel: "anonymous", route: "inventory/people/{id}", handler: inventoryPeoplePatch
});
app.http("inventoryEntryWrite", {
  methods: ["PUT", "DELETE"], authLevel: "anonymous", route: "inventory/entries/{id}", handler: inventoryEntryWrite
});
app.http("inventoryFx", {
  methods: ["GET"], authLevel: "anonymous", route: "inventory/fx", handler: inventoryFx
});
app.http("inventoryExtend", {
  methods: ["POST"], authLevel: "anonymous", route: "inventory/extend", handler: inventoryExtend
});
app.http("inventoryHistory", {
  methods: ["GET"], authLevel: "anonymous", route: "inventory/history", handler: inventoryHistory
});
app.http("inventoryStockQuote", {
  methods: ["GET"], authLevel: "anonymous", route: "inventory/stock-quote", handler: inventoryStockQuote
});
app.http("inventoryEntryConfirm", {
  methods: ["POST"], authLevel: "anonymous", route: "inventory/entries/{id}/confirm", handler: inventoryEntryConfirm
});
