import type { PoolClient } from "pg";
import type { Config } from "./config.js";
import { transaction } from "./db.js";
import {
  clientPayload,
  type ClientPayload,
  decideSync,
  type ClientTransaction,
  type ServerTransaction,
  type StoredPayload,
  type StoredTransaction,
  toServerTransaction
} from "./models.js";
import { canonicalProjectIds } from "./projectModels.js";
import { retainedForeignAmount } from "./transactionCurrency.js";
import type { AuthenticatedUser } from "./auth.js";
import { normalizeEmail } from "./auth.js";
import { resolveLedgerAccess } from "./ledgerAccess.js";
import {
  activeProjectIdsForLedger,
  ProjectFeatureDisabledError,
  type ProjectClock,
  systemProjectClock,
  validateLedgerProjectIds
} from "./projectService.js";

interface StoredRow {
  sync_id: string;
  server_version: string;
  payload: StoredPayload;
  deleted_at_ms: string | null;
  recorded_by_user_id: string | null;
  recorded_by_display_name: string | null;
  recorded_by_email: string | null;
}

export interface SyncWriteOptions {
  projectsEnabled?: boolean;
  clock?: ProjectClock;
}

function rowToStored(row: StoredRow): StoredTransaction {
  return {
    syncId: row.sync_id,
    serverVersion: Number(row.server_version),
    payload: row.payload,
    deletedAt: row.deleted_at_ms === null ? null : Number(row.deleted_at_ms),
    recordedByUserId: row.recorded_by_user_id,
    recordedByDisplayName: row.recorded_by_display_name,
    recordedByEmail: row.recorded_by_email
  };
}

async function resolveStoredProjectIds(
  client: PoolClient,
  ledgerId: string,
  item: ClientTransaction,
  existing: StoredTransaction | undefined,
  options: SyncWriteOptions
): Promise<string[] | undefined> {
  const projectsEnabled = options.projectsEnabled ?? false;
  if (item.projectIds == null) {
    if (existing) {
      return existing.payload.projectIds;
    }
    if (!projectsEnabled) {
      return undefined;
    }
    const defaults = await activeProjectIdsForLedger(
      client,
      ledgerId,
      options.clock ?? systemProjectClock
    );
    return defaults.length ? defaults : undefined;
  }
  if (!projectsEnabled) {
    return item.projectIds;
  }
  return validateLedgerProjectIds(client, ledgerId, item.projectIds);
}

async function normalizeIncomingTransaction(
  client: PoolClient,
  ledgerId: string,
  item: ClientTransaction,
  existing: StoredTransaction | undefined,
  options: SyncWriteOptions
): Promise<ClientTransaction> {
  const foreignAmount = retainedForeignAmount(item, existing?.payload);
  if (foreignAmount !== item.foreignAmount) item = { ...item, foreignAmount };
  if (item.projectIds == null) {
    return item;
  }
  const projectsEnabled = options.projectsEnabled ?? false;
  const requestedProjectIds = canonicalProjectIds(item.projectIds);
  if (!projectsEnabled) {
    if (!requestedProjectIds.length) {
      return { ...item, projectIds: [] };
    }
    const existingProjectIds = canonicalProjectIds(existing?.payload.projectIds ?? []);
    if (existing && requestedProjectIds.length === existingProjectIds.length &&
        requestedProjectIds.every((value, index) => value === existingProjectIds[index])) {
      return { ...item, projectIds: existingProjectIds };
    }
    throw new ProjectFeatureDisabledError();
  }
  return {
    ...item,
    projectIds: await validateLedgerProjectIds(client, ledgerId, requestedProjectIds)
  };
}

