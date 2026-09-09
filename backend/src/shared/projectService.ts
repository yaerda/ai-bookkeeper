import type { PoolClient } from "pg";
import type { AuthenticatedUser } from "./auth.js";
import { resolveLedgerAccess, type LedgerRole, LedgerAccessDeniedError } from "./ledgerAccess.js";
import { resolveUser } from "./users.js";
import {
  canonicalProjectIds,
  MAX_PROJECT_SCOPE_LEDGERS,
  MAX_TRANSACTION_PROJECT_IDS,
  type ProjectBinding,
  type ProjectStatsLedger,
  PROJECT_TIME_ZONE
} from "./projectModels.js";

export interface ProjectClock {
  now(): number;
}

export const systemProjectClock: ProjectClock = {
  now: () => Date.now()
};

export class ProjectFeatureDisabledError extends Error {
  constructor() {
    super("Projects are disabled");
  }
}

export class ProjectBindingVersionConflictError extends Error {
  constructor() {
    super("Project binding version conflict");
  }
}

export class ProjectValidationError extends Error {
  constructor(message: string) {
    super(message);
  }
}

interface WritableLedgerRow {
  ledger_id: string;
  owner_id: string;
  role: LedgerRole;
  ledger_name: string;
}

interface ProjectBindingRow {
  project_id: string;
  ledger_id: string;
  name: string;
  enabled: boolean;
  start_date: string | null;
  end_date: string | null;
  version: string;
  role: LedgerRole;
  ledger_name: string;
}

interface ProjectDefinitionRow {
  id: string;
  name: string;
}

interface ProjectStatsRow {
  project_id: string;
  name: string;
  ledger_id: string;
  ledger_name: string;
  transaction_count: string;
  income: string;
  expense: string;
  balance: string;
}

function addDecimalStrings(values: readonly string[]): string {
  let scale = 0;
  const normalized = values.map((value) => {
    const trimmed = value.trim();
    const negative = trimmed.startsWith("-");
    const absolute = negative ? trimmed.slice(1) : trimmed;
    const [whole, fraction = ""] = absolute.split(".");
    scale = Math.max(scale, fraction.length);
    return { negative, whole: whole || "0", fraction };
  });
  const total = normalized.reduce((sum, value) => {
    const digits = `${value.whole}${value.fraction.padEnd(scale, "0")}`.replace(/^0+(?=\d)/, "");
    const magnitude = BigInt(digits || "0");
    return sum + (value.negative ? -magnitude : magnitude);
  }, 0n);
  const negative = total < 0n;
  const absolute = negative ? -total : total;
  const digits = absolute.toString().padStart(scale + 1, "0");
  const whole = scale === 0 ? digits : digits.slice(0, -scale) || "0";
  const fraction = scale === 0 ? "" : digits.slice(-scale).replace(/0+$/, "");
  return `${negative ? "-" : ""}${whole}${fraction ? `.${fraction}` : ""}`;
}

function projectDay(clock: ProjectClock): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: PROJECT_TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date(clock.now()));
  const get = (type: "year" | "month" | "day") =>
    parts.find((part) => part.type === type)?.value;
  const year = get("year");
  const month = get("month");
  const day = get("day");
  if (!year || !month || !day) {
    throw new Error("Could not resolve project day");
  }
  return `${year}-${month}-${day}`;
}

function bindingActive(
  binding: Pick<ProjectBindingRow, "enabled" | "start_date" | "end_date">,
  today: string
): boolean {
  return binding.enabled &&
    (binding.start_date === null || binding.start_date <= today) &&
    (binding.end_date === null || binding.end_date >= today);
}

function canEdit(role: LedgerRole): boolean {
  return role === "OWNER" || role === "EDITOR";
}

function toBinding(row: ProjectBindingRow, today: string): ProjectBinding {
  return {
    projectId: row.project_id,
    ledgerId: row.ledger_id,
    name: row.name,
    enabled: row.enabled,
    startDate: row.start_date,
    endDate: row.end_date,
    timeZone: PROJECT_TIME_ZONE,
    version: Number(row.version),
    active: bindingActive(row, today),
    canEdit: canEdit(row.role)
  };
}

async function ensureDefaultLedger(client: PoolClient, userId: string): Promise<void> {
  await client.query(
    `insert into family_ledger (id, owner_id, is_default)
     values ($1, $1, true)
     on conflict (id) do nothing`,
    [userId]
  );
}

function uniqueConstraint(error: unknown, ...constraints: string[]): boolean {
  const databaseError = error as { code?: unknown; constraint?: unknown } | null;
  return databaseError?.code === "23505" &&
    typeof databaseError.constraint === "string" &&
    constraints.includes(databaseError.constraint);
}

