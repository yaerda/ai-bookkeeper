import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import azureFunctions, {
  type HttpResponseInit,
  type InvocationContext
} from "@azure/functions";
import { PGlite } from "@electric-sql/pglite";
import type { PoolClient } from "pg";
import {
  createInventoryHandlers,
  type InventoryEndpointDependencies
} from "../src/functions/inventory.js";
import type { AuthenticatedUser } from "../src/shared/auth.js";
import type { Config } from "../src/shared/config.js";
import type { InventoryEntryDraft, InventoryUnlockResult } from "../src/shared/inventoryModels.js";
import type { InventoryPrivacyRuntime } from "../src/shared/inventoryPrivacy.js";
import { marketDate, stockMarketInfo, type StockQuoteRequest } from "../src/shared/stockModels.js";
import { dailyBarInstant } from "../src/shared/stockQuoteService.js";
import { updatePrivacySettings } from "../src/shared/privacyService.js";
import {
  alice, aliceId, bob, bobId, fastPrivacyRuntime
} from "./privacyTestSupport.js";

const { HttpRequest } = azureFunctions;
export { alice, aliceId, bob, bobId };
export const ledgerId = aliceId;
export const otherOwnedLedgerId = "55555555-5555-4555-8555-555555555555";
export const foreignLedgerId = bobId;
export const viewerId = "33333333-3333-4333-8333-333333333333";
export const outsiderId = "44444444-4444-4444-8444-444444444444";
export const entryId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
export const secondEntryId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
export const viewer: AuthenticatedUser = { ...alice, subject: "viewer", email: "viewer@example.test" };
export const outsider: AuthenticatedUser = { ...alice, subject: "outsider", email: "outsider@example.test" };
export const identities = { alice, bob, viewer, outsider };
export type Account = keyof typeof identities;
export const accountPasscodes = { alice: "2468", bob: "1357", viewer: "9753", outsider: "4321" };
export const migrationDirectory = resolve(fileURLToPath(new URL("..", import.meta.url)), "migrations");

export const basicDraft: InventoryEntryDraft = {
  personId: `user:${aliceId}`,
  name: "Main account",
  channelType: "BANK",
  channelName: "Household bank",
  assetClass: "DEPOSIT",
  currency: "CNY",
  balance: "100.00",
  insurance: null,
  position: null
};

const config: Config = {
  authIssuer: alice.issuer, authAudience: "test-audience", authScope: "sync.readwrite",
  authJwksUri: "https://issuer.example.test/keys",
  pgHost: "unused.example.test", pgDatabase: "unused", pgUser: "unused", pgPort: 5432
};

export class InventoryTestDatabase {
  readonly database = new PGlite();
  readonly calls: Array<{ transaction: number; text: string; values: unknown[] }> = [];
  readonly outcomes: Array<"commit" | "rollback"> = [];
  afterQuery: ((text: string, client: PoolClient) => void | Promise<void>) | undefined;
  private nextTransaction = 0;

  async initialize(through?: string) {
    for (const name of (await readdir(migrationDirectory))
      .filter((name) => name.endsWith(".sql") && (through === undefined || name <= through)).sort()) {
      await this.database.exec(await readFile(resolve(migrationDirectory, name), "utf8"));
    }
  }

  async reset() {
    this.afterQuery = undefined;
    await this.database.exec("truncate app_user cascade; select setval('inventory_revision_seq', 1, false)");
    await this.database.query(
      `insert into app_user (id, normalized_email) values ($1, $5), ($2, $5), ($3, $6), ($4, $7)`,
      [aliceId, bobId, viewerId, outsiderId, alice.email, viewer.email, outsider.email]
    );
    for (const [identity, id] of [
      [alice, aliceId], [bob, bobId], [viewer, viewerId], [outsider, outsiderId]
    ] as const) {
      await this.database.query(
        "insert into auth_principal (issuer, subject, user_id) values ($1, $2, $3)",
        [identity.issuer, identity.subject, id]
      );
    }
    await this.database.query(
      `insert into family_ledger (id, owner_id, is_default, mode)
       values ($1, $1, true, 'FAMILY'), ($2, $2, true, 'FAMILY'), ($3, $1, false, 'PERSONAL')`,
      [ledgerId, foreignLedgerId, otherOwnedLedgerId]
    );
    await this.database.query(
      `insert into ledger_member (ledger_id, owner_id, member_id, role)
       values ($1, $1, $2, 'EDITOR'), ($1, $1, $3, 'VIEWER')`,
      [ledgerId, bobId, viewerId]
    );
    this.calls.length = 0;
    this.outcomes.length = 0;
  }

