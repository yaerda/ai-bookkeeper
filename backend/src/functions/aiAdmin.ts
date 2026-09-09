import azureFunctions, {
  type HttpFunctionOptions,
  type HttpRequest,
  type HttpResponseInit,
  type InvocationContext
} from "@azure/functions";
import { z } from "zod";
import { aiUuidSchema } from "../shared/aiConfig.js";
import { AiError } from "../shared/aiErrors.js";
import { readAiBytes, withAiDeadline } from "../shared/aiStreams.js";
import { normalizeEmail } from "../shared/auth.js";
import { getConfig } from "../shared/config.js";
import { query } from "../shared/db.js";

const { app } = azureFunctions;
const noStore = { "Cache-Control": "no-store" };
export const aiAdminBodyLimit = 4096;
const maxMatches = 100;

const normalizedEmailSchema = z.string().max(320).transform(normalizeEmail).pipe(z.email().max(254));
export const aiAdminResolveAccountsSchema = z.object({
  emails: z.array(normalizedEmailSchema).min(1).max(10)
    .refine((emails) => new Set(emails).size === emails.length)
}).strict();

export interface AiAdminAccountResolution {
  results: Array<{
    email: string;
    accounts: Array<{ accountId: string; displayName: string | null }>;
  }>;
}

const accountRowSchema = z.object({
  email: z.email().max(254),
  account_id: aiUuidSchema,
  display_name: z.string().max(50).nullable()
}).strict();
type AccountRow = z.infer<typeof accountRowSchema>;

export const aiAdminAccountResolutionSql = `select distinct
    u.normalized_email as email, u.id as account_id, p.display_name
  from app_user u
  join auth_principal ap on ap.user_id = u.id and ap.issuer = $2
  left join account_profile p on p.user_id = u.id
  where u.normalized_email = any($1::text[])
  order by u.normalized_email, u.id
  limit 101`;

export interface AiAdminEndpointDependencies {
  getConfig: typeof getConfig;
  query: typeof query;
  requestTimeoutMs?: number;
}

function invalidRequest(): AiError {
  return new AiError(400, "invalid_request", "Submit only an emails array containing one to ten distinct, valid email addresses.");
}

async function readRequest(request: HttpRequest, timeoutMs: number): Promise<string[]> {
  if (request.method !== "POST" || [...request.query].length !== 0) throw invalidRequest();
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get("content-type") ?? "") ||
      ![null, "identity"].includes(request.headers.get("content-encoding"))) throw invalidRequest();
  const tooLarge = () => new AiError(413, "request_too_large", "The account-resolution request exceeds the allowed size.");
  const length = request.headers.get("content-length");
  if (length !== null) {
    if (!/^\d+$/.test(length)) throw invalidRequest();
    if (Number(length) > aiAdminBodyLimit) {
      void request.body?.cancel().catch(() => undefined);
      throw tooLarge();
    }
  }
  try {
    const bytes = await withAiDeadline(timeoutMs, (signal) => readAiBytes(request.body, aiAdminBodyLimit, signal, tooLarge));
    const input: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    return aiAdminResolveAccountsSchema.parse(input).emails;
  } catch (error) {
    if (error instanceof AiError) throw error;
    throw invalidRequest();
  }
}

function resolution(emails: string[], rows: AccountRow[]): AiAdminAccountResolution {
  if (rows.length > maxMatches) {
    throw new AiError(503, "account_resolution_limit_exceeded", "Too many account matches to resolve safely. Leave grants unchanged and investigate the ambiguity.");
  }
  const groups = new Map(emails.map((email) =>
    [email, new Map<string, { accountId: string; displayName: string | null }>()]
  ));
  for (const candidate of rows) {
    const row = accountRowSchema.parse(candidate);
    const accounts = groups.get(row.email);
    if (!accounts) throw new Error("Unexpected account resolution result");
    const previous = accounts.get(row.account_id);
    if (previous && previous.displayName !== row.display_name) throw new Error("Inconsistent account resolution result");
    accounts.set(row.account_id, { accountId: row.account_id, displayName: row.display_name });
  }
  return {
    results: emails.map((email) => ({
      email,
      accounts: [...groups.get(email)!.values()].sort((left, right) => left.accountId.localeCompare(right.accountId))
    }))
  };
}

export function createAiAdminResolveAccounts(dependencies: AiAdminEndpointDependencies) {
  return async (request: HttpRequest, context: InvocationContext): Promise<HttpResponseInit> => {
    // Authorization is the Azure Functions host's master-key gate, never an app JWT or function key.
    try {
      const emails = await readRequest(request, dependencies.requestTimeoutMs ?? 15_000);
      const config = dependencies.getConfig();
      if (!config.authIssuer) throw new Error("Missing configured account issuer");
      const matches = await dependencies.query<AccountRow>(config, aiAdminAccountResolutionSql, [emails, config.authIssuer]);
      return { status: 200, headers: noStore, jsonBody: resolution(emails, matches.rows) };
    } catch (error) {
      if (error instanceof AiError) {
        return { status: error.status, headers: noStore, jsonBody: { error: error.code, message: error.message } };
      }
      context.error("AI account metadata resolution failed");
      return {
        status: 503, headers: noStore,
        jsonBody: { error: "account_resolution_unavailable", message: "Account metadata could not be resolved safely. Leave grants unchanged and try again later." }
      };
    }
  };
}

export const aiAdminResolveAccounts = createAiAdminResolveAccounts({ getConfig, query });
export const aiAdminResolveAccountsRegistration = Object.freeze({
  methods: ["POST"],
  authLevel: "admin",
  route: "ai/admin/resolve-accounts",
  handler: aiAdminResolveAccounts
} satisfies HttpFunctionOptions);

// The Functions SDK adds binding properties to its options object during registration.
app.http("aiAdminResolveAccounts", {
  ...aiAdminResolveAccountsRegistration,
  methods: [...aiAdminResolveAccountsRegistration.methods]
});