async function lockProjectConfiguration(client: PoolClient): Promise<void> {
  // Cross-owner "all ledgers" changes must not acquire the same ledger locks in opposite role order.
  await client.query("select pg_advisory_xact_lock(742919, 13)");
}

async function lockOwnedWritableLedgers(
  client: PoolClient,
  userId: string,
  targetLedgerIds?: readonly string[]
): Promise<WritableLedgerRow[]> {
  const values: unknown[] = [userId];
  const filter = targetLedgerIds
    ? ` and fl.id in (${placeholders(targetLedgerIds, 2)})`
    : "";
  if (targetLedgerIds) {
    values.push(...targetLedgerIds);
  }
  const result = await client.query<WritableLedgerRow>(
    `select fl.id as ledger_id, fl.owner_id, 'OWNER'::text as role, fl.name as ledger_name
       from family_ledger fl
      where fl.owner_id = $1
        and fl.deleted_at is null${filter}
      for update of fl`,
    values
  );
  return result.rows;
}

async function lockEditorWritableLedgers(
  client: PoolClient,
  userId: string,
  targetLedgerIds?: readonly string[]
): Promise<WritableLedgerRow[]> {
  const values: unknown[] = [userId];
  const filter = targetLedgerIds
    ? ` and fl.id in (${placeholders(targetLedgerIds, 2)})`
    : "";
  if (targetLedgerIds) {
    values.push(...targetLedgerIds);
  }
  const result = await client.query<WritableLedgerRow>(
    `select fl.id as ledger_id, fl.owner_id, lm.role, fl.name as ledger_name
       from ledger_member lm
       join family_ledger fl on fl.id = lm.ledger_id
      where lm.member_id = $1
        and lm.role = 'EDITOR'
        and fl.deleted_at is null${filter}
      for update of fl, lm`,
    values
  );
  return result.rows;
}

async function lockWritableLedgersByUserId(
  client: PoolClient,
  userId: string,
  targetLedgerIds?: readonly string[]
): Promise<WritableLedgerRow[]> {
  const normalizedTargets = targetLedgerIds
    ? canonicalProjectIds(targetLedgerIds)
    : undefined;
  if (normalizedTargets && normalizedTargets.length > MAX_PROJECT_SCOPE_LEDGERS) {
    throw new ProjectValidationError("Too many ledgers were requested.");
  }

  const ledgers = new Map<string, WritableLedgerRow>();
  for (const row of await lockOwnedWritableLedgers(client, userId, normalizedTargets)) {
    ledgers.set(row.ledger_id, row);
  }
  for (const row of await lockEditorWritableLedgers(client, userId, normalizedTargets)) {
    ledgers.set(row.ledger_id, row);
  }
  const rows = [...ledgers.values()].sort((left, right) => left.ledger_id.localeCompare(right.ledger_id));
  if (normalizedTargets) {
    if (rows.length !== normalizedTargets.length) {
      throw new LedgerAccessDeniedError();
    }
  } else if (rows.length > MAX_PROJECT_SCOPE_LEDGERS) {
    throw new ProjectValidationError("Too many writable ledgers are in scope.");
  }
  return rows;
}

async function lockWritableLedgers(
  client: PoolClient,
  identity: AuthenticatedUser,
  targetLedgerIds?: readonly string[]
): Promise<{ userId: string; ledgers: WritableLedgerRow[] }> {
  const userId = await resolveUser(client, identity);
  await ensureDefaultLedger(client, userId);
  return {
    userId,
    ledgers: await lockWritableLedgersByUserId(client, userId, targetLedgerIds)
  };
}

async function lockEditableVisibleProject(
  client: PoolClient,
  userId: string,
  projectId: string
): Promise<void> {
  const owned = await client.query<{ project_id: string }>(
    `select pb.project_id
       from project_ledger_binding pb
       join family_ledger fl on fl.id = pb.ledger_id
      where pb.project_id = $2
        and fl.owner_id = $1
        and fl.deleted_at is null
      limit 1
      for update of pb, fl`,
    [userId, projectId]
  );
  if (owned.rowCount) {
    return;
  }
  const editable = await client.query<{ project_id: string }>(
    `select pb.project_id
       from project_ledger_binding pb
       join family_ledger fl on fl.id = pb.ledger_id
       join ledger_member lm on lm.ledger_id = fl.id and lm.member_id = $1
      where pb.project_id = $2
        and lm.role = 'EDITOR'
        and fl.deleted_at is null
      limit 1
      for update of pb, fl, lm`,
    [userId, projectId]
  );
  if (!editable.rowCount) {
    throw new LedgerAccessDeniedError();
  }
}

