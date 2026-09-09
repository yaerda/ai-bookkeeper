alter table inventory_privacy_grant
    add column if not exists extended_at timestamptz;

alter table inventory_privacy_grant
    drop constraint if exists inventory_privacy_grant_duration;
alter table inventory_privacy_grant
    add constraint inventory_privacy_grant_duration check (
        isfinite(created_at) and isfinite(expires_at)
        and expires_at - created_at in (interval '5 minutes', interval '10 minutes')
    );

do $$
begin
    if not exists (
        select 1 from pg_constraint where conrelid = 'inventory_privacy_grant'::regclass
          and conname = 'inventory_privacy_grant_extension_time'
    ) then
        alter table inventory_privacy_grant add constraint inventory_privacy_grant_extension_time check (
            extended_at is null or (
                isfinite(extended_at) and extended_at >= created_at and extended_at < expires_at
            )
        );
    end if;
end;
$$;
