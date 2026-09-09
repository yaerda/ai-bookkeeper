import { z } from "zod";

export const aiUuidSchema = z.uuid().transform((value) => value.toLowerCase());
export const aiQuotaTable = "aibookkeeperaiquota";

export interface AiLimits {
  maxImageBytes: number;
  maxPixels: number;
  maxItems: number;
  perAccountDaily: number;
  perLedgerDaily: number;
  globalDaily: number;
}

export const defaultAiLimits: Readonly<AiLimits> = Object.freeze({
  maxImageBytes: 4 * 1024 * 1024,
  maxPixels: 12_000_000,
  maxItems: 50,
  perAccountDaily: 20,
  perLedgerDaily: 50,
  globalDaily: 100
});

export interface AiConfig {
  enabled: boolean;
  configured: boolean;
  allowedAccountIds: ReadonlySet<string>;
  allowedLedgerIds: ReadonlySet<string>;
  limits: AiLimits;
  endpoint: string;
  deployment: string;
  tableEndpoint: string;
  tableName: typeof aiQuotaTable;
  credentialMode: "managed-identity" | "azure-cli";
  outputTokens: number;
  modelTimeoutMs: number;
  maxResponseBytes: number;
  requestTimeoutMs: number;
}

export function parseAiAllowlist(value: string | undefined): ReadonlySet<string> {
  if (value === undefined || value.trim() === "") return new Set();
  if (value.length > 40_000) throw new Error("Invalid AI grant configuration");
  const ids = value.split(",").map((part) => aiUuidSchema.parse(part.trim()));
  if (ids.length > 1000) throw new Error("Invalid AI grant configuration");
  return new Set(ids);
}

function integer(
  env: NodeJS.ProcessEnv, name: string, fallback: number, minimum: number, maximum: number
): number {
  const raw = env[name]?.trim();
  if (raw === undefined) return fallback;
  if (!/^(0|[1-9]\d*)$/.test(raw)) throw new Error("Invalid AI configuration");
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error("Invalid AI configuration");
  }
  return value;
}

function endpoint(value: string | undefined, host: RegExp): string {
  if (!value?.trim()) return "";
  const url = new URL(value.trim());
  if (url.protocol !== "https:" || !host.test(url.hostname) || url.port ||
      url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error("Invalid AI endpoint configuration");
  }
  return url.origin;
}

export function getAiConfig(env: NodeJS.ProcessEnv = process.env): AiConfig {
  const fallback: AiConfig = {
    enabled: env.AI_ENABLED?.trim() === "true",
    configured: false,
    allowedAccountIds: new Set(),
    allowedLedgerIds: new Set(),
    limits: { ...defaultAiLimits },
    endpoint: "",
    deployment: "",
    tableEndpoint: "",
    tableName: aiQuotaTable,
    credentialMode: "managed-identity",
    outputTokens: 6000,
    modelTimeoutMs: 60_000,
    maxResponseBytes: 262_144,
    requestTimeoutMs: 15_000
  };
  try {
    if (env.AI_ENABLED !== undefined && !["true", "false"].includes(env.AI_ENABLED.trim())) {
      throw new Error("Invalid AI configuration");
    }
    const mode = env.AI_CREDENTIAL_MODE?.trim() ?? "managed-identity";
    const onAzure = Boolean(env.WEBSITE_INSTANCE_ID || env.WEBSITE_HOSTNAME || env.IDENTITY_ENDPOINT);
    if ((mode !== "managed-identity" && mode !== "azure-cli") || (onAzure && mode !== "managed-identity")) {
      throw new Error("Invalid AI credential configuration");
    }
    if (env.AI_QUOTA_TABLE !== undefined && env.AI_QUOTA_TABLE.trim() !== aiQuotaTable) {
      throw new Error("Invalid AI table configuration");
    }
    const deployment = env.AI_OPENAI_DEPLOYMENT?.trim() ?? "";
    if (deployment && !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(deployment)) {
      throw new Error("Invalid AI deployment configuration");
    }
    const result: AiConfig = {
      ...fallback,
      allowedAccountIds: parseAiAllowlist(env.AI_ALLOWED_ACCOUNT_IDS),
      allowedLedgerIds: parseAiAllowlist(env.AI_ALLOWED_LEDGER_IDS),
      credentialMode: mode,
      endpoint: endpoint(env.AI_OPENAI_ENDPOINT, /^[a-z0-9-]+\.openai\.azure\.com$/),
      deployment,
      tableEndpoint: endpoint(env.AI_QUOTA_TABLE_ENDPOINT, /^[a-z0-9]{3,24}\.table\.core\.windows\.net$/),
      limits: {
        maxImageBytes: integer(env, "AI_MAX_IMAGE_BYTES", defaultAiLimits.maxImageBytes, 1024, 8 * 1024 * 1024),
        maxPixels: integer(env, "AI_MAX_PIXELS", defaultAiLimits.maxPixels, 1, 24_000_000),
        maxItems: integer(env, "AI_MAX_ITEMS", defaultAiLimits.maxItems, 1, 50),
        perAccountDaily: integer(env, "AI_PER_ACCOUNT_DAILY", defaultAiLimits.perAccountDaily, 1, 1000),
        perLedgerDaily: integer(env, "AI_PER_LEDGER_DAILY", defaultAiLimits.perLedgerDaily, 1, 5000),
        globalDaily: integer(env, "AI_GLOBAL_DAILY", defaultAiLimits.globalDaily, 1, 10_000)
      },
      outputTokens: integer(env, "AI_OUTPUT_TOKENS", fallback.outputTokens, 1000, 12_000),
      modelTimeoutMs: integer(env, "AI_MODEL_TIMEOUT_MS", fallback.modelTimeoutMs, 1000, 120_000),
      maxResponseBytes: integer(env, "AI_MAX_RESPONSE_BYTES", fallback.maxResponseBytes, 16_384, 1_048_576),
      requestTimeoutMs: integer(env, "AI_REQUEST_TIMEOUT_MS", fallback.requestTimeoutMs, 1000, 30_000)
    };
    result.configured = Boolean(result.endpoint && result.deployment && result.tableEndpoint);
    return result;
  } catch {
    // Invalid AI settings must neither authorize spending nor break ordinary app routes.
    return fallback;
  }
}
