import type { PoolClient } from "pg";
import type { AuthenticatedUser } from "./auth.js";
import {
  InventoryError,
  inventoryRevisionConflict
} from "./inventoryErrors.js";
import {
  inventoryMonthSchema,
  inventoryUuidSchema,
  type InventoryDeleteInput,
  type InventoryEntry,
  type InventoryEntryDraft,
  type InventoryHistory,
  type InventoryHistoryGroup,
  type InventoryPatchPersonInput,
  type InventoryPerson,
  type InventoryPutInput,
  type InventorySnapshot
} from "./inventoryModels.js";
import { validateInventoryGrant } from "./inventoryPrivacy.js";
import { LedgerAccessDeniedError, resolveLedgerAccess } from "./ledgerAccess.js";
import {
  stockPositionBalance, stockPriceSchema, stockSharesSchema, stockQuoteUnavailable, validateRequestedQuote,
  type StockMarket, type StockPosition, type StockQuote
} from "./stockModels.js";

export interface InventoryScope {
  identity: AuthenticatedUser;
  ledgerId: string;
  token: string | null;
}
type Access = Awaited<ReturnType<typeof resolveLedgerAccess>>;
interface ProfileRow {
  id: string;
  name: string;
  active: boolean;
  version: number;
}
interface EntryRow {
  entry_id: string;
  source_month: string;
  revision: string;
  person_user_id: string | null;
  person_profile_id: string | null;
  name: string;
  channel_type: InventoryEntryDraft["channelType"];
  channel_name: string;
  asset_class: InventoryEntryDraft["assetClass"];
  lending_direction: InventoryEntry["lendingDirection"];
  currency: InventoryEntryDraft["currency"];
  balance: string | null;
  note: string | null;
  premium_start_year: number | null;
  premium_years: number | null;
  premium_month: number | null;
  annual_premium: string | null;
  benefit_start_year: number | null;
  benefit_years: number | null;
  benefit_month: number | null;
  annual_benefit: string | null;
  removed: boolean;
  updated_at: Date | string;
  stock_market: StockMarket | null;
  stock_symbol: string | null;
  stock_shares: string | null;
  stock_unit_price: string | null;
  stock_quote_month: string | null;
  stock_quoted_at: Date | string | null;
  stock_fetched_at: Date | string | null;
  stock_quote_source: string | null;
  stock_quote_name: string | null;
  stock_quote_kind: StockQuote["kind"] | null;
  stock_delay_minutes: number | null;
  stock_time_zone: StockQuote["timeZone"] | null;
}

const entryColumns = `entry_id, to_char(month, 'YYYY-MM') as source_month,
  revision::text, person_user_id, person_profile_id, name, channel_type, channel_name,
  asset_class, lending_direction, currency, balance::text, note, premium_start_year, premium_years, premium_month,
  annual_premium::text, benefit_start_year, benefit_years, benefit_month,
  annual_benefit::text, removed, updated_at, stock_market, stock_symbol,
  stock_shares::text, stock_unit_price::text, to_char(stock_quote_month, 'YYYY-MM') as stock_quote_month,
  stock_quoted_at, stock_fetched_at, stock_quote_source, stock_quote_name,
  stock_quote_kind, stock_delay_minutes, stock_time_zone`;

export async function authorizeInventory(
  client: PoolClient,
  scope: InventoryScope,
  mode: "read" | "write" | "owner",
  now: () => number = Date.now
): Promise<Access> {
  const ledgerId = inventoryUuidSchema.parse(scope.ledgerId);
  const userId = await validateInventoryGrant(client, scope.identity, scope.token, now);
  const access = await resolveLedgerAccess(client, scope.identity, ledgerId, mode !== "read");
  if (access.userId !== userId || (mode === "owner" && access.role !== "OWNER")) {
    throw new LedgerAccessDeniedError();
  }
  return access;
}

