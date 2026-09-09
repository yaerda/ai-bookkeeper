import azureFunctions, {
  type HttpRequest,
  type HttpResponseInit,
  type InvocationContext
} from "@azure/functions";
import { z, ZodError } from "zod";
import { authenticate, type AuthenticatedUser } from "../shared/auth.js";
import { getConfig, type Config } from "../shared/config.js";
import { transaction } from "../shared/db.js";
import {
  accountProfileMigrationSchema,
  accountProfilePatchSchema
} from "../shared/profileModels.js";
import {
  AccountProfileConflictError,
  getAccountProfile,
  migrateAccountProfile,
  updateAccountProfile
} from "../shared/profileService.js";

const { app } = azureFunctions;
const noStore = { "Cache-Control": "no-store" };
const noQuerySchema = z.object({}).strict();

export interface AccountProfileEndpointDependencies {
  authenticate: typeof authenticate;
  getConfig: typeof getConfig;
  transaction: typeof transaction;
}

function failure(error: unknown, context: InvocationContext): HttpResponseInit {
  if (error instanceof ZodError || error instanceof SyntaxError) {
    return {
      status: 400, headers: noStore,
      jsonBody: { error: "invalid_request", message: "The account profile request is invalid. Check the name and version." }
    };
  }
  if (error instanceof AccountProfileConflictError) {
    return {
      status: 409, headers: noStore,
      jsonBody: { error: "profile_changed", message: error.message }
    };
  }
  context.error("Account profile request failed");
  return {
    status: 500, headers: noStore,
    jsonBody: { error: "internal_error", message: "Account profiles are temporarily unavailable. Please try again." }
  };
}

export function createAccountProfileHandlers(dependencies: AccountProfileEndpointDependencies) {
  async function authenticated(
    request: HttpRequest,
    context: InvocationContext,
    operation: (identity: AuthenticatedUser, config: Config) => Promise<unknown>
  ): Promise<HttpResponseInit> {
    let identity: AuthenticatedUser;
    let config: Config;
    try {
      config = dependencies.getConfig();
      identity = await dependencies.authenticate(request.headers.get("authorization"), config);
    } catch {
      context.warn("Account profile authentication rejected");
      return {
        status: 401, headers: noStore,
        jsonBody: { error: "unauthorized", message: "Please sign in to manage your account profile." }
      };
    }
    try {
      noQuerySchema.parse(Object.fromEntries(request.query));
      return { status: 200, headers: noStore, jsonBody: await operation(identity, config) };
    } catch (error) {
      return failure(error, context);
    }
  }

  return {
    accountProfile(request: HttpRequest, context: InvocationContext) {
      return authenticated(request, context, async (identity, config) => {
        if (request.method === "PATCH") {
          const input = accountProfilePatchSchema.parse(await request.json());
          return dependencies.transaction(config, (client) => updateAccountProfile(client, identity, input));
        }
        return dependencies.transaction(config, (client) => getAccountProfile(client, identity));
      });
    },
    accountProfileMigrate(request: HttpRequest, context: InvocationContext) {
      return authenticated(request, context, async (identity, config) => {
        const input = accountProfileMigrationSchema.parse(await request.json());
        return dependencies.transaction(config, (client) => migrateAccountProfile(client, identity, input));
      });
    }
  };
}

export const { accountProfile, accountProfileMigrate } = createAccountProfileHandlers({
  authenticate, getConfig, transaction
});

app.http("accountProfile", {
  methods: ["GET", "PATCH"], authLevel: "anonymous", route: "profile", handler: accountProfile
});
app.http("accountProfileMigrate", {
  methods: ["POST"], authLevel: "anonymous", route: "profile/migrate", handler: accountProfileMigrate
});
