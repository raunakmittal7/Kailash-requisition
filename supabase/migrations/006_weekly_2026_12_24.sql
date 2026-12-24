-- Kailasha Group requisition website: update 006 (weekly update, 24 Dec 2026). Safe to run twice.
--
-- 1. Material received without a PO: table no_po_receipts, numbers like KG/JAI/NP/2026/001.
-- 2. More material than ordered: only Ajay (Ravi first for Kaveri Agro) can approve the extra,
--    and receipts cannot go above the PO quantity without that approval.
-- 3. Ravi can raise requisitions and add vendor quotes, for Kaveri Agro only.
-- 4. Rates, and remarks written with after-delivery rates, stay with the office; storekeepers do not get them.

-- ===== 1. Material received without a PO =====
alter table counters drop constraint if exists counters_doc_check;
alter table counters add constraint counters_doc_check check (doc in ('req','po','sp','np'));

create or replace function next_number(p_site text, p_doc text) returns text
language plpgsql security definer set search_path = public as $$
declare y int := extract(year from now() at time zone 'Asia/Kolkata'); n int;
begin
  if p_doc not in ('req','po','sp','np') then raise exception 'Unknown document type %', p_doc; end if;
  if not exists (select 1 from sites where code = p_site) then raise exception 'Unknown site %', p_site; end if;
  insert into counters (site, doc, year, last) values (p_site, p_doc, y, 1)
  on conflict (site, doc, year) do update set last = counters.last + 1
  returning last into n;
  return 'KG/' || p_site || case p_doc when 'po' then '/PO/' when 'sp' then '/SP/' when 'np' then '/NP/' else '/' end || y || '/' || lpad(n::text, 3, '0');
end $$;
revoke all on function next_number(text, text) from public, anon, authenticated;

create table if not exists no_po_receipts (
  id uuid primary key default gen_random_uuid(),
  number text unique not null,
  site text not null references sites,
  created_by uuid references people default auth.uid(),
  created_at timestamptz not null default now(),
  vendor_name text not null,
  stage text not null check (stage in ('pm','auth','accepted','declined')),
  auth_role text check (auth_role in ('raunak','ajay','ravi')),
  photo_path text,
  tally_synced boolean not null default false,
  extra jsonb not null default '{}',
  check (stage = 'pm' or auth_role is not null)
);
create index if not exists no_po_receipts_site_idx on no_po_receipts (site);

create or replace function set_np_number() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  new.number := next_number(new.site, 'np');
  if auth.uid() is not null then new.created_by := auth.uid(); end if;
  return new;
end $$;
drop trigger if exists np_number on no_po_receipts;
create trigger np_number before insert on no_po_receipts for each row execute function set_np_number();

-- Storekeeper records -> procurement manager picks who accepts -> that person accepts or declines.
-- At each step only the details listed for that step may change; everything recorded at the site stays as it was.
create or replace function check_np_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare r text := my_role(); allowed text[] := '{}';
begin
  if auth.uid() is null then return new; end if;
  if tg_op = 'INSERT' then
    if new.stage is distinct from 'pm' or new.auth_role is not null or new.tally_synced is distinct from false then
      raise exception 'Material without a PO must go to the procurement manager first';
    end if;
    if new.extra ?| array['okBy','okAt','pmNote'] then
      raise exception 'A new record cannot already carry an approval';
    end if;
    return new;
  end if;
  if r = 'admin' then return new; end if;
  if new.id is distinct from old.id or new.site is distinct from old.site or new.number is distinct from old.number
     or new.created_by is distinct from old.created_by or new.created_at is distinct from old.created_at
     or new.vendor_name is distinct from old.vendor_name then
    raise exception 'These details cannot be changed';
  end if;
  if new.tally_synced is distinct from old.tally_synced then
    raise exception 'Only the Tally connector marks a receipt as posted';
  end if;
  if new.photo_path is distinct from old.photo_path and not (old.stage = 'pm' and old.created_by = auth.uid()) then
    raise exception 'The photo cannot be changed now';
  end if;

  if old.stage = 'pm' and new.stage = 'auth' and r = 'pm' then
    if new.auth_role = 'ravi' and not exists (select 1 from sites where code = new.site and kind = 'mfg') then
      raise exception 'Ravi accepts only Kaveri Agro material';
    end if;
    allowed := array['pmNote'];
  elsif new.auth_role is distinct from old.auth_role then
    raise exception 'Only the procurement manager chooses who accepts this';
  elsif old.stage = 'auth' and new.stage = 'accepted' and acts_as(old.auth_role) then
    allowed := array['okBy','okAt'];
  elsif old.stage = 'auth' and new.stage = 'declined' and acts_as(old.auth_role) then
    allowed := array['remarks'];
  elsif new.stage is distinct from old.stage then
    raise exception 'You cannot move this from % to %', old.stage, new.stage;
  end if;
  if (new.extra - allowed) is distinct from (old.extra - allowed) then
    raise exception 'The recorded details cannot be changed after they are saved';
  end if;
  return new;