function placeholders(values: readonly unknown[], startAt = 1): string {
  return values.map((_, index) => `$${startAt + index}`).join(", ");
}

async function queryAccessibleProjectBindings(
  client: PoolClient,
  userId: string,
  projectId: string,
  requestedLedgerId?: string
): Promise<ProjectBindingRow[]> {
  const values: unknown[] = [userId, projectId];
  let ledgerFilter = "";
  if (requestedLedgerId) {
    values.push(requestedLedgerId);
    ledgerFilter = " and pb.ledger_id = $3";
  }
  const result = await client.query<ProjectBindingRow>(
    `select pb.project_id, pb.ledger_id, pd.name, pb.enabled,
            pb.start_date::text as start_date, pb.end_date::text as end_date,
            pb.version::text as version,
            case when fl.owner_id = $1 then 'OWNER'::text else lm.role end as role,
            fl.name as ledger_name
       from project_ledger_binding pb
       join project_definition pd on pd.id = pb.project_id
       join family_ledger fl on fl.id = pb.ledger_id
       left join ledger_member lm
         on lm.ledger_id = fl.id and lm.member_id = $1
      where pb.project_id = $2
        and fl.deleted_at is null
        and (fl.owner_id = $1 or lm.member_id is not null)${ledgerFilter}
      order by lower(pd.name), pb.project_id, fl.name, pb.ledger_id`,
    values
  );
  return result.rows;
}

async function readBindingForUpdate(
  client: PoolClient,
  projectId: string,
  ledgerId: string
): Promise<ProjectBindingRow | undefined> {
  const result = await client.query<ProjectBindingRow>(
    `select pb.project_id, pb.ledger_id, pd.name, pb.enabled,
            pb.start_date::text as start_date, pb.end_date::text as end_date,
            pb.version::text as version,
            'OWNER'::text as role,
            fl.name as ledger_name
       from project_ledger_binding pb
       join project_definition pd on pd.id = pb.project_id
       join family_ledger fl on fl.id = pb.ledger_id
      where pb.project_id = $1
        and pb.ledger_id = $2
        and fl.deleted_at is null
      for update of pb`,
    [projectId, ledgerId]
  );
  return result.rows[0];
}

async function findDefinition(
  client: PoolClient,
  projectId: string
): Promise<ProjectDefinitionRow | undefined> {
  const result = await client.query<ProjectDefinitionRow>(
    `select id, name
       from project_definition
      where id = $1`,
    [projectId]
  );
  return result.rows[0];
}

export async function listProjectsForLedger(
  client: PoolClient,
  identity: AuthenticatedUser,
  ledgerId: string,
  clock: ProjectClock = systemProjectClock
) {
  const access = await resolveLedgerAccess(client, identity, ledgerId, false);
  const result = await client.query<ProjectBindingRow>(
    `select pb.project_id, pb.ledger_id, pd.name, pb.enabled,
            pb.start_date::text as start_date, pb.end_date::text as end_date,
            pb.version::text as version,
            $2::text as role,
            fl.name as ledger_name
       from project_ledger_binding pb
       join project_definition pd on pd.id = pb.project_id
       join family_ledger fl on fl.id = pb.ledger_id
      where pb.ledger_id = $1
        and fl.deleted_at is null
      order by lower(pd.name), pb.project_id`,
    [ledgerId, access.role]
  );
  const today = projectDay(clock);
  return {
    ledgerId,
    role: access.role,
    projects: result.rows.map((row) => toBinding(row, today))
  };
}

export async function createProject(
  client: PoolClient,
  identity: AuthenticatedUser,
  input: {
    name: string;
    ledgerIds?: string[];
    enabled: boolean;
    startDate: string | null;
    endDate: string | null;
  },
  clock: ProjectClock = systemProjectClock
) {
  await lockProjectConfiguration(client);
  const writable = await lockWritableLedgers(client, identity, input.ledgerIds);
  const targetLedgerIds = writable.ledgers.map((ledger) => ledger.ledger_id);
  if (!targetLedgerIds.length) {
    throw new ProjectValidationError("At least one writable ledger is required");
  }
  await lockWritableLedgersByUserId(client, writable.userId, targetLedgerIds);

  const created = await client.query<ProjectDefinitionRow>(
    `insert into project_definition (name, created_by_user_id)
     values ($1, $2)
     returning id, name`,
    [input.name, writable.userId]
  );
  const definition = created.rows[0];
  for (const ledgerId of targetLedgerIds) {
    await client.query(
      `insert into project_ledger_binding
         (project_id, ledger_id, enabled, start_date, end_date)
       values ($1, $2, $3, $4::date, $5::date)`,
      [definition.id, ledgerId, input.enabled, input.startDate, input.endDate]
    );
  }

  await lockWritableLedgersByUserId(client, writable.userId, targetLedgerIds);
  const today = projectDay(clock);
  const rows = await queryAccessibleProjectBindings(client, writable.userId, definition.id);
  return {
    projectId: definition.id,
    name: definition.name,
    ledgers: rows
      .filter((row) => targetLedgerIds.includes(row.ledger_id))
      .map((row) => toBinding(row, today))
  };
}

