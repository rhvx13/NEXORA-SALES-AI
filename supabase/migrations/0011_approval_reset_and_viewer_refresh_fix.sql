-- NEXORA SALES AI — 0011 approval reset and viewer refresh fixes
-- Editing an approved/sent message by an active member resets its approval to pending
-- without granting approval rights: the reset is an internal transition, and the member
-- still cannot set approved/rejected directly. Viewers are read-only, so they also cannot
-- trigger due-follow-up notification writes.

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
    perform set_config('app.internal_approval_reset', 'on', true);
    update public.approvals
       set status = 'pending', reviewed_by = null, reviewed_at = null
     where message_id = new.id;
    perform set_config('app.internal_approval_reset', '', true);
  end if;

  return new;
end;
$$;

create or replace function public.guard_approval()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare _uid uuid := auth.uid();
begin
  if tg_op = 'INSERT' and current_setting('app.internal_approval', true) = 'on' then
    return new;
  end if;

  if _uid is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  -- Internal reset caused by editing content of an approved/sent message.
  -- It only moves approved -> pending and never approves or rejects a message.
  if tg_op = 'UPDATE' and current_setting('app.internal_approval_reset', true) = 'on' then
    if old.status = 'approved'
       and new.status = 'pending'
       and new.workspace_id is not distinct from old.workspace_id
       and new.message_id is not distinct from old.message_id
       and public.has_workspace_role(old.workspace_id, array['owner', 'admin', 'member']) then
      new.reviewed_by := null;
      new.reviewed_at := null;
      return new;
    end if;
  end if;

  if tg_op = 'DELETE' then
    if not public.has_workspace_role(old.workspace_id, array['owner', 'admin']) then
      raise exception 'Only owners and admins can delete approvals';
    end if;
    if exists (
      select 1 from public.outreach_messages m
      where m.id = old.message_id and m.workspace_id = old.workspace_id
        and m.status in ('sent', 'manual_sent')
    ) then
      raise exception 'Approvals for sent messages are kept as records';
    end if;
    return old;
  end if;

  if not public.has_workspace_role(new.workspace_id, array['owner', 'admin']) then
    raise exception 'Only owners and admins can review messages';
  end if;

  if tg_op = 'INSERT' then
    new.status := 'pending';
    new.reviewed_by := null;
    new.reviewed_at := null;
    return new;
  end if;

  if new.workspace_id is distinct from old.workspace_id or new.message_id is distinct from old.message_id then
    raise exception 'Approval links cannot be changed';
  end if;

  if new.status is distinct from old.status then
    new.reviewed_by := _uid;
    new.reviewed_at := now();
  end if;

  return new;
end;
$$;

create or replace function public.refresh_due_notifications(p_workspace uuid)
returns integer
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  _count integer := 0;
  _f record;
begin
  if not public.has_workspace_role(p_workspace, array['owner', 'admin', 'member']) then
    raise exception 'You do not have access to this workspace';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('notif:' || p_workspace::text, 0));

  for _f in
    select f.id, l.business_name
    from public.follow_ups f
    join public.leads l on l.id = f.lead_id
    where f.workspace_id = p_workspace
      and f.status = 'pending'
      and f.due_date <= now()
      and not exists (
        select 1 from public.notifications n
        where n.workspace_id = p_workspace and n.type = 'follow_up_due' and n.entity_id = f.id
      )
  loop
    insert into public.notifications (workspace_id, type, title, body, entity_type, entity_id)
    values (p_workspace, 'follow_up_due', 'Follow-up due', 'Follow-up for ' || _f.business_name || ' is due.', 'follow_up', _f.id);
    _count := _count + 1;
  end loop;

  return _count;
end;
$$;