async function lockInventoryLedger(client: PoolClient, ledgerId: string, readOnly = false) {
  await client.query(
    `select ${readOnly ? "pg_advisory_xact_lock_shared" : "pg_advisory_xact_lock"}(
       hashtextextended(jsonb_build_array('monthly_inventory', $1::text)::text, 0)
     )`,
    [ledgerId]
  );
}

async function lockedInventoryAccess(
  client: PoolClient,
  scope: InventoryScope,
  mode: "read" | "write" | "owner",
  now: () => number
): Promise<Access> {
  const access = await authorizeInventory(client, scope, mode, now);
  await lockInventoryLedger(client, access.ledgerId, mode === "read");
  // A queued request may outlive its grant or the actor's earlier ledger role.
  return authorizeInventory(client, scope, mode, now);
}

function profilePerson(row: ProfileRow): InventoryPerson {
  return { id: `profile:${row.id}`, kind: "PROFILE", name: row.name, active: row.active, version: row.version };
}

function rowPersonId(row: EntryRow): string {
  return row.person_user_id !== null
    ? `user:${row.person_user_id}`
    : `profile:${row.person_profile_id}`;
}

function entryFor(row: EntryRow, month: string): InventoryEntry {
  const revision = Number(row.revision);
  if (!Number.isSafeInteger(revision) || revision < 1) {
    throw new Error("Invalid stored inventory revision");
  }
  return {
    id: row.entry_id,
    month,
    sourceMonth: row.source_month,
    carried: month !== row.source_month,
    revision,
    updatedAt: new Date(row.updated_at).toISOString(),
    personId: rowPersonId(row),
    name: row.name,
    channelType: row.channel_type,
    channelName: row.channel_name,
    assetClass: row.asset_class,
    lendingDirection: row.lending_direction,
    currency: row.currency,
    balance: row.balance,
    note: row.note,
    position: row.stock_market === null ? null : {
      market: row.stock_market, symbol: row.stock_symbol!, shares: stockSharesSchema.parse(row.stock_shares),
      quote: {
        market: row.stock_market, symbol: row.stock_symbol!, month: row.stock_quote_month!,
        currency: row.currency, unitPrice: stockPriceSchema.parse(row.stock_unit_price),
        quotedAt: new Date(row.stock_quoted_at!).toISOString(),
        fetchedAt: new Date(row.stock_fetched_at!).toISOString(),
        source: row.stock_quote_source!, name: row.stock_quote_name,
        kind: row.stock_quote_kind!, delayMinutes: row.stock_delay_minutes, timeZone: row.stock_time_zone!
      }
    },
    insurance: row.premium_start_year === null ? null : {
      premiumStartYear: row.premium_start_year,
      premiumYears: row.premium_years,
      premiumMonth: row.premium_month!,
      annualPremium: row.annual_premium!,
      benefitStartYear: row.benefit_start_year,
      benefitYears: row.benefit_years,
      benefitMonth: row.benefit_month!,
      annualBenefit: row.annual_benefit
    }
  };
}

async function listPeople(
  client: PoolClient,
  access: Access,
  month: string
): Promise<InventoryPerson[]> {
  const users = await client.query<{ id: string; name: string; active: boolean }>(
    `with current_users as (
       select owner_id as id from family_ledger where id = $1
       union select member_id as id from ledger_member where ledger_id = $1
     ), visible_users as (
       select id from current_users
       union select person_user_id from inventory_entry
         where ledger_id = $1 and month <= $2::date and person_user_id is not null
       union select $3::uuid
     )
     select u.id, coalesce(profile.display_name, u.normalized_email) as name, (c.id is not null) as active
       from visible_users v join app_user u on u.id = v.id
       left join current_users c on c.id = u.id
       left join account_profile profile on profile.user_id = u.id
      order by u.normalized_email, u.id`,
    [access.ledgerId, `${month}-01`, access.userId]
  );
  const profiles = await client.query<ProfileRow>(
    `select id, name, active, version from inventory_person
      where ledger_id = $1 order by name, id`,
    [access.ledgerId]
  );
  return [
    ...users.rows.map((row): InventoryPerson => ({
      id: `user:${row.id}`, kind: "USER", name: row.name, active: row.active, version: null
    })),
    ...profiles.rows.map(profilePerson)
  ];
}

