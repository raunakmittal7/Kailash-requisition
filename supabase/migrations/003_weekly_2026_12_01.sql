-- Kailasha Group requisition website: update 003 (weekly update, 1 Dec 2026).
-- Paste all of this into Supabase > SQL Editor > New query, then press Run. Running it again does no harm.
-- Run it BEFORE merging the matching website update.
--
-- What it does:
--   1. Adds the unit "pcs" and fixes MS square pipe (unit pcs, 20 ft; not a raw material).
--   2. Lets Ajay edit the item list (Raunak and the procurement manager already could).
--   3. Raunak and Ajay can reject any open requisition at any step (with their PIN).
--   4. Rejected requisitions are deleted automatically 7 days after rejection (a line stays in the activity log).
--   5. Storekeeper change requests after sending a requisition (new table change_requests).
--   6. Approvers can mark a requisition "ordered directly" (no PO process); the procurement manager records the vendor.
--   7. Phone pop-up notifications: each phone's notification address (new table push_subs).

-- ===================================================================
-- 1. Units and MS square pipe
-- ===================================================================
insert into units (name, permanent) values ('pcs', true)
on conflict (name) do update set permanent = true;

update items
set unit = 'pcs',
    sub_unit = coalesce(nullif(sub_unit, ''), '20 ft'),
    extra = coalesce(extra, '{}'::jsonb)
            || jsonb_build_object('cat', case kind when 're' then 'Steel and reinforcement' else 'Others' end)
where name ~* 'square\s*(pipe|tube)';

-- forget the wrongly learned category, so the fixed rule in the website decides from now on
update app_settings
set value = (select coalesce(jsonb_object_agg(k, v), '{}'::jsonb) from jsonb_each(value) e(k, v) where k !~* 'square\s*(pipe|tube)')
where key = 'catHistory' and jsonb_typeof(value) = 'object';

-- open requisitions that have not reached quotes yet get the right category too
update req_lines l
set extra = coalesce(l.extra, '{}'::jsonb)
            || jsonb_build_object('cat', case s.kind when 're' then 'Steel and reinforcement' else 'Others' end)
from requisitions r join sites s on s.code = r.site
where l.req = r.id and r.stage in ('ravi_ok', 'ajay_ok', 'clarify') and l.name ~* 'square\s*(pipe|tube)';

-- ===================================================================
-- 2. Item list: Ajay may edit too
-- ===================================================================
drop policy if exists items_change on items;
create policy items_change on items for update to authenticated
  using (is_buyer() or my_role() = 'ajay') with check (is_buyer() or my_role() = 'ajay');

-- ===================================================================
-- 3. Rejecting: Raunak and Ajay at any open step
-- ===================================================================
alter table requisitions add column if not exists rejected_at timestamptz;

create or replace function reject_requisition(p_req uuid, p_pin text, p_remarks text) returns text
language plpgsql security definer set search_path = public, extensions as $$
declare p pins; st text;
begin
  select stage into st from requisitions where id = p_req;
  if st is null then raise exception 'Requisition not found'; end if;
  if not (my_role() = 'admin'
          or (st = 'ravi_ok' and acts_as('ravi'))
          or (st = 'ajay_ok' and acts_as('ajay'))
          or (st in ('quotes','final','issue') and acts_as('raunak'))
          or (st in ('ravi_ok','ajay_ok','quotes','final','issue','clarify') and (acts_as('raunak') or acts_as('ajay')))) then
    raise exception 'You cannot reject this requisition at this step';
  end if;
  if coalesce(trim(p_remarks), '') = '' then raise exception 'Please give a reason'; end if;

  select * into p from pins where person = auth.uid() for update;
  if p.person is null then raise exception 'Set your PIN first'; end if;
  if p.locked_until > now() then return 'locked'; end if;
  if crypt(coalesce(p_pin, ''), p.pin_hash) <> p.pin_hash then
    update pins set failed = failed + 1,
      locked_until = case when failed + 1 >= 5 then now() + interval '15 minutes' end
    where person = auth.uid();
    return 'wrong_pin';
  end if;
  update pins set failed = 0, locked_until = null where person = auth.uid();

  perform set_config('app.via_reject', 'on', true);
  update requisitions set stage = 'rejected', return_to = null, remarks = p_remarks, rejected_at = now() where id = p_req;
  perform set_config('app.via_reject', '', true);
  return 'rejected';
end $$;
revoke all on function reject_requisition(uuid, text, text) from public, anon;
grant execute on function reject_requisition(uuid, text, text) to authenticated;

