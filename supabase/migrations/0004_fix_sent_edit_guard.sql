-- NEXORA SALES AI — 0004 fix message guard for already-sent messages and edits
-- Editing an approved, sent or manually sent message returns it to pending
-- approval. Re-saving an already sent message without a status change must not
-- be rejected, and deleting a user (which nulls approved_by) must not trip the
-- "must be approved before it can be sent" guard.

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
    update public.approvals
       set status = 'pending', reviewed_by = null, reviewed_at = null
     where message_id = new.id;
  end if;

  return new;
end;
$$;