export async function getProjectScope(
  client: PoolClient,
  identity: AuthenticatedUser,
  projectId: string,
  clock: ProjectClock = systemProjectClock
) {
  const userId = await resolveUser(client, identity);
  const rows = await queryAccessibleProjectBindings(client, userId, projectId);
  if (!rows.length) {
    throw new LedgerAccessDeniedError();
  }
  const today = projectDay(clock);
  return {
    projectId,
    name: rows[0].name,
    ledgers: rows.map((row) => toBinding(row, today))
  };
}

export async function updateProjectBinding(
  client: PoolClient,
  identity: AuthenticatedUser,
  projectId: string,
  ledgerId: string,
  input: {
    version: number;
    enabled: boolean;
    startDate: string | null;
    endDate: string | null;
  },
  clock: ProjectClock = systemProjectClock
) {
  await lockProjectConfiguration(client);
  const writable = await lockWritableLedgers(client, identity, [ledgerId]);
  const targetLedger = writable.ledgers[0];
  const definition = await findDefinition(client, projectId);
  if (!definition) {
    throw new LedgerAccessDeniedError();
  }

  const existing = await readBindingForUpdate(client, projectId, ledgerId);
  if (existing) {
    if (Number(existing.version) !== input.version) {
      throw new ProjectBindingVersionConflictError();
    }
    const updated = await client.query<ProjectBindingRow>(
      `update project_ledger_binding
          set enabled = $3,
              start_date = $4::date,
              end_date = $5::date,
              version = version + 1,
              updated_at = now()
        where project_id = $1
          and ledger_id = $2
      returning project_id, ledger_id, $6::text as name, enabled,
                start_date::text as start_date, end_date::text as end_date,
                version::text as version, $7::text as role, $8::text as ledger_name`,
      [
        projectId,
        ledgerId,
        input.enabled,
        input.startDate,
        input.endDate,
        definition.name,
        targetLedger.role,
        existing.ledger_name
      ]
    );
    await lockWritableLedgersByUserId(client, writable.userId, [ledgerId]);
    const returned = await queryAccessibleProjectBindings(client, writable.userId, projectId, ledgerId);
    if (!returned.length || !canEdit(returned[0].role)) {
      throw new LedgerAccessDeniedError();
    }
    return toBinding(updated.rows[0], projectDay(clock));
  }

  if (input.version !== 0) {
    throw new ProjectBindingVersionConflictError();
  }
  await lockEditableVisibleProject(client, writable.userId, projectId);

  try {
    const inserted = await client.query<ProjectBindingRow>(
      `insert into project_ledger_binding
         (project_id, ledger_id, enabled, start_date, end_date)
       values ($1, $2, $3, $4::date, $5::date)
       returning project_id, ledger_id, $6::text as name, enabled,
                 start_date::text as start_date, end_date::text as end_date,
                 version::text as version, $7::text as role, $8::text as ledger_name`,
      [
        projectId,
        ledgerId,
        input.enabled,
        input.startDate,
        input.endDate,
        definition.name,
        targetLedger.role,
        targetLedger.ledger_name
      ]
    );
    await lockWritableLedgersByUserId(client, writable.userId, [ledgerId]);
    const returned = await queryAccessibleProjectBindings(client, writable.userId, projectId, ledgerId);
    if (!returned.length || !canEdit(returned[0].role)) {
      throw new LedgerAccessDeniedError();
    }
    return toBinding(inserted.rows[0], projectDay(clock));
  } catch (error) {
    if (uniqueConstraint(error, "project_ledger_binding_pkey")) {
      throw new ProjectBindingVersionConflictError();
    }
    throw error;
  }
}