export async function getInventorySnapshot(
  client: PoolClient,
  scope: InventoryScope,
  requestedMonth: string,
  now: () => number = Date.now
): Promise<InventorySnapshot> {
  const month = inventoryMonthSchema.parse(requestedMonth);
  const access = await lockedInventoryAccess(client, scope, "read", now);
  const result = await client.query<EntryRow>(
    `select ${entryColumns} from (
       select distinct on (entry_id) * from inventory_entry
        where ledger_id = $1 and month <= $2::date
        order by entry_id, month desc
     ) effective where not removed order by entry_id`,
    [access.ledgerId, `${month}-01`]
  );
  return {
    ledgerId: access.ledgerId,
    month,
    currentPersonId: `user:${access.userId}`,
    role: access.role,
    people: await listPeople(client, access, month),
    entries: result.rows.map((row) => entryFor(row, month))
  };
}

function profileConflict(): InventoryError {
  return new InventoryError(409, "person_conflict", "This person has changed. Refresh the people list and try again.");
}

function rethrowProfileError(error: unknown): never {
  const databaseError = error as { code?: unknown; constraint?: unknown } | null;
  if (databaseError?.code === "23505" && databaseError.constraint === "inventory_person_ledger_name_key") {
    throw new InventoryError(409, "person_exists", "A person with this name already exists in this ledger, possibly archived.");
  }
  throw error;
}

export async function createInventoryPerson(
  client: PoolClient,
  scope: InventoryScope,
  name: string,
  now: () => number = Date.now
): Promise<{ person: InventoryPerson }> {
  const access = await lockedInventoryAccess(client, scope, "owner", now);
  try {
    const result = await client.query<ProfileRow>(
      `insert into inventory_person (ledger_id, name) values ($1, $2)
       returning id, name, active, version`,
      [access.ledgerId, name]
    );
    return { person: profilePerson(result.rows[0]) };
  } catch (error) {
    rethrowProfileError(error);
  }
}

export async function patchInventoryPerson(
  client: PoolClient,
  scope: InventoryScope,
  requestedId: string,
  input: InventoryPatchPersonInput,
  now: () => number = Date.now
): Promise<{ person: InventoryPerson }> {
  const id = inventoryUuidSchema.parse(requestedId);
  const access = await lockedInventoryAccess(client, scope, "owner", now);
  try {
    const result = await client.query<ProfileRow>(
      `update inventory_person
          set name = $3, active = $4, version = version + 1, updated_at = clock_timestamp()
        where ledger_id = $1 and id = $2 and version = $5 and version < 2147483647
        returning id, name, active, version`,
      [access.ledgerId, id, input.name, input.active, input.version]
    );
    if (!result.rows[0]) throw profileConflict();
    return { person: profilePerson(result.rows[0]) };
  } catch (error) {
    rethrowProfileError(error);
  }
}

async function effectiveEntry(
  client: PoolClient, ledgerId: string, id: string, month: string
): Promise<EntryRow | undefined> {
  const result = await client.query<EntryRow>(
    `select ${entryColumns} from inventory_entry
      where ledger_id = $1 and entry_id = $2 and month <= $3::date
      order by month desc limit 1`,
    [ledgerId, id, `${month}-01`]
  );
  return result.rows[0];
}

async function validatePerson(
  client: PoolClient,
  access: Access,
  personId: string,
  current: EntryRow | undefined
) {
  // Reviewing an existing row may retain an archived profile or a departed member.
  if (current && rowPersonId(current) === personId) return;
  const [kind, id] = personId.split(":");
  if (kind === "user" && id === access.ownerId) return;
  const result = kind === "profile"
    ? await client.query(
      `select id from inventory_person where ledger_id = $1 and id = $2 and active for share`,
      [access.ledgerId, id]
    )
    : await client.query(
      `select member_id from ledger_member where ledger_id = $1 and member_id = $2 for share`,
      [access.ledgerId, id]
    );
  if (!result.rows.length) {
    throw new InventoryError(400, "invalid_person", "Choose an active person belonging to this ledger.");
  }
}

