-- NEXORA SALES AI — 0012 fix message edit approval reset
-- Moving the approval reset out of the BEFORE trigger avoids the "tuple already
-- modified by trigger" error when editing an approved or sent message. The BEFORE
-- trigger now only changes the message status; an AFTER trigger resets the approval
-- row, still through the internal reset transition that members cannot use to approve.

create or replace function public.guard_outreach_message()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare _approval public.approval_status;
begin
  if tg_op = 'INSERT' then
    if new.status not in ('draft','pending_approval') then
      new.status := 'pending_approval';
    end if;
    return new;
  end if;

  if new.status in ('approved','sent','manual_sent') then
    select status into _approval from public.approvals where message_id = new.id;
    if _approval is distinct from 'approved' then
      raise exception 'Message must be approved in the Approval Center before it can be approved or sent';
    end if;
  end if;

  if new.status in ('sent','manual_sent')
     and old.status is distinct from new.status
     and old.status is distinct from 'approved' then
    raise exception 'Message must be approved before it can be sent';
  end if;

  if (new.subject is distinct from old.subject
      or new.body is distinct from old.body
      or new.channel is distinct from old.channel
      or new.proposed_send_date is distinct from old.proposed_send_date)
     and old.status in ('approved','sent','manual_sent') then
    new.status := 'pending_approval';
    new.approved_at := null;
    new.approved_by := null;
    new.rejected_at := null;
  end if;

  return new;
end;
$$;

create or replace function public.reset_approval_after_message_edit()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if old.status in ('approved','sent','manual_sent')
     and new.status = 'pending_approval'
     and (new.subject is distinct from old.subject
          or new.body is distinct from old.body
          or new.channel is distinct from old.channel
          or new.proposed_send_date is distinct from old.proposed_send_date) then
    perform set_config('app.internal_approval_reset', 'on', true);
    update public.approvals
       set status = 'pending', reviewed_by = null, reviewed_at = null
     where message_id = new.id;
    perform set_config('app.internal_approval_reset', '', true);
  end if;
  return new;
end;
$$;

drop trigger if exists reset_approval_after_message_edit on public.outreach_messages;
create trigger reset_approval_after_message_edit
  after update of subject, body, channel, proposed_send_date on public.outreach_messages
  for each row execute function public.reset_approval_after_message_edit();
