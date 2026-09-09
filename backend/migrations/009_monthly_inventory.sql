create sequence if not exists inventory_revision_seq
    as bigint minvalue 1 maxvalue 9007199254740991 no cycle;

create table if not exists inventory_person (
    id uuid primary key default gen_random_uuid(),
    ledger_id uuid not null references family_ledger(id),
    name text not null check (
        char_length(name) between 1 and 100 and name = btrim(name)
        and name !~ '[[:cntrl:]]'
    ),
    active boolean not null default true,
    version integer not null default 1 check (version >= 1),
    created_at timestamptz not null default clock_timestamp(),
    updated_at timestamptz not null default clock_timestamp(),
    unique (ledger_id, id)
);

create unique index if not exists inventory_person_ledger_name_key
    on inventory_person (ledger_id, lower(name));

create table if not exists inventory_entry (
    ledger_id uuid not null references family_ledger(id),
    month date not null check (
        month between date '1900-01-01' and date '2200-12-01'
        and extract(day from month) = 1
    ),
    entry_id uuid not null,
    revision bigint not null default nextval('inventory_revision_seq')
        check (revision between 1 and 9007199254740991),
    person_user_id uuid references app_user(id),
    person_profile_id uuid,
    name text not null check (
        char_length(name) between 1 and 100 and name = btrim(name)
        and name !~ '[[:cntrl:]]'
    ),
    channel_type text not null
        check (channel_type in ('WECHAT', 'ALIPAY', 'BANK', 'BROKER', 'INSURANCE', 'OTHER')),
    channel_name text not null check (
        char_length(channel_name) between 1 and 100 and channel_name = btrim(channel_name)
        and channel_name !~ '[[:cntrl:]]'
    ),
    asset_class text not null check (asset_class in ('DEPOSIT', 'WEALTH', 'INVESTMENT')),
    currency text not null default 'CNY' check (currency in ('CNY', 'HKD', 'USD')),
    balance numeric(18, 2) check (balance >= 0 and balance <= 99999999999999.99),
    premium_start_year integer,
    premium_years integer,
    premium_month integer,
    annual_premium numeric(18, 2),
    benefit_start_year integer,
    benefit_years integer,
    benefit_month integer,
    annual_benefit numeric(18, 2),
    removed boolean not null default false,
    updated_at timestamptz not null default clock_timestamp(),
    primary key (ledger_id, month, entry_id),
    unique (revision),
    foreign key (ledger_id, person_profile_id)
        references inventory_person(ledger_id, id),
    constraint inventory_entry_one_person check (
        (person_user_id is not null) <> (person_profile_id is not null)
    ),
    constraint inventory_entry_insurance_asset_class check (
        channel_type <> 'INSURANCE' or asset_class = 'INVESTMENT'
    ),
    constraint inventory_entry_insurance_schedule check (
        (
            premium_start_year is null and premium_years is null
            and premium_month is null and annual_premium is null
            and benefit_start_year is null and benefit_years is null
            and benefit_month is null and annual_benefit is null
        ) or (
            channel_type = 'INSURANCE' and asset_class = 'INVESTMENT'
            and premium_start_year is not null and premium_start_year between 1900 and 2200
            and (premium_years is null or premium_years between 1 and 200)
            and premium_month is not null and premium_month between 1 and 12
            and annual_premium is not null
            and annual_premium > 0 and annual_premium <= 99999999999999.99
            and benefit_month is not null and benefit_month between 1 and 12
            and (
                (
                    benefit_start_year is null and annual_benefit is null
                    and (benefit_years is null or benefit_years between 1 and 200)
                )
                or (
                    benefit_start_year is not null and benefit_start_year between 1900 and 2200
                    and benefit_start_year >= premium_start_year
                    and (benefit_years is null or benefit_years between 1 and 200)
                    and annual_benefit is not null
                    and annual_benefit >= 0 and annual_benefit <= 99999999999999.99
                )
            )
        )
    )
);

create index if not exists inventory_entry_as_of_month
    on inventory_entry (ledger_id, entry_id, month desc);
create index if not exists inventory_entry_user_history
    on inventory_entry (ledger_id, person_user_id) where person_user_id is not null;
create index if not exists inventory_entry_profile_history
    on inventory_entry (ledger_id, person_profile_id) where person_profile_id is not null;

create table if not exists inventory_privacy_grant (
    token_hash text primary key check (token_hash ~ '^[0-9a-f]{64}$'),
    user_id uuid not null references user_privacy(user_id) on delete cascade,
    settings_version integer not null check (settings_version >= 1),
    created_at timestamptz not null,
    expires_at timestamptz not null,
    constraint inventory_privacy_grant_duration check (
        isfinite(created_at) and isfinite(expires_at)
        and expires_at = created_at + interval '5 minutes'
    )
);

create index if not exists inventory_privacy_grant_user_expiry
    on inventory_privacy_grant (user_id, expires_at);
