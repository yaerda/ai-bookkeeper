import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { TableClient, type TableEntity, type TransactionAction } from "@azure/data-tables";
import { aiUuidSchema, type AiConfig, type AiLimits } from "./aiConfig.js";
import { getAiCredential } from "./aiCredential.js";
import { AiError } from "./aiErrors.js";
import { withAiDeadline } from "./aiStreams.js";

export const aiQuotaPartition = "aiquota-v1";
export interface AiQuotaEntity extends TableEntity {
  kind: "counter" | "reservation";
  count?: number;
  day?: string;
  reservedAt?: string;
  ledgerHash?: string;
  etag?: string;
}
export interface AiQuotaStore {
  read(rowKey: string, signal: AbortSignal): Promise<AiQuotaEntity | undefined>;
  commit(actions: TransactionAction[], signal: AbortSignal): Promise<void>;
}
export interface AiQuotaInput {
  accountId: string;
  ledgerId: string;
  requestId: string;
  limits: Pick<AiLimits, "perAccountDaily" | "perLedgerDaily" | "globalDaily">;
}
export interface AiQuotaDependencies {
  store: AiQuotaStore;
  now: () => number;
  pause?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
  maxAttempts?: number;
  timeoutMs?: number;
}

function unavailable(): AiError {
  return new AiError(503, "quota_unavailable", "The attempt limit could not be checked safely. Please try again later.");
}

function duplicate(): AiError {
  return new AiError(
    409, "request_already_submitted",
    "This request was already reserved. Wait for the original response. If it was lost, explicitly start a new attempt; drafts are not stored on the server."
  );
}

function status(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("statusCode" in error)) return undefined;
  return typeof error.statusCode === "number" ? error.statusCode : undefined;
}

export function aiQuotaHash(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

export function createAiQuotaReservation(dependencies: AiQuotaDependencies) {
  const pause = dependencies.pause ?? (async (ms, signal) => { await sleep(ms, undefined, { signal }); });
  const maximumAttempts = Math.min(8, Math.max(1, dependencies.maxAttempts ?? 5));
  return async (input: AiQuotaInput): Promise<void> => {
    try {
      const accountId = aiUuidSchema.parse(input.accountId);
      const ledgerId = aiUuidSchema.parse(input.ledgerId);
      const requestId = aiUuidSchema.parse(input.requestId);
      const caps = [input.limits.perAccountDaily, input.limits.perLedgerDaily, input.limits.globalDaily];
      if (caps.some((cap) => !Number.isSafeInteger(cap) || cap < 1 || cap > 10_000)) throw unavailable();
      const accountHash = aiQuotaHash(`account:${accountId}`);
      const ledgerHash = aiQuotaHash(`ledger:${ledgerId}`);
      // This key deliberately excludes both the day and ledger: retries cannot evade deduplication.
      const requestKey = `request:${aiQuotaHash(`${accountId}:${requestId}`)}`;
      await withAiDeadline(dependencies.timeoutMs ?? 10_000, async (signal) => {
        for (let attempt = 0; attempt < maximumAttempts; attempt++) {
          signal.throwIfAborted();
          if (await dependencies.store.read(requestKey, signal)) throw duplicate();
          const now = dependencies.now();
          const day = new Date(now).toISOString().slice(0, 10);
          const keys = [`day:${day}:account:${accountHash}`, `day:${day}:ledger:${ledgerHash}`, `day:${day}:global`];
          const counters = await Promise.all(keys.map((key) => dependencies.store.read(key, signal)));
          const actions: TransactionAction[] = [["create", {
            partitionKey: aiQuotaPartition, rowKey: requestKey, kind: "reservation",
            day, reservedAt: new Date(now).toISOString(), ledgerHash
          }]];
          for (let index = 0; index < counters.length; index++) {
            const previous = counters[index];
            if (previous && (previous.kind !== "counter" || !Number.isSafeInteger(previous.count) ||
                previous.count! < 0 || typeof previous.etag !== "string" || !previous.etag || previous.etag === "*")) {
              throw unavailable();
            }
            const count = previous?.count ?? 0;
            if (count >= caps[index]) {
              const tomorrow = Date.parse(`${day}T00:00:00Z`) + 86_400_000;
              throw new AiError(429, "daily_limit_reached", "The daily image extraction attempt limit has been reached.",
                Math.max(1, Math.ceil((tomorrow - dependencies.now()) / 1000)));
            }
            const entity = { partitionKey: aiQuotaPartition, rowKey: keys[index], kind: "counter", count: count + 1 };
            actions.push(previous ? ["update", entity, "Replace", { etag: previous.etag }] : ["create", entity]);
          }
          signal.throwIfAborted();
          try {
            await dependencies.store.commit(actions, signal);
            signal.throwIfAborted();
            return;
          } catch (error) {
            if (status(error) !== 409 && status(error) !== 412) throw error;
            if (attempt + 1 < maximumAttempts) await pause(Math.min(160, 10 * 2 ** attempt), signal);
          }
        }
        // A winning concurrent request may have committed the same reservation on the last conflict.
        if (await dependencies.store.read(requestKey, signal)) throw duplicate();
        throw unavailable();
      });
    } catch (error) {
      if (error instanceof AiError) throw error;
      throw unavailable();
    }
  };
}

export function tableAiQuotaStore(client: Pick<TableClient, "getEntity" | "submitTransaction">): AiQuotaStore {
  return {
    async read(rowKey, signal) {
      try {
        const result = await client.getEntity<AiQuotaEntity>(aiQuotaPartition, rowKey, {
          abortSignal: signal, queryOptions: { select: ["kind", "count"] }
        });
        return { ...result, partitionKey: aiQuotaPartition, rowKey };
      } catch (error) {
        if (status(error) === 404 && !(typeof error === "object" && error !== null &&
            "code" in error && error.code === "TableNotFound")) return undefined;
        throw error;
      }
    },
    async commit(actions, signal) {
      const result = await client.submitTransaction(actions, { abortSignal: signal });
      if (result.subResponses.length !== actions.length ||
          result.subResponses.some((response) => response.status < 200 || response.status >= 300)) {
        throw unavailable();
      }
    }
  };
}

let cachedStore: { key: string; store: AiQuotaStore } | undefined;
export function reserveAzureAiQuota(config: AiConfig, input: AiQuotaInput): Promise<void> {
  if (!config.enabled || !config.configured) return Promise.reject(unavailable());
  const key = JSON.stringify([config.tableEndpoint, config.tableName, config.credentialMode]);
  if (cachedStore?.key !== key) {
    const client = new TableClient(config.tableEndpoint, config.tableName, getAiCredential(config.credentialMode), {
      retryOptions: { maxRetries: 0 }
    });
    cachedStore = { key, store: tableAiQuotaStore(client) };
  }
  return createAiQuotaReservation({ store: cachedStore.store, now: Date.now })(input);
}