async function writeSnapshot(
  client: PoolClient,
  ledgerId: string,
  id: string,
  month: string,
  draft: Omit<InventoryEntryDraft, "position" | "note"> & {
    position?: StockPosition | null;
    note: string | null;
  },
  removed: boolean
): Promise<InventoryEntry> {
  const [kind, personId] = draft.personId.split(":");
  const plan = draft.insurance;
  const position = draft.position;
  const quote = position?.quote;
  const result = await client.query<EntryRow>(
    `insert into inventory_entry (
       ledger_id, month, entry_id, person_user_id, person_profile_id, name,
       channel_type, channel_name, asset_class, currency, balance,
       premium_start_year, premium_years, premium_month, annual_premium,
       benefit_start_year, benefit_years, benefit_month, annual_benefit, removed,
       stock_market, stock_symbol, stock_shares, stock_unit_price, stock_quote_month,
       stock_quoted_at, stock_fetched_at, stock_quote_source, stock_quote_name,
       stock_quote_kind, stock_delay_minutes, stock_time_zone, note, lending_direction
     ) values (
       $1, $2::date, $3, $4, $5, $6, $7, $8, $9, $10, $11,
       $12, $13, $14, $15, $16, $17, $18, $19, $20,
       $21, $22, $23, $24, $25::date, $26, $27, $28, $29, $30, $31, $32, $33, $34
     )
     on conflict (ledger_id, month, entry_id) do update
       set person_user_id = excluded.person_user_id, person_profile_id = excluded.person_profile_id,
           name = excluded.name, channel_type = excluded.channel_type, channel_name = excluded.channel_name,
           asset_class = excluded.asset_class, currency = excluded.currency, balance = excluded.balance,
           premium_start_year = excluded.premium_start_year, premium_years = excluded.premium_years,
           premium_month = excluded.premium_month, annual_premium = excluded.annual_premium,
           benefit_start_year = excluded.benefit_start_year, benefit_years = excluded.benefit_years,
           benefit_month = excluded.benefit_month, annual_benefit = excluded.annual_benefit,
           removed = excluded.removed, revision = excluded.revision, updated_at = excluded.updated_at,
           stock_market = excluded.stock_market, stock_symbol = excluded.stock_symbol,
           stock_shares = excluded.stock_shares, stock_unit_price = excluded.stock_unit_price,
           stock_quote_month = excluded.stock_quote_month, stock_quoted_at = excluded.stock_quoted_at,
           stock_fetched_at = excluded.stock_fetched_at, stock_quote_source = excluded.stock_quote_source,
           stock_quote_name = excluded.stock_quote_name, stock_quote_kind = excluded.stock_quote_kind,
           stock_delay_minutes = excluded.stock_delay_minutes, stock_time_zone = excluded.stock_time_zone,
           note = excluded.note, lending_direction = excluded.lending_direction
     returning ${entryColumns}`,
    [
      ledgerId, `${month}-01`, id, kind === "user" ? personId : null,
      kind === "profile" ? personId : null, draft.name, draft.channelType, draft.channelName,
      draft.assetClass, draft.currency, draft.balance, plan?.premiumStartYear ?? null,
      plan?.premiumYears ?? null, plan?.premiumMonth ?? null, plan?.annualPremium ?? null,
      plan?.benefitStartYear ?? null, plan?.benefitYears ?? null, plan?.benefitMonth ?? null,
      plan?.annualBenefit ?? null, removed, position?.market ?? null, position?.symbol ?? null,
      position?.shares ?? null, quote?.unitPrice ?? null, quote ? `${quote.month}-01` : null,
      quote?.quotedAt ?? null, quote?.fetchedAt ?? null, quote?.source ?? null,
      quote?.name ?? null, quote?.kind ?? null, quote?.delayMinutes ?? null, quote?.timeZone ?? null,
      draft.note, draft.lendingDirection ?? null
    ]
  );
  return entryFor(result.rows[0], month);
}

