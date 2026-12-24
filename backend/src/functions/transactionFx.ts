import { app, type HttpRequest, type HttpResponseInit, type InvocationContext } from "@azure/functions";
import type { PoolClient } from "pg";
import { z, ZodError } from "zod";
import { authenticate, type AuthenticatedUser } from "../shared/auth.js";
import { getConfig } from "../shared/config.js";
import { transaction } from "../shared/db.js";
import { HttpRequestError, readQuery } from "../shared/httpRequest.js";
import { InventoryError } from "../shared/inventoryErrors.js";
import { getDatedFxRates } from "../shared/inventoryFx.js";
import { LedgerAccessDeniedError, resolveLedgerAccess } from "../shared/ledgerAccess.js";
import { projectDateSchema } from "../shared/projectModels.js";

interface TransactionFxDependencies {
  authenticate(request: HttpRequest): Promise<AuthenticatedUser>;
  transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T>;
  getRates: typeof getDatedFxRates;
}

export function createTransactionFxHandler(dependencies: TransactionFxDependencies) {
  return async (request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> => {
    const headers = { "Cache-Control": "no-store" };
    let identity: AuthenticatedUser;
    try {
      identity = await dependencies.authenticate(request);
    } catch {
      context.warn("Transaction FX authentication rejected");
      return { status: 401, headers, jsonBody: { error: "unauthorized" } };
    }
    try {
      const { ledgerId, date } = readQuery(request, z.object({
        ledgerId: z.uuid(), date: projectDateSchema.unwrap()
      }).strict());
      const authorize = () => dependencies.transaction((client) =>
        resolveLedgerAccess(client, identity, ledgerId, false)
      );
      await authorize();
      const quote = await dependencies.getRates(date);
      await authorize();
      return { status: 200, headers, jsonBody: quote };
    } catch (error) {
      if (error instanceof LedgerAccessDeniedError) return { status: 403, headers, jsonBody: { error: "forbidden" } };
      if (error instanceof ZodError || error instanceof SyntaxError) return { status: 400, headers, jsonBody: { error: "invalid_request" } };
      if (error instanceof HttpRequestError || error instanceof InventoryError) {
        return { status: error.status, headers, jsonBody: { error: error.code, message: error.message } };
      }
      context.error("Transaction FX request failed");
      return { status: 500, headers, jsonBody: { error: "internal_error" } };
    }
  };
}

export const transactionFx = createTransactionFxHandler({
  authenticate: (request) => authenticate(request.headers.get("authorization"), getConfig()),
  transaction: (operation) => transaction(getConfig(), operation),
  getRates: getDatedFxRates
});

app.http("transactionFx", {
  methods: ["GET"], authLevel: "anonymous", route: "transactions/fx", handler: transactionFx
});
