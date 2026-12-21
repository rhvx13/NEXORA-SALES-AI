-- NEXORA SALES AI — 0002 security helpers, RLS policies, triggers and RPCs

-- ---------- Security helper functions ----------
create or replace function public.is_workspace_member(_workspace uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.workspace_members wm
    where wm.workspace_id = _workspace and wm.user_id = auth.uid()
  );
$$;

create or replace function public.has_workspace_role(_workspace uuid, _roles text[])
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.workspace_members wm
    where wm.workspace_id = _workspace and wm.user_id = auth.uid() and wm.role = any(_roles)
  );
$$;

create or replace function public.shares_workspace(_user uuid)
returns boolean
language sql stable security definer set search_path = public
as $$
  select exists (
    select 1 from public.workspace_members a
    join public.workspace_members b on a.workspace_id = b.workspace_id
    where a.user_id = auth.uid() and b.user_id = _user
  );
$$;

grant execute on function public.is_workspace_member(uuid) to authenticated;
grant execute on function public.has_workspace_role(uuid, text[]) to authenticated;
grant execute on function public.shares_workspace(uuid) to authenticated;

-- ---------- updated_at ----------
create or replace function public.set_updated_at()
returns trigger language plpgsql as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['profiles','workspaces','services','campaigns','leads','offers','outreach_messages','approvals','follow_ups','integrations','automation_settings'] loop
    execute format('drop trigger if exists set_updated_at on public.%I', t);
    execute format('create trigger set_updated_at before update on public.%I for each row execute function public.set_updated_at()', t);
  end loop;
end $$;

-- ---------- RLS enable ----------
do $$
declare t text;
begin
  foreach t in array array['profiles','workspaces','workspace_members','services','campaigns','lead_sources','leads','lead_notes','lead_activities','offers','outreach_messages','approvals','follow_ups','customer_responses','notifications','integrations','automation_settings','ai_usage_logs','audit_logs'] loop
    execute format('alter table public.%I enable row level security', t);
  end loop;
end $$;

-- profiles: own row, or colleagues in a shared workspace
drop policy if exists profiles_select on public.profiles;
create policy profiles_select on public.profiles for select to authenticated
  using (id = auth.uid() or public.shares_workspace(id));
drop policy if exists profiles_insert on public.profiles;
create policy profiles_insert on public.profiles for insert to authenticated
  with check (id = auth.uid());
drop policy if exists profiles_update on public.profiles;
create policy profiles_update on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- workspaces
drop policy if exists workspaces_select on public.workspaces;
create policy workspaces_select on public.workspaces for select to authenticated
  using (public.is_workspace_member(id));
drop policy if exists workspaces_insert on public.workspaces;
create policy workspaces_insert on public.workspaces for insert to authenticated
  with check (created_by = auth.uid());
drop policy if exists workspaces_update on public.workspaces;
create policy workspaces_update on public.workspaces for update to authenticated
  using (public.has_workspace_role(id, array['owner','admin']))
  with check (public.has_workspace_role(id, array['owner','admin']));
drop policy if exists workspaces_delete on public.workspaces;
create policy workspaces_delete on public.workspaces for delete to authenticated
  using (public.has_workspace_role(id, array['owner']));

-- workspace_members
drop policy if exists workspace_members_select on public.workspace_members;
create policy workspace_members_select on public.workspace_members for select to authenticated
  using (public.is_workspace_member(workspace_id));
drop policy if exists workspace_members_insert on public.workspace_members;
create policy workspace_members_insert on public.workspace_members for insert to authenticated
  with check (public.has_workspace_role(workspace_id, array['owner','admin']));
drop policy if exists workspace_members_update on public.workspace_members;
create policy workspace_members_update on public.workspace_members for update to authenticated
  using (public.has_workspace_role(workspace_id, array['owner','admin']))
  with check (public.has_workspace_role(workspace_id, array['owner','admin']));
drop policy if exists workspace_members_delete on public.workspace_members;
create policy workspace_members_delete on public.workspace_members for delete to authenticated
  using (public.has_workspace_role(workspace_id, array['owner','admin']) and role <> 'owner');

-- Workspace-scoped tables: members can read and write only their workspace rows
do $$
declare t text;
begin
  foreach t in array array['services','campaigns','lead_sources','leads','lead_notes','lead_activities','offers','outreach_messages','approvals','follow_ups','customer_responses','notifications','integrations','automation_settings'] loop
    execute format('drop policy if exists %I on public.%I', t || '_select', t);
    execute format('create policy %I on public.%I for select to authenticated using (public.is_workspace_member(workspace_id))', t || '_select', t);
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.is_workspace_member(workspace_id))', t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.is_workspace_member(workspace_id)) with check (public.is_workspace_member(workspace_id))', t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.is_workspace_member(workspace_id))', t || '_delete', t);
  end loop;
end $$;