end $$;
drop trigger if exists np_rules on no_po_receipts;
create trigger np_rules before insert or update on no_po_receipts for each row execute function check_np_change();

alter table no_po_receipts enable row level security;
drop policy if exists no_po_receipts_read on no_po_receipts;
drop policy if exists no_po_receipts_add on no_po_receipts;
drop policy if exists no_po_receipts_change on no_po_receipts;
drop policy if exists no_po_receipts_delete on no_po_receipts;
create policy no_po_receipts_read on no_po_receipts for select to authenticated using (sees_site(site));
create policy no_po_receipts_add on no_po_receipts for insert to authenticated
  with check (created_by = auth.uid() and my_role() = 'store' and site = my_site());
create policy no_po_receipts_change on no_po_receipts for update to authenticated
  using (sees_site(site)) with check (sees_site(site));
create policy no_po_receipts_delete on no_po_receipts for delete to authenticated using (my_role() = 'admin');
revoke all on no_po_receipts from anon;
grant select, insert, update, delete on no_po_receipts to authenticated;

-- The website saves changes through app_update: allow it for this table too.
create or replace function app_update(p_table text, p_key jsonb, p_set jsonb,
                                      p_extra jsonb default '{}', p_drop text[] default '{}')
returns void language plpgsql security invoker set search_path = public as $$
declare sets text := ''; wh text := ''; k text; n int;
begin
  if p_table not in ('requisitions','req_lines','quotes','quote_lines','awards','purchase_orders','po_lines',
      'vendors','vendor_aliases','items','categories','units','areas','rate_lists','contract_map',
      'stock_items','qty_requests','delegations','app_settings','sites','companies','people',
      'change_requests','site_purchases','no_po_receipts') then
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

-- ===== 2. More than ordered on a PO (purchase_orders.extra -> 'extra' is the list) =====
-- A new entry must be complete, have its own id and start at the first approval. After that each approval step may
-- change only the details listed for it.
create or replace function check_po_extra() returns trigger
language plpgsql security definer set search_path = public as $$
declare n jsonb; o jsonb; f text; allowed text[]; was jsonb := '[]'; now_ jsonb;
begin
  if auth.uid() is null or my_role() = 'admin' then return new; end if;
  now_ := coalesce(new.extra->'extra', '[]');
  if tg_op = 'UPDATE' then was := coalesce(old.extra->'extra', '[]'); end if;
  if now_ = was then return new; end if;
  if jsonb_typeof(now_) is distinct from 'array' then raise exception 'The extra quantity list is not valid'; end if;
  if exists (select 1 from jsonb_array_elements(now_) x where coalesce(x->>'id', '') = '')
     or (select count(*) <> count(distinct x->>'id') from jsonb_array_elements(now_) x) then
    raise exception 'Every extra quantity needs its own id';
  end if;
  if exists (select 1 from jsonb_array_elements(was) x
             where not exists (select 1 from jsonb_array_elements(now_) y where y->>'id' = x->>'id')) then
    raise exception 'An extra quantity cannot be removed';
  end if;
  f := first_stage(req_site(new.req));
  for n in select x from jsonb_array_elements(now_) x loop
    o := (select x from jsonb_array_elements(was) x where x->>'id' = n->>'id');
    if o is null then
      if f is null or n->>'stage' is distinct from f then raise exception 'Extra material must be approved first'; end if;
      if jsonb_typeof(n->'qty') is distinct from 'number' or jsonb_typeof(n->'line') is distinct from 'number'
         or coalesce(n->>'by', '') = '' then
        raise exception 'The extra quantity is not complete';
      end if;
      if (n->>'qty')::numeric <= 0 then raise exception 'The extra quantity must be more than zero'; end if;
      if (n - array['id','line','qty','at','by','challan','why','stage']) <> '{}'::jsonb then
        raise exception 'A new extra quantity cannot already carry an approval';
      end if;
      continue;
    end if;
    if n = o then continue; end if;
    if o->>'stage' = 'ravi_ok' and n->>'stage' = 'ajay_ok' and acts_as('ravi') then allowed := array['stage'];
    elsif o->>'stage' = 'ravi_ok' and n->>'stage' = 'declined' and acts_as('ravi') then allowed := array['stage','note'];
    elsif o->>'stage' = 'ajay_ok' and n->>'stage' = 'approved' and acts_as('ajay') then allowed := array['stage','okBy','okAt'];
    elsif o->>'stage' = 'ajay_ok' and n->>'stage' = 'declined' and acts_as('ajay') then allowed := array['stage','note'];
    elsif n->>'stage' is not distinct from o->>'stage' then raise exception 'The extra quantity cannot be changed';
    else raise exception 'You cannot approve this extra material'; end if;
    if (n - allowed) <> (o - allowed) then raise exception 'The extra quantity cannot be changed'; end if;
  end loop;
  return new;
