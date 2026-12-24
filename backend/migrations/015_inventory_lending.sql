alter table inventory_entry
    add column if not exists lending_direction text;

alter table inventory_entry
    drop constraint if exists inventory_entry_asset_class_check;
alter table inventory_entry
    add constraint inventory_entry_asset_class_check
    check (asset_class in ('DEPOSIT', 'WEALTH', 'INVESTMENT', 'LENDING'));

do $$
begin
    if not exists (
        select 1 from pg_constraint
         where conrelid = 'inventory_entry'::regclass and conname = 'inventory_entry_lending_direction'
    ) then
        alter table inventory_entry add constraint inventory_entry_lending_direction check (
            (asset_class = 'LENDING' and lending_direction is not null
                and lending_direction in ('BORROWED', 'LENT'))
            or (asset_class <> 'LENDING' and lending_direction is null)
        );
    end if;
end;
$$;
