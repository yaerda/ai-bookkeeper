create table if not exists account_profile (
    user_id uuid primary key references app_user(id) on delete cascade,
    display_name text,
    version bigint not null default 1 check (version between 1 and 9007199254740991),
    created_at timestamptz not null default clock_timestamp(),
    updated_at timestamptz not null default clock_timestamp(),
    constraint account_profile_display_name_normalized check (
        display_name is null or (
            display_name = btrim(display_name, ' ')
            and strpos(display_name, '  ') = 0
            and display_name !~ U&'[\0009-\000D\00A0\1680\2000-\200A\2028\2029\202F\205F\3000\FEFF]'
            -- PostgreSQL counts code points; JavaScript counts supplementary characters twice.
            and char_length(display_name)
                + char_length(regexp_replace(display_name, U&'[^\+010000-\+10FFFF]', '', 'g'))
                between 1 and 50
        )
    )
);
