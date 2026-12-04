-- 004: combined approval and combined PO per category per project (PREVIEW, not run yet).
-- Safe to run twice. Run only when Raunak says to roll this out.
--
-- 1. A combined PO covers items of several requisitions of the SAME project.
--    Before: every PO line had to belong to the PO's own requisition.
-- 2. A requisition whose last categories are ordered through a combined PO
--    moves straight from 'quotes' to 'approved'.

create or replace function check_po_line() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if (select r.site from purchase_orders po join requisitions r on r.id = po.req where po.id = new.po)
     is distinct from
     (select r.site from req_lines l join requisitions r on r.id = l.req where l.id = new.line) then
    raise exception 'This item is not from the same project as the PO';
  end if;
  if tg_op = 'INSERT' then
    new.approved_qty := new.qty;
  else
    new.approved_qty := old.approved_qty;
    if auth.uid() is not null and new.qty <> old.qty
       and abs(new.qty - old.approved_qty) > 0.10 * old.approved_qty
       and not (acts_as('ajay') or acts_as('ravi') or acts_as('raunak') or my_role() = 'admin') then
      raise exception 'A change of more than 10%% needs Ajay, Ravi or Raunak';
    end if;
  end if;
  return new;
end $$;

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
      -- combined PO per category: the last categories of a requisition can be ordered while it is at 'quotes'
      elsif old.stage = 'quotes' and new.stage = 'approved' and (r = 'pm' or acts_as('raunak')) then null;
      elsif old.stage = 'approved' and new.stage = 'closed'
            and (r = 'pm' or acts_as('raunak') or acts_as('ajay') or acts_as('ravi')) then null;
      else raise exception 'You cannot move this requisition from % to %', old.stage, new.stage; end if;
    end if;
  end if;
  return new;
end $$;