end $$;
drop trigger if exists po_extra_rules on purchase_orders;
create trigger po_extra_rules before insert or update on purchase_orders for each row execute function check_po_extra();

-- Receipts cannot add up to more than the PO quantity. Without this, the approval above could be walked around by
-- saving the extra as an ordinary receipt. Approving an extra raises the PO quantity first, then adds the receipt.
create or replace function check_receipt_qty() returns trigger
language plpgsql security definer set search_path = public as $$
declare ordered numeric;
begin
  if auth.uid() is null or my_role() = 'admin' then return new; end if;
  select qty into ordered from po_lines where id = new.po_line for update;
  if coalesce((select sum(qty) from receipts where po_line = new.po_line), 0) + new.qty > ordered + 0.000001 then
    raise exception 'This is more than the PO quantity. The extra must be approved first';
  end if;
  return new;
end $$;
drop trigger if exists receipt_qty_rules on receipts;
create trigger receipt_qty_rules before insert on receipts for each row execute function check_receipt_qty();

-- ===== 3. Ravi: requisitions and vendor quotes for Kaveri Agro =====
create or replace function check_req_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare r text := my_role();
begin
  if auth.uid() is null then return new; end if;

  if tg_op = 'INSERT' then
    -- Ravi's own Kaveri Agro requisitions skip Ravi's approval and go straight to Ajay
    if r = 'ravi' then
      if not exists (select 1 from sites where code = new.site and kind = 'mfg') then
        raise exception 'Ravi can raise requisitions for Kaveri Agro only';
      end if;
      if new.stage is distinct from 'ajay_ok' then
        raise exception 'Ravi''s requisitions must go straight to Ajay';
      end if;
    elsif new.stage is distinct from first_stage(new.site) then
      raise exception 'A new requisition must start at %', first_stage(new.site);
    end if;
    return new;
  end if;

  if new.site <> old.site or new.number <> old.number or new.raised_by is distinct from old.raised_by then
    raise exception 'Site, number and raised-by cannot be changed';
  end if;
  if new.pm_decides <> old.pm_decides and not acts_as('raunak') then
    raise exception 'Only Raunak can let the procurement manager decide';
  end if;

  if new.stage is distinct from old.stage then
    if new.stage = 'rejected' and coalesce(current_setting('app.via_reject', true), '') <> 'on' then
      raise exception 'Rejecting needs the approver PIN (use reject_requisition)';
    end if;
    if old.stage in ('rejected','closed') then
      raise exception 'This requisition is finished and cannot be moved';
    end if;
    if r = 'admin' then return new; end if;

    if new.stage = 'clarify' then
      if old.stage = 'ravi_ok' and acts_as('ravi') then null;
      elsif old.stage = 'ajay_ok' and acts_as('ajay') then null;
      elsif old.stage = 'final' and acts_as('raunak') then null;
      elsif old.stage in ('quotes','issue') and (r = 'pm' or acts_as('raunak')) then null;
      else raise exception 'You cannot send this back at this step'; end if;
      if new.return_to is distinct from old.stage then
        raise exception 'return_to must be the step it was sent back from';
      end if;
    elsif old.stage = 'clarify' then
      if new.stage is distinct from old.return_to then
        raise exception 'After clarification it must go back to %', old.return_to;
      end if;
      if not (r = 'store' and old.site = my_site()) and not is_office() then
        raise exception 'Not allowed';
      end if;
    elsif new.stage <> 'rejected' then
      if old.stage = 'ravi_ok' and new.stage = 'ajay_ok' and acts_as('ravi') then null;
      -- ordered directly by the approver, no PO process: the procurement manager records the vendor next
      elsif old.stage = 'ravi_ok' and new.stage = 'issue' and acts_as('ravi') then null;
      elsif old.stage = 'ajay_ok' and new.stage = 'issue' and acts_as('ajay') then null;
      elsif old.stage = 'ajay_ok' and new.stage = 'quotes' and acts_as('ajay') then null;
      elsif old.stage = 'quotes' and new.stage = 'final' and (r = 'pm' or acts_as('raunak')) then null;
      elsif old.stage = 'quotes' and new.stage = 'issue' and r = 'pm' and new.small_order then null;
      elsif old.stage = 'final' and new.stage = 'issue' and acts_as('raunak') then null;
      elsif old.stage = 'final' and new.stage = 'quotes' and acts_as('raunak') then null;
      elsif old.stage = 'issue' and new.stage = 'approved' and (r = 'pm' or acts_as('raunak')) then null;
      -- combined PO per category: the last categories of a requisition can be ordered while it is at 'quotes'
      elsif old.stage = 'quotes' and new.stage = 'approved' and (r = 'pm' or acts_as('raunak')) then null;
      elsif old.stage = 'approved' and new.stage = 'closed'
            and (r = 'pm' or acts_as('raunak') or acts_as('ajay') or acts_as('ravi')) then null;
      else raise exception 'You cannot move this requisition from % to %', old.stage, new.stage; end if;
    end if;
  end if;
  return new;