-- ai_usage_logs: members read own workspace usage; only the acting user inserts for self
drop policy if exists ai_usage_logs_select on public.ai_usage_logs;
create policy ai_usage_logs_select on public.ai_usage_logs for select to authenticated
  using (public.is_workspace_member(workspace_id));
drop policy if exists ai_usage_logs_insert on public.ai_usage_logs;
create policy ai_usage_logs_insert on public.ai_usage_logs for insert to authenticated
  with check (public.is_workspace_member(workspace_id) and user_id = auth.uid());

-- audit_logs: members read; insert only for self
drop policy if exists audit_logs_select on public.audit_logs;
create policy audit_logs_select on public.audit_logs for select to authenticated
  using (public.is_workspace_member(workspace_id));
drop policy if exists audit_logs_insert on public.audit_logs;
create policy audit_logs_insert on public.audit_logs for insert to authenticated
  with check (public.is_workspace_member(workspace_id) and (user_id = auth.uid() or user_id is null));

-- ---------- New user bootstrap: profile + workspace + default QR menu campaign ----------
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  _workspace_id uuid;
  _service_id uuid;
  _slug text;
  _name text;
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, coalesce(new.email, ''), coalesce(new.raw_user_meta_data->>'full_name', ''))
  on conflict (id) do nothing;

  _slug := 'ws-' || substr(replace(new.id::text, '-', ''), 1, 16);
  _name := coalesce(nullif(btrim(new.raw_user_meta_data->>'company'), ''), split_part(coalesce(new.email, 'My'), '@', 1) || ' workspace');

  insert into public.workspaces (name, slug, created_by)
  values (_name, _slug, new.id)
  returning id into _workspace_id;

  insert into public.workspace_members (workspace_id, user_id, role)
  values (_workspace_id, new.id, 'owner');

  insert into public.services (workspace_id, name, description, currency, language, tone)
  values (
    _workspace_id,
    'Digital restaurant menus with QR codes',
    'We create mobile-friendly digital menus with QR codes for restaurants, cafes and small food businesses. Guests scan a QR code to see the menu in any language. The business can update dishes and prices in minutes, reduce printing costs and collect more direct orders.',
    'EUR', 'en', 'professional'
  ) returning id into _service_id;

  insert into public.campaigns (workspace_id, service_id, name, category, country, city, target_type, keywords)
  values (
    _workspace_id, _service_id, 'Restaurants & Cafes — QR Menus', 'Restaurant', '', '',
    'Restaurants, cafes and small food businesses', 'menu, restaurant, cafe, QR code'
  );

  insert into public.automation_settings (workspace_id) values (_workspace_id);

  insert into public.lead_sources (workspace_id, name, kind, base_url)
  values (_workspace_id, 'Manual entry', 'manual', ''),
         (_workspace_id, 'CSV import', 'csv', ''),
         (_workspace_id, 'OpenStreetMap', 'open_data', 'https://www.openstreetmap.org')
  on conflict (workspace_id, name) do nothing;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- Lead activity audit ----------
create or replace function public.log_lead_activity()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    insert into public.lead_activities (workspace_id, lead_id, user_id, activity_type, description)
    values (new.workspace_id, new.id, auth.uid(), 'created', 'Lead created: ' || new.business_name);
  elsif new.status is distinct from old.status then
    insert into public.lead_activities (workspace_id, lead_id, user_id, activity_type, description)
    values (new.workspace_id, new.id, auth.uid(), 'status_changed', 'Status changed from ' || old.status || ' to ' || new.status);
  end if;
  return new;
end;
$$;

drop trigger if exists log_lead_activity on public.leads;
create trigger log_lead_activity after insert or update of status on public.leads
  for each row execute function public.log_lead_activity();

-- ---------- Notifications ----------
create or replace function public.notify_lead_status()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if new.status = 'converted' and (tg_op = 'INSERT' or old.status is distinct from 'converted') then
    insert into public.notifications (workspace_id, type, title, body, entity_type, entity_id)
    values (new.workspace_id, 'converted', 'Customer converted', new.business_name || ' was marked as a converted customer.', 'lead', new.id);
  end if;
  return new;
end;
$$;

drop trigger if exists notify_lead_status on public.leads;
create trigger notify_lead_status after insert or update of status on public.leads
  for each row execute function public.notify_lead_status();

create or replace function public.notify_message_created()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare _name text;
begin
  if new.status = 'pending_approval' then
    select business_name into _name from public.leads where id = new.lead_id;
    insert into public.notifications (workspace_id, type, title, body, entity_type, entity_id)
    values (new.workspace_id, 'pending_approval', 'Message waiting for approval',
            'A ' || new.channel || ' message for ' || coalesce(_name, 'a prospect') || ' needs your approval.', 'message', new.id);
  end if;
  return new;
end;
$$;

