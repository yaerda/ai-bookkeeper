create table if not exists project_definition (
    id uuid primary key default gen_random_uuid(),
    name text not null,
    created_by_user_id uuid not null references app_user(id),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    constraint project_definition_name_not_blank
        check (btrim(name) <> '')
);

create table if not exists project_ledger_binding (
    project_id uuid not null references project_definition(id) on delete cascade,
    ledger_id uuid not null references family_ledger(id) on delete cascade,
    enabled boolean not null,
    start_date date,
    end_date date,
    version bigint not null default 1,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now(),
    primary key (project_id, ledger_id),
    constraint project_binding_date_order
        check (start_date is null or end_date is null or start_date <= end_date)
);

create index if not exists project_ledger_binding_by_ledger
    on project_ledger_binding (ledger_id);

create index if not exists project_ledger_binding_active_defaults
    on project_ledger_binding (ledger_id, enabled, start_date, end_date);