-- ===================================================================
-- 4. Rejected requisitions are deleted 7 days after rejection
-- ===================================================================
-- The website calls this quietly after each login. It only ever removes requisitions
-- that were rejected more than 7 days ago, and notes each one in the activity log.
create or replace function purge_old_rejected() returns int
language plpgsql security definer set search_path = public as $$
declare n int := 0; rec record;
begin
  if my_role() is null then return 0; end if;
  for rec in
    select id, number from requisitions
    where stage = 'rejected'
      and coalesce(rejected_at,
                   case when (extra->>'stageSince') ~ '^[0-9]+$' then to_timestamp((extra->>'stageSince')::bigint / 1000.0) end,
                   created_at) < now() - interval '7 days'
      and not exists (select 1 from purchase_orders po where po.req = requisitions.id)
  loop
    insert into activity (req, who, what) values (null, null, 'Deleted rejected requisition ' || rec.number || ' (7 days after rejection)');
    delete from requisitions where id = rec.id;
    n := n + 1;
  end loop;
  return n;
end $$;
revoke all on function purge_old_rejected() from public, anon;
grant execute on function purge_old_rejected() to authenticated;

-- ===================================================================
-- 5. Storekeeper change requests
-- ===================================================================
create table if not exists change_requests (
  id uuid primary key default gen_random_uuid(),
  req uuid not null references requisitions on delete cascade,
  status text not null default 'pending' check (status in ('pending','accepted','declined','withdrawn')),
  created_by uuid references people default auth.uid(),
  created_at timestamptz not null default now(),
  extra jsonb not null default '{}'
);
create index if not exists change_requests_req_idx on change_requests (req);
alter table change_requests enable row level security;
revoke all on change_requests from anon;
grant select, insert, update, delete on change_requests to authenticated;
drop policy if exists change_requests_read on change_requests;
drop policy if exists change_requests_add on change_requests;
drop policy if exists change_requests_change on change_requests;
drop policy if exists change_requests_delete on change_requests;
create policy change_requests_read on change_requests for select to authenticated
  using (sees_site(req_site(req)));
create policy change_requests_add on change_requests for insert to authenticated
  with check ((my_role() = 'store' and req_site(req) = my_site()) or is_office());
create policy change_requests_change on change_requests for update to authenticated
  using (is_office() or (my_role() = 'store' and req_site(req) = my_site()))
  with check (is_office() or (my_role() = 'store' and req_site(req) = my_site()));
create policy change_requests_delete on change_requests for delete to authenticated using (my_role() = 'admin');

create or replace function app_update(p_table text, p_key jsonb, p_set jsonb,
                                      p_extra jsonb default '{}', p_drop text[] default '{}')
returns void language plpgsql security invoker set search_path = public as $$
declare sets text := ''; wh text := ''; k text; n int;
begin
  if p_table not in ('requisitions','req_lines','quotes','quote_lines','awards','purchase_orders','po_lines',
      'vendors','vendor_aliases','items','categories','units','areas','rate_lists','contract_map',
      'stock_items','qty_requests','delegations','app_settings','sites','companies','people',
      'change_requests') then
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

-- ===================================================================
-- 6. Ordered directly (no PO process): approver moves it straight to the procurement manager
-- ===================================================================
create or replace function check_req_change() returns trigger
language plpgsql security definer set search_path = public as $$
declare r text := my_role();
begin
  if auth.uid() is null then return new; end if;

  if tg_op = 'INSERT' then
    if new.stage <> first_stage(new.site) then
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
      elsif old.stage = 'approved' and new.stage = 'closed'
            and (r = 'pm' or acts_as('raunak') or acts_as('ajay') or acts_as('ravi')) then null;
      else raise exception 'You cannot move this requisition from % to %', old.stage, new.stage; end if;
    end if;
  end if;
  return new;
end $$;

-- ===================================================================
-- 7. Phone pop-up notifications
-- ===================================================================
create table if not exists push_subs (
  endpoint text primary key,
  person uuid not null references people on delete cascade default auth.uid(),
  sub jsonb not null,
  created_at timestamptz not null default now()
);
alter table push_subs enable row level security;
revoke all on push_subs from anon;
grant select, insert, update, delete on push_subs to authenticated;
drop policy if exists push_subs_own on push_subs;
create policy push_subs_own on push_subs for all to authenticated
  using (person = auth.uid()) with check (person = auth.uid());

-- The website's server asks for the phones of the people a message is for.
create or replace function push_targets(p_people uuid[]) returns setof jsonb
language sql stable security definer set search_path = public as $$
  select s.sub from push_subs s join people p on p.id = s.person
  where my_role() is not null and p.active and s.person = any(p_people)
$$;
revoke all on function push_targets(uuid[]) from public, anon;
grant execute on function push_targets(uuid[]) to authenticated;

-- Check: these should all say true.
select exists (select 1 from units where name = 'pcs') as unit_pcs,
       to_regclass('public.change_requests') is not null as change_requests_ready,
       to_regclass('public.push_subs') is not null as push_ready;