end $$;

-- The trigger itself is from the first setup. It is put back here so these rules are certain to be in force.
drop trigger if exists req_rules on requisitions;
create trigger req_rules before insert or update on requisitions for each row execute function check_req_change();

create or replace function ravi_can_quote(p_req uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select my_role() = 'ravi' and exists (
    select 1 from requisitions r join sites s on s.code = r.site
    where r.id = p_req and s.kind = 'mfg' and r.stage = 'quotes')
$$;
create or replace function ravi_own_quote(p_quote uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from quotes q where q.id = p_quote and q.extra->>'by' = 'ravi' and ravi_can_quote(q.req))
$$;
-- True while at least one Kaveri Agro requisition is waiting for vendor quotes
create or replace function ravi_is_quoting() returns boolean
language sql stable security definer set search_path = public as $$
  select my_role() = 'ravi' and exists (
    select 1 from requisitions r join sites s on s.code = r.site where s.kind = 'mfg' and r.stage = 'quotes')
$$;
revoke all on function ravi_can_quote(uuid), ravi_own_quote(uuid), ravi_is_quoting() from public, anon;
grant execute on function ravi_can_quote(uuid), ravi_own_quote(uuid), ravi_is_quoting() to authenticated;
drop policy if exists quotes_add_ravi on quotes;
create policy quotes_add_ravi on quotes for insert to authenticated
  with check (extra->>'by' = 'ravi' and ravi_can_quote(req));
drop policy if exists quotes_delete_ravi on quotes;
create policy quotes_delete_ravi on quotes for delete to authenticated
  using (extra->>'by' = 'ravi' and ravi_can_quote(req));
drop policy if exists quote_lines_add_ravi on quote_lines;
create policy quote_lines_add_ravi on quote_lines for insert to authenticated with check (ravi_own_quote(quote));
drop policy if exists quote_lines_delete_ravi on quote_lines;
create policy quote_lines_delete_ravi on quote_lines for delete to authenticated using (ravi_own_quote(quote));
-- A quotation may come from a vendor who is not in the list yet, and its item names are remembered.
-- Vendors are one list for the whole group. Ravi can add to it only while a Kaveri Agro requisition is waiting for
-- quotes, and cannot change or remove vendors.
drop policy if exists vendors_add_ravi on vendors;
create policy vendors_add_ravi on vendors for insert to authenticated with check (ravi_is_quoting());
drop policy if exists vendor_aliases_add_ravi on vendor_aliases;
create policy vendor_aliases_add_ravi on vendor_aliases for insert to authenticated with check (ravi_is_quoting());
drop policy if exists vendor_aliases_change_ravi on vendor_aliases;
create policy vendor_aliases_change_ravi on vendor_aliases for update to authenticated
  using (ravi_is_quoting()) with check (ravi_is_quoting());

-- ===== 4. Rates and rate remarks stay with the office =====
-- History lines that mention an amount (for example 'Added rates: ...') are not sent to storekeepers,
-- except what they wrote themselves.
drop policy if exists activity_read on activity;
create policy activity_read on activity for select to authenticated
  using (((req is not null and sees_site(req_site(req))) or (req is null and is_office() and my_role() <> 'ravi'))
         and (is_office() or who = auth.uid() or what not like '%₹%'));

-- Storekeeper view of PO lines, without rates or the office's rate remarks. It must run with its owner's rights
-- (no security_invoker): storekeepers have no right to read po_lines at all, and the view filters by their site.
create or replace view store_po_lines as
  select pl.id as po_line, po.id as po, po.number as po_number, po.status, r.site, r.number as req_number,
         v.name as vendor_name, rl.name as item, rl.unit, pl.qty as ordered,
         coalesce((select sum(x.qty) from receipts x where x.po_line = pl.id), 0) as received,
         pl.line as req_line, coalesce(pl.extra, '{}'::jsonb) - 'rmk' as line_extra, po.vendor as vendor
  from po_lines pl
  join purchase_orders po on po.id = pl.po
  join requisitions r on r.id = po.req
  join req_lines rl on rl.id = pl.line
  join vendors v on v.id = po.vendor
  where sees_site(r.site);
revoke all on store_po_lines from anon;
grant select on store_po_lines to authenticated;
