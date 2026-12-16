-- Kailasha Group requisition website: update 005 (weekly update, 12 Dec 2026). Safe to run twice.
-- Run it together with 004_combined_po.sql (the combined file weekly-update-2026-12-12.sql has both).
--
-- 1. Site purchases: material bought directly at a site without a PO, up to Rs 10,000 per purchase,
--    approved afterwards by Ajay (Ravi first for Kaveri Agro). Numbers look like KG/JAI/SP/2026/001.
-- Everything else in this week's update (items not quoted, very urgent items, partial quotes, date filters,
-- automatic PO closing) needs no database change beyond 004.

-- Numbers for site purchases
alter table counters drop constraint if exists counters_doc_check;
alter table counters add constraint counters_doc_check check (doc in ('req','po','sp'));

create or replace function next_number(p_site text, p_doc text) returns text
language plpgsql security definer set search_path = public as $$
declare y int := extract(year from now() at time zone 'Asia/Kolkata'); n int;
begin
  if p_doc not in ('req','po','sp') then raise exception 'Unknown document type %', p_doc; end if;
  if not exists (select 1 from sites where code = p_site) then raise exception 'Unknown site %', p_site; end if;
  insert into counters (site, doc, year, last) values (p_site, p_doc, y, 1)
  on conflict (site, doc, year) do update set last = counters.last + 1
  returning last into n;
  return 'KG/' || p_site || case when p_doc = 'po' then '/PO/' when p_doc = 'sp' then '/SP/' else '/' end || y || '/' || lpad(n::text, 3, '0');
end $$;
revoke all on function next_number(text, text) from public, anon, authenticated;

create table if not exists site_purchases (
  id uuid primary key default gen_random_uuid(),
  number text unique not null,
  site text not null references sites,
  created_by uuid references people default auth.uid(),
  created_at timestamptz not null default now(),
  vendor_name text not null,
  amount numeric not null check (amount > 0 and amount <= 10000),
  stage text not null check (stage in ('ravi_ok','ajay_ok','approved','declined')),
  bill_path text,
  tally_synced boolean not null default false,
  extra jsonb not null default '{}'
);
create index if not exists site_purchases_site_idx on site_purchases (site);

create or replace function set_sp_number() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.number := next_number(new.site, 'sp');
  if auth.uid() is not null then new.created_by := auth.uid(); end if;
  return new;
end $$;
drop trigger if exists sp_number on site_purchases;
create trigger sp_number before insert on site_purchases for each row execute function set_sp_number();

-- Who may do what with a site purchase
create or replace function check_sp_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare r text := my_role();
begin
  if auth.uid() is null then return new; end if;
  if tg_op = 'INSERT' then
    if not ((r = 'store' and new.site = my_site()) or is_office()) then
      raise exception 'Only the storekeeper of this site can record a site purchase';
    end if;
    if new.stage <> first_stage(new.site) then
      raise exception 'A new site purchase must start at %', first_stage(new.site);
    end if;
    if new.tally_synced then raise exception 'Not allowed'; end if;
    return new;
  end if;
  if new.site <> old.site or new.number <> old.number or new.created_by is distinct from old.created_by then
    raise exception 'Site, number and recorded-by cannot be changed';
  end if;
  if new.tally_synced <> old.tally_synced and r <> 'admin' then
    raise exception 'Only the Tally connector marks a purchase as posted';
  end if;
  if r = 'admin' then return new; end if;
  if new.stage is distinct from old.stage then
    if old.stage = 'ravi_ok' and new.stage in ('ajay_ok','declined') and acts_as('ravi') then null;
    elsif old.stage = 'ajay_ok' and new.stage in ('approved','declined') and acts_as('ajay') then null;
    else raise exception 'You cannot move this site purchase from % to %', old.stage, new.stage; end if;
  elsif (new.amount <> old.amount or new.vendor_name <> old.vendor_name or new.bill_path is distinct from old.bill_path)
        and not (r = 'store' and old.created_by = auth.uid() and old.stage = first_stage(old.site)) then
    raise exception 'Only the storekeeper can change a site purchase, and only before it is approved';
  end if;
  return new;
end $$;
drop trigger if exists sp_rules on site_purchases;
create trigger sp_rules before insert or update on site_purchases for each row execute function check_sp_change();

alter table site_purchases enable row level security;
drop policy if exists site_purchases_read on site_purchases;
drop policy if exists site_purchases_add on site_purchases;
drop policy if exists site_purchases_change on site_purchases;
drop policy if exists site_purchases_delete on site_purchases;
create policy site_purchases_read on site_purchases for select to authenticated using (sees_site(site));
create policy site_purchases_add on site_purchases for insert to authenticated
  with check (created_by = auth.uid() and ((my_role() = 'store' and site = my_site()) or is_office()));
create policy site_purchases_change on site_purchases for update to authenticated
  using (sees_site(site)) with check (sees_site(site));
create policy site_purchases_delete on site_purchases for delete to authenticated using (my_role() = 'admin');
revoke all on site_purchases from anon;
grant select, insert, update, delete on site_purchases to authenticated;

-- The website saves changes through app_update: allow it for site purchases too.
create or replace function app_update(p_table text, p_key jsonb, p_set jsonb,
                                      p_extra jsonb default '{}', p_drop text[] default '{}')
returns void language plpgsql security invoker set search_path = public as $$
declare sets text := ''; wh text := ''; k text; n int;
begin
  if p_table not in ('requisitions','req_lines','quotes','quote_lines','awards','purchase_orders','po_lines',
      'vendors','vendor_aliases','items','categories','units','areas','rate_lists','contract_map',
      'stock_items','qty_requests','delegations','app_settings','sites','companies','people',
      'change_requests','site_purchases') then
    raise exception 'Unknown table %', p_table;
  end if;
  for k in select jsonb_object_keys(p_set) loop
    sets := sets || format('%I = (jsonb_populate_record(null::%I, $2)).%I, ', k, p_table, k);
  end loop;
  if coalesce(p_extra, '{}') <> '{}'::jsonb or coalesce(cardinality(p_drop), 0) > 0 then
    sets := sets || 'extra = (coalesce(extra, ''{}''::jsonb) - $4) || coalesce($3, ''{}''::jsonb), ';
  end if;
  if sets = '' then return; end if;
  sets := left(sets, length(sets) - 2);
  for k in select jsonb_object_keys(p_key) loop
    wh := wh || format(' and %I = (jsonb_populate_record(null::%I, $1)).%I', k, p_table, k);
  end loop;
  if wh = '' then raise exception 'No row given'; end if;
  execute format('update %I set %s where true%s', p_table, sets, wh) using p_key, p_set, p_extra, p_drop;
  get diagnostics n = row_count;
  if n = 0 then
    raise exception 'You are not allowed to change this, or it was removed' using errcode = '42501';
  end if;
end $$;
revoke all on function app_update(text, jsonb, jsonb, jsonb, text[]) from public, anon;
grant execute on function app_update(text, jsonb, jsonb, jsonb, text[]) to authenticated;