async function inventoryWriteContext(
  client: PoolClient,
  scope: InventoryScope,
  requestedId: string,
  input: InventoryPutInput,
  now: () => number = Date.now
): Promise<{ id: string; access: Access; current: EntryRow | undefined }> {
  const id = inventoryUuidSchema.parse(requestedId);
  const access = await lockedInventoryAccess(client, scope, "write", now);
  const current = await effectiveEntry(client, access.ledgerId, id, input.month);
  if (input.expectedRevision === 0) {
    const anySnapshot = await client.query(
      `select 1 from inventory_entry where ledger_id = $1 and entry_id = $2 limit 1`,
      [access.ledgerId, id]
    );
    if (anySnapshot.rows.length) throw inventoryRevisionConflict();
  } else if (!current || current.removed || Number(current.revision) !== input.expectedRevision) {
    throw inventoryRevisionConflict();
  }
  if (input.position === undefined && current && current.stock_market !== null) {
    throw new InventoryError(
      409, "client_refresh_required", "This entry contains a stock position. Refresh your client before editing it."
    );
  }
  if (input.lendingDirection === undefined && current?.lending_direction != null) {
    throw new InventoryError(
      409, "client_refresh_required", "This entry contains lending data. Refresh your client before editing it."
    );
  }
  await validatePerson(client, access, input.personId, current);
  return { id, access, current };
}

export async function prepareInventoryEntryWrite(
  client: PoolClient, scope: InventoryScope, id: string, input: InventoryPutInput, now: () => number = Date.now
): Promise<void> {
  await inventoryWriteContext(client, scope, id, input, now);
}

export async function putInventoryEntry(
  client: PoolClient,
  scope: InventoryScope,
  requestedId: string,
  input: InventoryPutInput,
  now: () => number = Date.now,
  serverQuote?: StockQuote
): Promise<{ entry: InventoryEntry }> {
  const { id, access, current } = await inventoryWriteContext(client, scope, requestedId, input, now);
  let position: StockPosition | null = null;
  if (input.position) {
    if (!serverQuote) throw stockQuoteUnavailable();
    const quote = validateRequestedQuote(serverQuote, {
      market: input.position.market, symbol: input.position.symbol, month: input.month
    }, now());
    position = { ...input.position, quote };
  }
  const draft = {
    ...input, position,
    note: input.note === undefined ? current?.note ?? null : input.note,
    balance: position ? stockPositionBalance(position.shares, position.quote.unitPrice) : input.balance
  };
  return { entry: await writeSnapshot(client, access.ledgerId, id, input.month, draft, false) };
}

export async function confirmInventoryEntry(
  client: PoolClient, scope: InventoryScope, requestedId: string,
  input: InventoryDeleteInput, now: () => number = Date.now
): Promise<{ entry: InventoryEntry }> {
  const id = inventoryUuidSchema.parse(requestedId);
  const access = await lockedInventoryAccess(client, scope, "write", now);
  const current = await effectiveEntry(client, access.ledgerId, id, input.month);
  if (!current || current.removed || Number(current.revision) !== input.expectedRevision) {
    throw inventoryRevisionConflict();
  }
  return { entry: await writeSnapshot(client, access.ledgerId, id, input.month, entryFor(current, input.month), false) };
}

export async function deleteInventoryEntry(
  client: PoolClient,
  scope: InventoryScope,
  requestedId: string,
  input: InventoryDeleteInput,
  now: () => number = Date.now
): Promise<{ removed: true }> {
  const id = inventoryUuidSchema.parse(requestedId);
  const access = await lockedInventoryAccess(client, scope, "write", now);
  const current = await effectiveEntry(client, access.ledgerId, id, input.month);
  if (!current || current.removed || Number(current.revision) !== input.expectedRevision) {
    throw inventoryRevisionConflict();
  }
  await writeSnapshot(client, access.ledgerId, id, input.month, entryFor(current, input.month), true);
  return { removed: true };
}