function preserveRecordedBy(
  payload: ClientPayload,
  projectIds: string[] | undefined,
  existing: StoredTransaction | undefined,
  recordedBy: { userId: string; email: string }
): StoredPayload {
  const { projectIds: _incomingProjectIds, ...basePayload } = payload;
  const result: StoredPayload = {
    ...basePayload
  };
  if (projectIds !== undefined) {
    result.projectIds = projectIds;
  } else {
    delete result.projectIds;
  }
  if (existing) {
    if (existing.payload.recordedByUserId !== undefined) {
      result.recordedByUserId = existing.payload.recordedByUserId;
    }
    if (existing.payload.recordedByEmail !== undefined) {
      result.recordedByEmail = existing.payload.recordedByEmail;
    }
    return result;
  }
  return {
    ...result,
    recordedByUserId: recordedBy.userId,
    recordedByEmail: recordedBy.email
  };
}

async function queryStoredRows(
  client: PoolClient,
  whereClause: string,
  values: unknown[]
): Promise<StoredTransaction[]> {
  const result = await client.query<StoredRow>(
    `with selected as (
        select lt.sync_id, lt.server_version, lt.payload,
               case when lt.deleted_at is null then null
                    else floor(extract(epoch from lt.deleted_at) * 1000)::bigint
                end as deleted_at_ms,
               case when jsonb_typeof(lt.payload->'recordedByUserId') = 'string'
                      and lt.payload->>'recordedByUserId' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
                    then (lt.payload->>'recordedByUserId')::uuid
               end as recorded_by_user_id,
               case when jsonb_typeof(lt.payload->'recordedByEmail') = 'string'
                    then nullif(btrim(lt.payload->>'recordedByEmail'), '')
               end as recorded_by_email
          from ledger_transaction lt
         ${whereClause}
     )
     select selected.sync_id, selected.server_version, selected.payload,
            selected.deleted_at_ms,
            selected.recorded_by_user_id::text as recorded_by_user_id,
            profile.display_name as recorded_by_display_name,
            case when selected.recorded_by_user_id is not null
                 then coalesce(author.normalized_email, selected.recorded_by_email)
             end as recorded_by_email
       from selected
       left join app_user author on author.id = selected.recorded_by_user_id
       left join account_profile profile on profile.user_id = selected.recorded_by_user_id
       order by selected.server_version`,
    values
  );
  return result.rows.map(rowToStored);
}

async function findExisting(
  client: PoolClient,
  ledgerId: string,
  syncId: string
): Promise<StoredTransaction | undefined> {
  const rows = await queryStoredRows(
    client,
    `where lt.ledger_id = $1 and lt.sync_id = $2
      for update`,
    [ledgerId, syncId]
  );
  return rows[0];
}

async function writeTransaction(
  client: PoolClient,
  ledgerId: string,
  ownerId: string,
  recordedBy: { userId: string; email: string },
  item: ClientTransaction,
  existing: StoredTransaction | undefined,
  options: SyncWriteOptions,
  normalizedItem: ClientTransaction = item
): Promise<StoredTransaction> {
  const projectIds = await resolveStoredProjectIds(client, ledgerId, normalizedItem, existing, options);
  const payload = preserveRecordedBy(clientPayload(normalizedItem), projectIds, existing, recordedBy);
  const deletedAt =
    normalizedItem.deletedAt === null ? null : new Date(normalizedItem.deletedAt).toISOString();
  if (existing) {
    await client.query(
      `update ledger_transaction
          set payload = $3::jsonb, deleted_at = $4
        where ledger_id = $1 and sync_id = $2`,
      [ledgerId, normalizedItem.syncId, JSON.stringify(payload), deletedAt]
    );
  } else {
    await client.query(
      `insert into ledger_transaction
        (ledger_id, owner_id, sync_id, payload, deleted_at)
       values ($1, $2, $3, $4::jsonb, $5)`,
      [ledgerId, ownerId, normalizedItem.syncId, JSON.stringify(payload), deletedAt]
    );
  }
  return findExisting(client, ledgerId, normalizedItem.syncId).then((stored) => {
    if (!stored) {
      throw new Error("Stored transaction disappeared after write");
    }
    return stored;
  });
}

export interface PushResult {
  accepted: ServerTransaction[];
  conflicts: ServerTransaction[];
}

export class InvalidRecordedByError extends Error {
  constructor() {
    super("Requested recordedByUserId is not a participant of this ledger");
    this.name = "InvalidRecordedByError";
  }
}

