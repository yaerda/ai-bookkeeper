import type { PoolClient } from "pg";
import type { AuthenticatedUser } from "./auth.js";
import type { AiConfig } from "./aiConfig.js";
import { AiError } from "./aiErrors.js";
import type { AiAccess } from "./aiModels.js";
import { resolveLedgerAccess } from "./ledgerAccess.js";

export type AiLedgerAccess = Awaited<ReturnType<typeof resolveLedgerAccess>>;

export function aiAccessFor(access: AiLedgerAccess, config: AiConfig): AiAccess {
  const grants = {
    account: config.allowedAccountIds.has(access.userId),
    ledger: config.allowedLedgerIds.has(access.ledgerId)
  };
  const blockedReason = access.role !== "OWNER" && access.role !== "EDITOR" ? "READ_ONLY"
    : !config.enabled ? "SERVICE_DISABLED"
    : !config.configured ? "SERVICE_UNCONFIGURED"
    : !(grants.account || grants.ledger) ? "NOT_GRANTED" : null;
  return {
    accountId: access.userId, ledgerId: access.ledgerId, role: access.role,
    configured: config.configured, allowed: blockedReason === null,
    grants, blockedReason, limits: { ...config.limits }
  };
}

export async function authorizeAiExtraction(
  client: PoolClient,
  identity: AuthenticatedUser,
  ledgerId: string,
  config: AiConfig
): Promise<AiLedgerAccess> {
  const access = await resolveLedgerAccess(client, identity, ledgerId, true);
  const permission = aiAccessFor(access, config);
  if (permission.blockedReason === "SERVICE_DISABLED" || permission.blockedReason === "SERVICE_UNCONFIGURED") {
    throw new AiError(503, permission.blockedReason.toLowerCase(), "Image extraction has not been enabled and configured by the operator.");
  }
  if (!permission.allowed) {
    throw new AiError(403, "not_granted", "Ask the operator to enable your account or this ledger for image extraction.");
  }
  return access;
}