  async transaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
    const transactionId = ++this.nextTransaction;
    try {
      const value = await this.database.transaction(async (transaction) => {
        const client = {
          query: async (text: string, values: unknown[] = []) => {
            this.calls.push({
              transaction: transactionId,
              text: text.replace(/\s+/g, " ").trim(),
              values: structuredClone(values)
            });
            const result = await transaction.query(text, values);
            await this.afterQuery?.(text, client);
            return {
              command: "", rowCount: result.rows.length || result.affectedRows || 0,
              oid: 0, fields: result.fields, rows: result.rows
            };
          }
        } as unknown as PoolClient;
        return operation(client);
      });
      this.outcomes.push("commit");
      return value;
    } catch (error) {
      this.outcomes.push("rollback");
      throw error;
    }
  }
}

export interface RequestOptions {
  body?: unknown;
  rawBody?: string;
  account?: Account | "unauthenticated";
  token?: string | null;
  id?: string;
}

export function inventoryRequest(method: string, path: string, options: RequestOptions = {}) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${options.account ?? "alice"}`
  };
  if (options.token !== undefined && options.token !== null) headers["X-Inventory-Grant"] = options.token;
  return new HttpRequest({
    method,
    url: `https://inventory.example.test/api/${path}`,
    headers,
    params: options.id === undefined ? {} : { id: options.id },
    body: options.rawBody !== undefined
      ? { string: options.rawBody }
      : options.body === undefined ? undefined : { string: JSON.stringify(options.body) }
  });
}

export function assertStatus(response: HttpResponseInit, status: number) {
  assert.equal(response.status, status, JSON.stringify(response.jsonBody));
  assert.equal(new Headers(response.headers).get("cache-control"), "no-store");
}

export async function inventoryFixture(db: InventoryTestDatabase, setupPrivacy = true) {
  const fast = fastPrivacyRuntime();
  fast.clock.now = Date.parse("2026-09-06T08:00:00Z");
  let nextToken = 0;
  const runtime: InventoryPrivacyRuntime = {
    now: () => fast.clock.now,
    createToken: () => createHash("sha256").update(`test-grant-${++nextToken}`).digest("base64url"),
    privacy: fast.runtime
  };
  if (setupPrivacy) {
    for (const account of Object.keys(identities) as Account[]) {
      const identity = identities[account];
      const result = await db.transaction((client) => updatePrivacySettings(client, identity, {
        version: 0, newPasscode: accountPasscodes[account], requireOnLogin: false, requireForIncome: true
      }, fast.runtime));
      assert.equal(result.ok, true);
    }
  }
  const logs: unknown[][] = [];
  const context = {
    warn: (...args: unknown[]) => logs.push(args),
    error: (...args: unknown[]) => logs.push(args)
  } as unknown as InvocationContext;
  const fxCalls: string[] = [];
  const stockCalls: StockQuoteRequest[] = [];
  const dependencies: InventoryEndpointDependencies = {
    getConfig: () => config,
    authenticate: async (authorization) => {
      const account = authorization?.replace(/^Bearer /, "") as Account;
      if (Object.hasOwn(identities, account)) return identities[account];
      throw new Error("private authentication failure");
    },
    transaction: (_config, operation) => db.transaction(operation),
    privacyRuntime: runtime,
    getFxRates: async (month) => {
      fxCalls.push(month);
      return {
        base: "CNY", source: "ECB reference rates via Frankfurter v1",
        requestedDate: "2026-09-06", date: "2026-09-04",
        rates: { CNY: "1", HKD: "1.1683", USD: "0.14901" }
      };
    },
    getStockQuote: async (request) => {
      stockCalls.push(structuredClone(request));
      const info = stockMarketInfo[request.market];
      const historical = request.month < marketDate(fast.clock.now, info.timeZone).slice(0, 7);
      return {
        ...request, ...info, unitPrice: "100.25",
        quotedAt: historical ? dailyBarInstant(`${request.month}-28`, info.timeZone)
          : new Date(fast.clock.now - 3_600_000).toISOString(),
        fetchedAt: new Date(fast.clock.now).toISOString(), source: "Deterministic public quote fixture",
        name: "Public test instrument", kind: historical ? "MONTH_END" : "LATEST", delayMinutes: null
      };
    }
  };
  const handlers = createInventoryHandlers(dependencies);
  const unlock = async (account: Account = "alice") => {
    const response = await handlers.inventoryUnlock(inventoryRequest("POST", "inventory/unlock", {
      account, body: { passcode: accountPasscodes[account], version: 1 }
    }), context);
    assertStatus(response, 200);
    return (response.jsonBody as InventoryUnlockResult).grant.token;
  };
  return { db, runtime, clock: fast.clock, fast, logs, context, dependencies, handlers, unlock, fxCalls, stockCalls };
}