export async function activeProjectIdsForLedger(
  client: PoolClient,
  ledgerId: string,
  clock: ProjectClock = systemProjectClock
): Promise<string[]> {
  const today = projectDay(clock);
  const result = await client.query<{ project_id: string }>(
    `select project_id
       from project_ledger_binding
      where ledger_id = $1
        and enabled
        and (start_date is null or start_date <= $2::date)
        and (end_date is null or end_date >= $2::date)
      order by project_id
      limit $3`,
    [ledgerId, today, MAX_TRANSACTION_PROJECT_IDS + 1]
  );
  if (result.rows.length > MAX_TRANSACTION_PROJECT_IDS) {
    throw new ProjectValidationError("Too many active projects are configured for automatic defaults.");
  }
  return result.rows.map((row) => row.project_id);
}

export async function validateLedgerProjectIds(
  client: PoolClient,
  ledgerId: string,
  projectIds: readonly string[]
): Promise<string[]> {
  const canonical = canonicalProjectIds(projectIds);
  if (!canonical.length) {
    return [];
  }
  const result = await client.query<{ project_id: string }>(
    `select project_id
       from project_ledger_binding
      where ledger_id = $1
        and project_id in (${placeholders(canonical, 2)})`,
    [ledgerId, ...canonical]
  );
  const allowed = canonicalProjectIds(result.rows.map((row) => row.project_id));
  if (allowed.length !== canonical.length) {
    throw new ProjectValidationError("Project is not associated with this ledger");
  }
  return allowed;
}

export async function getProjectStats(
  client: PoolClient,
  identity: AuthenticatedUser,
  projectId: string,
  requestedLedgerId?: string
): Promise<{
  projectId: string;
  name: string;
  currency: "CNY";
  transactionCount: number;
  income: string;
  expense: string;
  balance: string;
  ledgers: ProjectStatsLedger[];
}> {
  const userId = await resolveUser(client, identity);
  const params: unknown[] = [userId, projectId];
  const ledgerFilter = requestedLedgerId
    ? " and pb.ledger_id = $3"
    : "";
  if (requestedLedgerId) {
    params.push(requestedLedgerId);
  }
  const aggregates = await client.query<ProjectStatsRow>(
    `select pb.project_id, pd.name, fl.id as ledger_id, fl.name as ledger_name,
            count(lt.sync_id)::text as transaction_count,
            coalesce(sum(case when lt.payload->>'type' = 'INCOME'
                              then (lt.payload->>'amount')::numeric
                              else 0::numeric end), 0)::text as income,
            coalesce(sum(case when lt.payload->>'type' = 'EXPENSE'
                              then (lt.payload->>'amount')::numeric
                              else 0::numeric end), 0)::text as expense,
            coalesce(sum(case when lt.payload->>'type' = 'INCOME'
                              then (lt.payload->>'amount')::numeric
                              when lt.payload->>'type' = 'EXPENSE'
                              then -((lt.payload->>'amount')::numeric)
                              else 0::numeric end), 0)::text as balance
       from project_ledger_binding pb
       join project_definition pd on pd.id = pb.project_id
       join family_ledger fl
         on fl.id = pb.ledger_id
        and fl.deleted_at is null
       left join ledger_member lm
         on lm.ledger_id = fl.id and lm.member_id = $1::uuid
       left join ledger_transaction lt
         on lt.ledger_id = fl.id
        and lt.deleted_at is null
        and exists (
          select 1
            from jsonb_array_elements_text(
              case when jsonb_typeof(lt.payload->'projectIds') = 'array'
                   then lt.payload->'projectIds'
                   else '[]'::jsonb
              end
            ) project(project_id)
           where project.project_id = $2::text
        )
      where pb.project_id = $2::uuid
        and (fl.owner_id = $1::uuid or lm.member_id is not null)${ledgerFilter.replace("$3", "$3::uuid")}
      group by pb.project_id, pd.name, fl.id, fl.name
      order by fl.name, fl.id`,
    params
  );
  if (!aggregates.rowCount) {
    throw new LedgerAccessDeniedError();
  }
  const ledgers = aggregates.rows.map((row) => ({
    ledgerId: row.ledger_id,
    ledgerName: row.ledger_name,
    transactionCount: Number(row.transaction_count),
    income: row.income,
    expense: row.expense,
    balance: row.balance
  }));
  return {
    projectId,
    name: aggregates.rows[0].name,
    currency: "CNY",
    transactionCount: ledgers.reduce((sum, ledger) => sum + ledger.transactionCount, 0),
    income: addDecimalStrings(ledgers.map((ledger) => ledger.income)),
    expense: addDecimalStrings(ledgers.map((ledger) => ledger.expense)),
    balance: addDecimalStrings(ledgers.map((ledger) => ledger.balance)),
    ledgers
  };
}