export async function getInventoryHistory(
  client: PoolClient, scope: InventoryScope, requestedMonth: string,
  groupBy?: "CHANNEL", now: () => number = Date.now
): Promise<InventoryHistory> {
  const month = inventoryMonthSchema.parse(requestedMonth);
  const access = await lockedInventoryAccess(client, scope, "read", now);
  const values = [access.ledgerId, `${month}-01`];
  const points = await client.query<{ month: string; participants: string[] }>(
    `with points as (
       select generate_series(greatest(date '1900-01-01', $2::date - interval '11 months'),
         $2::date, interval '1 month')::date as month
     )
     select to_char(p.month, 'YYYY-MM') as month, array(
       select distinct case when h.person_user_id is not null then 'user:' || h.person_user_id
         else 'profile:' || h.person_profile_id end
       from inventory_entry h where h.ledger_id = $1 and h.month <= p.month order by 1
     ) as participants from points p order by p.month`,
    values
  );
  const groups = await client.query<{
    month: string; person_id: string; asset_class: InventoryEntryDraft["assetClass"];
    channel_type: InventoryEntryDraft["channelType"] | null;
    currency: InventoryEntryDraft["currency"]; total: string | null; values: string[];
    count: string; confirmed: string; carried: string; unvalued: string;
  }>(
    `with points as (
       select generate_series(greatest(date '1900-01-01', $2::date - interval '11 months'),
         $2::date, interval '1 month')::date as month
     )
     select to_char(p.month, 'YYYY-MM') as month,
       case when e.person_user_id is not null then 'user:' || e.person_user_id
         else 'profile:' || e.person_profile_id end as person_id,
       e.asset_class, e.currency,
       case when $3::boolean then e.channel_type else null end as channel_type,
       sum(case when e.lending_direction = 'BORROWED' then -e.balance else e.balance end)::text as total,
       coalesce(array_agg(
         (case when e.lending_direction = 'BORROWED' then -e.balance else e.balance end)::text order by e.entry_id
       ) filter (where e.balance is not null), array[]::text[]) as values,
       count(*)::text as count,
       count(*) filter (where e.month = p.month)::text as confirmed,
       count(*) filter (where e.month < p.month)::text as carried,
       count(*) filter (where e.balance is null)::text as unvalued
     from points p cross join lateral (
       select distinct on (entry_id) * from inventory_entry
        where ledger_id = $1 and month <= p.month order by entry_id, month desc
     ) e where not e.removed
     group by p.month, e.person_user_id, e.person_profile_id, e.asset_class, e.currency,
       case when $3::boolean then e.channel_type else null end
     order by p.month, person_id, e.asset_class, e.currency, channel_type`,
    [...values, groupBy === "CHANNEL"]
  );
  const safeCount = (value: string) => {
    const count = Number(value);
    if (!Number.isSafeInteger(count) || count < 0) throw new Error("Invalid inventory history count");
    return count;
  };
  const mapped = new Map<string, InventoryHistoryGroup[]>();
  for (const row of groups.rows) {
    const group: InventoryHistoryGroup = {
      personId: row.person_id, assetClass: row.asset_class, currency: row.currency,
      ...(row.channel_type === null ? {} : { channelType: row.channel_type }),
      total: row.total, values: row.values,
      count: safeCount(row.count), confirmed: safeCount(row.confirmed),
      carried: safeCount(row.carried), unvalued: safeCount(row.unvalued)
    };
    const bucket = mapped.get(row.month) ?? [];
    bucket.push(group);
    mapped.set(row.month, bucket);
  }
  return { ledgerId: access.ledgerId, month, ...(groupBy ? { groupBy } : {}), points: points.rows.map((point) => ({
    ...point, groups: mapped.get(point.month) ?? []
  })) };
}
