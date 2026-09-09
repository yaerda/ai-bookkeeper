alter table inventory_entry
    add column if not exists stock_market text,
    add column if not exists stock_symbol text,
    add column if not exists stock_shares numeric(20, 8),
    add column if not exists stock_unit_price numeric(14, 6),
    add column if not exists stock_quote_month date,
    add column if not exists stock_quoted_at timestamptz,
    add column if not exists stock_fetched_at timestamptz,
    add column if not exists stock_quote_source text,
    add column if not exists stock_quote_name text,
    add column if not exists stock_quote_kind text,
    add column if not exists stock_delay_minutes integer,
    add column if not exists stock_time_zone text;

do $$
begin
    if not exists (
        select 1 from pg_constraint
         where conrelid = 'inventory_entry'::regclass and conname = 'inventory_entry_stock_position'
    ) then
        alter table inventory_entry add constraint inventory_entry_stock_position check (
            (
                stock_market is null and stock_symbol is null and stock_shares is null
                and stock_unit_price is null and stock_quote_month is null
                and stock_quoted_at is null and stock_fetched_at is null
                and stock_quote_source is null and stock_quote_name is null
                and stock_quote_kind is null and stock_delay_minutes is null and stock_time_zone is null
            ) or (
                stock_market is not null and stock_symbol is not null and stock_shares is not null
                and stock_unit_price is not null and stock_quote_month is not null
                and stock_quoted_at is not null and stock_fetched_at is not null
                and stock_quote_source is not null and stock_quote_kind is not null and stock_time_zone is not null
                and channel_type = 'BROKER' and asset_class = 'INVESTMENT'
                and (
                    (stock_market in ('CN_SH', 'CN_SZ') and stock_symbol ~ '^[0-9]{6}$'
                        and currency = 'CNY' and stock_time_zone = 'Asia/Shanghai')
                    or (stock_market = 'HK' and stock_symbol ~ '^[0-9]{5}$' and stock_symbol <> '00000'
                        and currency = 'HKD' and stock_time_zone = 'Asia/Hong_Kong')
                    or (stock_market = 'US' and stock_symbol ~ '^[A-Z][A-Z0-9]*([.-][A-Z0-9]+)?$'
                        and char_length(stock_symbol) <= 15 and currency = 'USD'
                        and stock_time_zone = 'America/New_York')
                )
                and stock_shares >= 0 and stock_shares <= 999999999999.99999999
                and stock_unit_price > 0 and stock_unit_price <= 99999999.999999
                and stock_quote_month between date '1900-01-01' and month
                and extract(day from stock_quote_month) = 1
                and stock_quote_kind in ('LATEST', 'MONTH_END')
                and isfinite(stock_quoted_at) and isfinite(stock_fetched_at)
                and stock_quoted_at <= stock_fetched_at + interval '1 minute'
                and (stock_quoted_at at time zone stock_time_zone)::date >= date '1900-01-01'
                and (stock_quoted_at at time zone stock_time_zone)::date < stock_quote_month + interval '1 month'
                and (stock_quote_kind <> 'MONTH_END'
                    or (stock_quoted_at at time zone stock_time_zone)::date >= stock_quote_month)
                and char_length(btrim(stock_quote_source)) between 1 and 120
                and (stock_quote_name is null or char_length(btrim(stock_quote_name)) between 1 and 150)
                and (stock_delay_minutes is null or stock_delay_minutes between 0 and 1440)
                and balance is not null and balance = round(stock_shares * stock_unit_price, 2)
            )
        );
    end if;
end;
$$;
