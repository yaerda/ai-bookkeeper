alter table inventory_entry
    add column if not exists note text;

do $$
begin
    if not exists (
        select 1 from pg_constraint
         where conrelid = 'inventory_entry'::regclass and conname = 'inventory_entry_note'
    ) then
        alter table inventory_entry add constraint inventory_entry_note check (
            note is null or (
                -- Supplementary code points count twice, like JavaScript String.length.
                char_length(regexp_replace(note, U&'[\+010000-\+10FFFF]', 'xx', 'g')) between 1 and 300
                and note = btrim(note,
                    U&'\0009\000A\000D\0020\00A0\1680\2000\2001\2002\2003\2004\2005'
                    || U&'\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')
                and note !~ U&'[\0001-\0008\000B\000C\000E-\001F\007F-\009F]'
            )
        );
    end if;
end;
$$;