async function resolveRecordedBy(
  client: PoolClient,
  ledgerId: string,
  defaultUserId: string,
  defaultEmail: string,
  requestedRecordedByUserId?: string | null
): Promise<{ userId: string; email: string }> {
  if (!requestedRecordedByUserId || requestedRecordedByUserId === defaultUserId) {
    return { userId: defaultUserId, email: defaultEmail };
  }
  const result = await client.query<{ user_id: string; email: string }>(
    `select u.id::text as user_id, u.normalized_email as email
       from app_user u
      where u.id = $2
        and (
          exists (select 1 from family_ledger fl where fl.id = $1 and fl.owner_id = $2)
          or exists (select 1 from ledger_member lm where lm.ledger_id = $1 and lm.member_id = $2)
        )
      limit 1`,
    [ledgerId, requestedRecordedByUserId]
  );
  const row = result.rows[0];
  if (!row) {
    throw new InvalidRecordedByError();
  }
  return { userId: row.user_id, email: normalizeEmail(row.email) };
}

export async function pushTransactionsWithClient(
  client: PoolClient,
  identity: AuthenticatedUser,
  items: ClientTransaction[],
  requestedLedgerId?: string,
  options: SyncWriteOptions = { projectsEnabled: false, clock: systemProjectClock },
  requestedRecordedByUserId?: string | null
): Promise<PushResult> {
  const { ledgerId, ownerId, userId } = await resolveLedgerAccess(
    client,
    identity,
    requestedLedgerId,
    true
  );
  const recordedBy = await resolveRecordedBy(
    client,
    ledgerId,
    userId,
    normalizeEmail(identity.email),
    requestedRecordedByUserId
  );
  const accepted: ServerTransaction[] = [];
  const conflicts: ServerTransaction[] = [];

  for (const item of items) {
    const existing = await findExisting(client, ledgerId, item.syncId);
    const normalizedItem = await normalizeIncomingTransaction(client, ledgerId, item, existing, options);
    const decision = decideSync(existing, normalizedItem);
    if (decision === "conflict") {
      conflicts.push(toServerTransaction(existing!));
    } else if (decision === "idempotent") {
      accepted.push(toServerTransaction(existing!));
    } else {
      accepted.push(toServerTransaction(
        await writeTransaction(
          client,
          ledgerId,
          ownerId,
          recordedBy,
          item,
          existing,
          options,
          normalizedItem
        )
      ));
    }
  }
  return { accepted, conflicts };
}

export async function pushTransactions(
  config: Config,
  identity: AuthenticatedUser,
  items: ClientTransaction[],
  requestedLedgerId?: string,
  requestedRecordedByUserId?: string | null
): Promise<PushResult> {
  return transaction(config, (client) =>
    pushTransactionsWithClient(client, identity, items, requestedLedgerId, {
      projectsEnabled: config.projectsEnabled,
      clock: systemProjectClock
    }, requestedRecordedByUserId)
  );
}

export interface PullResult {
  transactions: ServerTransaction[];
  nextCursor: number;
  hasMore: boolean;
}

export async function pullTransactionsWithClient(
  client: PoolClient,
  identity: AuthenticatedUser,
  cursor: number,
  limit: number,
  requestedLedgerId?: string
): Promise<PullResult> {
  const { ledgerId } = await resolveLedgerAccess(
    client,
    identity,
    requestedLedgerId,
    false
  );
  const rows = await queryStoredRows(
    client,
    `where lt.ledger_id = $1 and lt.server_version > $2
      order by lt.server_version
      limit $3`,
    [ledgerId, cursor, limit + 1]
  );
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  return {
    transactions: page.map(toServerTransaction),
    nextCursor: page.length
      ? page[page.length - 1].serverVersion
      : cursor,
    hasMore
  };
}

export async function pullTransactions(
  config: Config,
  identity: AuthenticatedUser,
  cursor: number,
  limit: number,
  requestedLedgerId?: string
): Promise<PullResult> {
  return transaction(config, (client) =>
    pullTransactionsWithClient(client, identity, cursor, limit, requestedLedgerId)
  );
}