drop trigger if exists notify_message_created on public.outreach_messages;
create trigger notify_message_created after insert on public.outreach_messages
  for each row execute function public.notify_message_created();

-- ---------- Approval workflow ----------
-- A message can be "approved" or "sent" only when its approval row is approved.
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

  if new.status in ('sent','manual_sent') and old.status is distinct from 'approved' then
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

drop trigger if exists guard_outreach_message on public.outreach_messages;
create trigger guard_outreach_message before insert or update on public.outreach_messages
  for each row execute function public.guard_outreach_message();

create or replace function public.sync_approval_to_message()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    update public.outreach_messages set status = 'pending_approval'
     where id = new.message_id and workspace_id = new.workspace_id and status in ('draft');
  elsif new.status is distinct from old.status then
    update public.outreach_messages
       set status = case new.status
                      when 'approved' then 'approved'::public.message_status
                      when 'rejected' then 'rejected'::public.message_status
                      when 'draft' then 'draft'::public.message_status
                      else 'pending_approval'::public.message_status
                    end,
           approved_at = case when new.status = 'approved' then now() else null end,
           approved_by = case when new.status = 'approved' then new.reviewed_by else null end,
           rejected_at = case when new.status = 'rejected' then now() else null end
     where id = new.message_id and workspace_id = new.workspace_id
       and status not in ('sent','manual_sent');
  end if;
  return new;
end;
$$;

drop trigger if exists sync_approval_to_message on public.approvals;
create trigger sync_approval_to_message after insert or update of status on public.approvals
  for each row execute function public.sync_approval_to_message();

-- Every message gets exactly one approval row.
create or replace function public.create_approval_for_message()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  insert into public.approvals (workspace_id, message_id, status)
  values (new.workspace_id, new.id, 'pending')
  on conflict (message_id) do nothing;
  return new;
end;
$$;

drop trigger if exists create_approval_for_message on public.outreach_messages;
create trigger create_approval_for_message after insert on public.outreach_messages
  for each row execute function public.create_approval_for_message();

-- ---------- Follow-up guards ----------
create or replace function public.guard_follow_up()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare _lead public.leads%rowtype;
begin
  if new.status = 'pending' then
    select * into _lead from public.leads where id = new.lead_id and workspace_id = new.workspace_id;
    if not found then
      raise exception 'Lead not found in this workspace';
    end if;
    if _lead.opted_out then
      raise exception 'Follow-up blocked: the prospect opted out';
    end if;
    if _lead.status in ('converted','not_interested','archived') then
      raise exception 'Follow-up blocked: the lead is closed';
    end if;
    if exists (
      select 1 from public.customer_responses cr
      where cr.lead_id = new.lead_id and cr.workspace_id = new.workspace_id
        and cr.response_type <> 'no_response'
    ) then
      raise exception 'Follow-up blocked: the prospect has already replied';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists guard_follow_up on public.follow_ups;
create trigger guard_follow_up before insert or update on public.follow_ups
  for each row execute function public.guard_follow_up();

-- ---------- Customer responses ----------
create or replace function public.handle_customer_response()
returns trigger
language plpgsql security definer set search_path = public
as $$
declare
  _new_status public.lead_status;
  _name text;
begin
  _new_status := case new.response_type
    when 'positive' then 'interested'::public.lead_status
    when 'negative' then 'not_interested'::public.lead_status
    when 'more_info' then 'response_received'::public.lead_status
    when 'meeting_request' then 'negotiation'::public.lead_status
    when 'purchase_interest' then 'negotiation'::public.lead_status
    else null
  end;

  if _new_status is not null then
    update public.leads set status = _new_status
     where id = new.lead_id and workspace_id = new.workspace_id;
  end if;

  if new.response_type <> 'no_response' then
    update public.follow_ups set status = 'cancelled'
     where lead_id = new.lead_id and workspace_id = new.workspace_id and status = 'pending';
  end if;

  select business_name into _name from public.leads where id = new.lead_id;
  insert into public.notifications (workspace_id, type, title, body, entity_type, entity_id)
  values (new.workspace_id, 'customer_response', 'New customer response',
          coalesce(_name, 'A prospect') || ' sent a response: ' || replace(new.response_type::text, '_', ' ') || '.',
          'response', new.id);
  return new;
end;
$$;

drop trigger if exists handle_customer_response on public.customer_responses;
create trigger handle_customer_response after insert on public.customer_responses
  for each row execute function public.handle_customer_response();

-- ---------- Due follow-up notifications (called by the app after login/refresh) ----------
create or replace function public.refresh_due_notifications(p_workspace uuid)
returns integer
language plpgsql security definer set search_path = public
as $$
declare
  _count integer := 0;
  _f record;
begin
  if not public.is_workspace_member(p_workspace) then
    raise exception 'Not a member of this workspace';
  end if;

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

grant execute on function public.refresh_due_notifications(uuid) to authenticated;
