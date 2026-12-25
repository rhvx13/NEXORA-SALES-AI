-- RUVANTIR SALES AI — 0010 security hardening
-- Fixes: role-based write policies, membership privilege escalation, approval forgery,
-- cross-workspace references, append-only logs, atomic AI rate limits, atomic Instagram
-- send claim, webhook deduplication, notification race, privilege cleanup, URL/price bounds.
-- Safe to run once. No existing business data is deleted.

-- ---------- 1. Columns and unique constraints ----------
alter table public.outreach_messages
  add column if not exists dispatch_started_at timestamptz,
  add column if not exists dispatch_started_by uuid;

create unique index if not exists instagram_messages_meta_message_id_uidx
  on public.instagram_messages (meta_message_id)
  where meta_message_id is not null;

-- ---------- 2. Data bounds (stored links must be http/https, prices bounded) ----------
alter table public.leads
  add constraint leads_website_http_check check (website is null or website = '' or website ~* '^https?://'),
  add constraint leads_instagram_http_check check (instagram_url is null or instagram_url = '' or instagram_url ~* '^https?://'),
  add constraint leads_facebook_http_check check (facebook_url is null or facebook_url = '' or facebook_url ~* '^https?://'),
  add constraint leads_source_http_check check (source_url is null or source_url = '' or source_url ~* '^https?://');

alter table public.offers
  add constraint offers_price_range_check check (price is null or (price >= 0 and price <= 10000000));

alter table public.services
  add constraint services_default_price_range_check check (default_price is null or (default_price >= 0 and default_price <= 10000000));

-- ---------- 3. New user bootstrap: sanitize metadata lengths ----------
create or replace function public.handle_new_user()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  _workspace_id uuid;
  _service_id uuid;
  _slug text;
  _name text;
begin
  insert into public.profiles (id, email, full_name)
  values (new.id, left(coalesce(new.email, ''), 254), left(coalesce(new.raw_user_meta_data->>'full_name', ''), 100))
  on conflict (id) do nothing;

  _slug := 'ws-' || substr(replace(new.id::text, '-', ''), 1, 16);
  _name := btrim(left(coalesce(new.raw_user_meta_data->>'company', ''), 120));
  if _name = '' then
    _name := btrim(left(split_part(coalesce(new.email, 'My'), '@', 1), 100)) || ' workspace';
  end if;
  if char_length(_name) < 1 then
    _name := 'My workspace';
  end if;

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

-- ---------- 4. Due follow-up notifications: serialize per workspace (race guard) ----------
create or replace function public.refresh_due_notifications(p_workspace uuid)
returns integer
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  _count integer := 0;
  _f record;
begin
  if not public.is_workspace_member(p_workspace) then
    raise exception 'Not a member of this workspace';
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

-- ---------- 5. Workspace membership escalation guard ----------
create or replace function public.guard_workspace_members()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
declare _uid uuid := auth.uid();
begin
  if _uid is null then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.role = 'owner' and not public.has_workspace_role(new.workspace_id, array['owner']) then
      raise exception 'Only the workspace owner can add another owner';
    end if;
    return new;
  elsif tg_op = 'UPDATE' then
    if new.workspace_id is distinct from old.workspace_id or new.user_id is distinct from old.user_id then
      raise exception 'Membership identity cannot be changed';
    end if;
    if old.role = 'owner' then
      raise exception 'The workspace owner role cannot be changed here';
    end if;
    if new.role = 'owner' and not public.has_workspace_role(new.workspace_id, array['owner']) then
      raise exception 'Only the workspace owner can grant the owner role';
    end if;
    return new;
  else
    if old.role = 'owner' then
      raise exception 'The workspace owner cannot be removed';
    end if;
    return old;
  end if;
end;
$$;

drop trigger if exists guard_workspace_members on public.workspace_members;
create trigger guard_workspace_members
  before insert or update or delete on public.workspace_members
  for each row execute function public.guard_workspace_members();

-- ---------- 6. Approval guard: only owner/admin can review, reviewer is the acting user ----------
create or replace function public.create_approval_for_message()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  perform set_config('app.internal_approval', 'on', true);
  insert into public.approvals (workspace_id, message_id, status)
  values (new.workspace_id, new.id, 'pending')
  on conflict (message_id) do nothing;
  perform set_config('app.internal_approval', '', true);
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

drop trigger if exists guard_approval on public.approvals;
create trigger guard_approval
  before insert or update or delete on public.approvals
  for each row execute function public.guard_approval();

-- ---------- 7. Cross-workspace reference guard ----------
create or replace function public.guard_workspace_refs()
returns trigger
language plpgsql security definer set search_path = public, pg_temp
as $$
begin
  if tg_table_name = 'campaigns' then
    if new.service_id is not null and not exists (
      select 1 from public.services s where s.id = new.service_id and s.workspace_id = new.workspace_id
    ) then raise exception 'Service does not belong to this workspace'; end if;

  elsif tg_table_name = 'leads' then
    if new.campaign_id is not null and not exists (
      select 1 from public.campaigns c where c.id = new.campaign_id and c.workspace_id = new.workspace_id
    ) then raise exception 'Campaign does not belong to this workspace'; end if;
    if new.source_id is not null and not exists (
      select 1 from public.lead_sources ls where ls.id = new.source_id and ls.workspace_id = new.workspace_id
    ) then raise exception 'Lead source does not belong to this workspace'; end if;

  elsif tg_table_name in ('lead_notes', 'lead_activities') then
    if new.lead_id is not null and not exists (
      select 1 from public.leads l where l.id = new.lead_id and l.workspace_id = new.workspace_id
    ) then raise exception 'Lead does not belong to this workspace'; end if;

  elsif tg_table_name = 'offers' then
    if new.lead_id is not null and not exists (
      select 1 from public.leads l where l.id = new.lead_id and l.workspace_id = new.workspace_id
    ) then raise exception 'Lead does not belong to this workspace'; end if;
    if new.service_id is not null and not exists (
      select 1 from public.services s where s.id = new.service_id and s.workspace_id = new.workspace_id
    ) then raise exception 'Service does not belong to this workspace'; end if;

  elsif tg_table_name = 'outreach_messages' then
    if new.lead_id is not null and not exists (
      select 1 from public.leads l where l.id = new.lead_id and l.workspace_id = new.workspace_id
    ) then raise exception 'Lead does not belong to this workspace'; end if;
    if new.offer_id is not null and not exists (
      select 1 from public.offers o where o.id = new.offer_id and o.workspace_id = new.workspace_id
    ) then raise exception 'Offer does not belong to this workspace'; end if;

  elsif tg_table_name = 'approvals' then
    if new.message_id is not null and not exists (
      select 1 from public.outreach_messages m where m.id = new.message_id and m.workspace_id = new.workspace_id
    ) then raise exception 'Message does not belong to this workspace'; end if;

  elsif tg_table_name = 'follow_ups' then
    if new.lead_id is not null and not exists (
      select 1 from public.leads l where l.id = new.lead_id and l.workspace_id = new.workspace_id
    ) then raise exception 'Lead does not belong to this workspace'; end if;
    if new.message_id is not null and not exists (
      select 1 from public.outreach_messages m where m.id = new.message_id and m.workspace_id = new.workspace_id
    ) then raise exception 'Message does not belong to this workspace'; end if;

  elsif tg_table_name = 'customer_responses' then
    if new.lead_id is not null and not exists (
      select 1 from public.leads l where l.id = new.lead_id and l.workspace_id = new.workspace_id
    ) then raise exception 'Lead does not belong to this workspace'; end if;
    if new.message_id is not null and not exists (
      select 1 from public.outreach_messages m where m.id = new.message_id and m.workspace_id = new.workspace_id
    ) then raise exception 'Message does not belong to this workspace'; end if;

  elsif tg_table_name = 'instagram_conversations' then
    if new.lead_id is not null and not exists (
      select 1 from public.leads l where l.id = new.lead_id and l.workspace_id = new.workspace_id
    ) then raise exception 'Lead does not belong to this workspace'; end if;

  elsif tg_table_name = 'instagram_messages' then
    if new.conversation_id is not null and not exists (
      select 1 from public.instagram_conversations c where c.id = new.conversation_id and c.workspace_id = new.workspace_id
    ) then raise exception 'Conversation does not belong to this workspace'; end if;
  end if;

  return new;
end;
$$;

drop trigger if exists guard_workspace_refs on public.campaigns;
create trigger guard_workspace_refs before insert or update of workspace_id, service_id on public.campaigns
  for each row execute function public.guard_workspace_refs();
drop trigger if exists guard_workspace_refs on public.leads;
create trigger guard_workspace_refs before insert or update of workspace_id, campaign_id, source_id on public.leads
  for each row execute function public.guard_workspace_refs();
drop trigger if exists guard_workspace_refs on public.lead_notes;
create trigger guard_workspace_refs before insert or update of workspace_id, lead_id on public.lead_notes
  for each row execute function public.guard_workspace_refs();
drop trigger if exists guard_workspace_refs on public.lead_activities;
create trigger guard_workspace_refs before insert or update of workspace_id, lead_id on public.lead_activities
  for each row execute function public.guard_workspace_refs();
drop trigger if exists guard_workspace_refs on public.offers;
create trigger guard_workspace_refs before insert or update of workspace_id, lead_id, service_id on public.offers
  for each row execute function public.guard_workspace_refs();
drop trigger if exists guard_workspace_refs on public.outreach_messages;
create trigger guard_workspace_refs before insert or update of workspace_id, lead_id, offer_id on public.outreach_messages
  for each row execute function public.guard_workspace_refs();
drop trigger if exists guard_workspace_refs on public.approvals;
create trigger guard_workspace_refs before insert or update of workspace_id, message_id on public.approvals
  for each row execute function public.guard_workspace_refs();
drop trigger if exists guard_workspace_refs on public.follow_ups;
create trigger guard_workspace_refs before insert or update of workspace_id, lead_id, message_id on public.follow_ups
  for each row execute function public.guard_workspace_refs();
drop trigger if exists guard_workspace_refs on public.customer_responses;
create trigger guard_workspace_refs before insert or update of workspace_id, lead_id, message_id on public.customer_responses
  for each row execute function public.guard_workspace_refs();
drop trigger if exists guard_workspace_refs on public.instagram_conversations;
create trigger guard_workspace_refs before insert or update of workspace_id, lead_id on public.instagram_conversations
  for each row execute function public.guard_workspace_refs();
drop trigger if exists guard_workspace_refs on public.instagram_messages;
create trigger guard_workspace_refs before insert or update of workspace_id, conversation_id on public.instagram_messages
  for each row execute function public.guard_workspace_refs();

-- ---------- 8. Role-based write policies ----------
-- Owner/admin only write tables: services, campaigns, offers, automation_settings, integrations, lead_sources.
do $$
declare t text;
begin
  foreach t in array array['services', 'campaigns', 'offers', 'automation_settings', 'integrations', 'lead_sources'] loop
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.has_workspace_role(workspace_id, array[''owner'',''admin'']))', t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.has_workspace_role(workspace_id, array[''owner'',''admin''])) with check (public.has_workspace_role(workspace_id, array[''owner'',''admin'']))', t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.has_workspace_role(workspace_id, array[''owner'',''admin'']))', t || '_delete', t);
  end loop;
end $$;

-- Approvals: any member reads; only owner/admin writes (also enforced by guard_approval).
drop policy if exists approvals_insert on public.approvals;
create policy approvals_insert on public.approvals for insert to authenticated
  with check (public.has_workspace_role(workspace_id, array['owner','admin']));
drop policy if exists approvals_update on public.approvals;
create policy approvals_update on public.approvals for update to authenticated
  using (public.has_workspace_role(workspace_id, array['owner','admin']))
  with check (public.has_workspace_role(workspace_id, array['owner','admin']));
drop policy if exists approvals_delete on public.approvals;
create policy approvals_delete on public.approvals for delete to authenticated
  using (public.has_workspace_role(workspace_id, array['owner','admin']));

-- leads: active roles create/update; only owner/admin delete.
drop policy if exists leads_insert on public.leads;
create policy leads_insert on public.leads for insert to authenticated
  with check (public.has_workspace_role(workspace_id, array['owner','admin','member']));
drop policy if exists leads_update on public.leads;
create policy leads_update on public.leads for update to authenticated
  using (public.has_workspace_role(workspace_id, array['owner','admin','member']))
  with check (public.has_workspace_role(workspace_id, array['owner','admin','member']));
drop policy if exists leads_delete on public.leads;
create policy leads_delete on public.leads for delete to authenticated
  using (public.has_workspace_role(workspace_id, array['owner','admin']));

-- lead_notes: active roles write notes.
drop policy if exists lead_notes_insert on public.lead_notes;
create policy lead_notes_insert on public.lead_notes for insert to authenticated
  with check (public.has_workspace_role(workspace_id, array['owner','admin','member']));
drop policy if exists lead_notes_update on public.lead_notes;
create policy lead_notes_update on public.lead_notes for update to authenticated
  using (public.has_workspace_role(workspace_id, array['owner','admin','member']))
  with check (public.has_workspace_role(workspace_id, array['owner','admin','member']));
drop policy if exists lead_notes_delete on public.lead_notes;
create policy lead_notes_delete on public.lead_notes for delete to authenticated
  using (public.has_workspace_role(workspace_id, array['owner','admin','member']));

-- lead_activities: active roles append; owner/admin can edit/delete.
drop policy if exists lead_activities_insert on public.lead_activities;
create policy lead_activities_insert on public.lead_activities for insert to authenticated
  with check (public.has_workspace_role(workspace_id, array['owner','admin','member']));
drop policy if exists lead_activities_update on public.lead_activities;
create policy lead_activities_update on public.lead_activities for update to authenticated
  using (public.has_workspace_role(workspace_id, array['owner','admin']))
  with check (public.has_workspace_role(workspace_id, array['owner','admin']));
drop policy if exists lead_activities_delete on public.lead_activities;
create policy lead_activities_delete on public.lead_activities for delete to authenticated
  using (public.has_workspace_role(workspace_id, array['owner','admin']));

-- outreach_messages: active roles draft/edit; only owner/admin delete.
drop policy if exists outreach_messages_insert on public.outreach_messages;
create policy outreach_messages_insert on public.outreach_messages for insert to authenticated
  with check (public.has_workspace_role(workspace_id, array['owner','admin','member']));
drop policy if exists outreach_messages_update on public.outreach_messages;
create policy outreach_messages_update on public.outreach_messages for update to authenticated
  using (public.has_workspace_role(workspace_id, array['owner','admin','member']))
  with check (public.has_workspace_role(workspace_id, array['owner','admin','member']));
drop policy if exists outreach_messages_delete on public.outreach_messages;
create policy outreach_messages_delete on public.outreach_messages for delete to authenticated
  using (public.has_workspace_role(workspace_id, array['owner','admin']));

-- follow_ups and customer_responses: active roles work; owner/admin delete.
do $$
declare t text;
begin
  foreach t in array array['follow_ups', 'customer_responses'] loop
    execute format('drop policy if exists %I on public.%I', t || '_insert', t);
    execute format('create policy %I on public.%I for insert to authenticated with check (public.has_workspace_role(workspace_id, array[''owner'',''admin'',''member'']))', t || '_insert', t);
    execute format('drop policy if exists %I on public.%I', t || '_update', t);
    execute format('create policy %I on public.%I for update to authenticated using (public.has_workspace_role(workspace_id, array[''owner'',''admin'',''member''])) with check (public.has_workspace_role(workspace_id, array[''owner'',''admin'',''member'']))', t || '_update', t);
    execute format('drop policy if exists %I on public.%I', t || '_delete', t);
    execute format('create policy %I on public.%I for delete to authenticated using (public.has_workspace_role(workspace_id, array[''owner'',''admin'']))', t || '_delete', t);
  end loop;
end $$;

-- notifications: active roles manage their in-app notifications; viewers read only.
drop policy if exists notifications_insert on public.notifications;
create policy notifications_insert on public.notifications for insert to authenticated
  with check (public.has_workspace_role(workspace_id, array['owner','admin','member']));
drop policy if exists notifications_update on public.notifications;
create policy notifications_update on public.notifications for update to authenticated
  using (public.has_workspace_role(workspace_id, array['owner','admin','member']))
  with check (public.has_workspace_role(workspace_id, array['owner','admin','member']));
drop policy if exists notifications_delete on public.notifications;
create policy notifications_delete on public.notifications for delete to authenticated
  using (public.has_workspace_role(workspace_id, array['owner','admin','member']));

-- audit_logs: append-only, user can only write logs under own user id.
drop policy if exists audit_logs_insert on public.audit_logs;
create policy audit_logs_insert on public.audit_logs for insert to authenticated
  with check (public.is_workspace_member(workspace_id) and user_id = auth.uid() and public.has_workspace_role(workspace_id, array['owner','admin','member']));

-- ai_usage_logs: readable by workspace members; writes only via server/RPC.
drop policy if exists ai_usage_logs_insert on public.ai_usage_logs;

-- Instagram tables: readable by workspace members; writes only via server (webhook/edge).
drop policy if exists instagram_conversations_insert on public.instagram_conversations;
drop policy if exists instagram_conversations_update on public.instagram_conversations;
drop policy if exists instagram_messages_insert on public.instagram_messages;
drop policy if exists instagram_messages_update on public.instagram_messages;

-- Workspaces are created only by the signup trigger (security definer), not by arbitrary clients.
drop policy if exists workspaces_insert on public.workspaces;

-- ---------- 9. Atomic AI rate-limit reservation ----------
create or replace function public.claim_ai_request(p_workspace uuid, p_task text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  _uid uuid := auth.uid();
  _settings public.automation_settings%rowtype;
  _daily_limit integer := 60;
  _used_min integer;
  _used_day integer;
  _log_id uuid;
  _day_start timestamptz := date_trunc('day', now() at time zone 'utc') at time zone 'utc';
  _task text := left(coalesce(nullif(btrim(p_task), ''), 'unknown'), 40);
  _counted constant text[] := array['success','error','invalid_response','model_unavailable','ai_timeout','pending'];
begin
  if _uid is null then
    return jsonb_build_object('allowed', false, 'code', 'NOT_AUTHENTICATED', 'error', 'Please sign in again.');
  end if;
  if not public.has_workspace_role(p_workspace, array['owner', 'admin', 'member']) then
    return jsonb_build_object('allowed', false, 'code', 'FORBIDDEN', 'error', 'You do not have access to this workspace.');
  end if;

  select * into _settings from public.automation_settings where workspace_id = p_workspace;
  if found then
    if _settings.ai_enabled = false then
      return jsonb_build_object('allowed', false, 'code', 'AI_DISABLED', 'error', 'AI features are disabled in workspace settings.');
    end if;
    _daily_limit := greatest(1, least(coalesce(_settings.daily_ai_limit, 60), 500));
  end if;

  -- Lock order: user first, then workspace. Serializes concurrent requests per user and workspace.
  perform pg_advisory_xact_lock(hashtextextended('ai-user:' || _uid::text, 0));
  perform pg_advisory_xact_lock(hashtextextended('ai-ws:' || p_workspace::text, 0));

  select count(*) into _used_min
  from public.ai_usage_logs
  where user_id = _uid
    and created_at >= now() - interval '1 minute'
    and status = any(_counted)
    and (status <> 'pending' or created_at > now() - interval '2 minutes');

  if _used_min >= 12 then
    return jsonb_build_object('allowed', false, 'code', 'RATE_LIMITED', 'error', 'Rate limit reached (12 AI requests per minute). Wait a minute and try again.');
  end if;

  select count(*) into _used_day
  from public.ai_usage_logs
  where workspace_id = p_workspace
    and created_at >= _day_start
    and status = any(_counted)
    and (status <> 'pending' or created_at > now() - interval '2 minutes');

  if _used_day >= _daily_limit then
    return jsonb_build_object('allowed', false, 'code', 'RATE_LIMITED', 'error', 'Daily AI limit reached (' || _daily_limit || ' requests). You can raise the limit in Settings or try again tomorrow (UTC).');
  end if;

  insert into public.ai_usage_logs (workspace_id, user_id, task, model, status)
  values (p_workspace, _uid, _task, '', 'pending')
  returning id into _log_id;

  return jsonb_build_object('allowed', true, 'log_id', _log_id);
end;
$$;

-- ---------- 10. Discovery usage logging (client discovery runs in the browser) ----------
create or replace function public.log_discovery_search(p_workspace uuid, p_status text, p_latency_ms integer, p_error text default '')
returns void
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  _uid uuid := auth.uid();
  _status text := case when p_status = 'success' then 'success' else 'error' end;
  _latency integer := greatest(0, least(coalesce(p_latency_ms, 0), 3600000));
begin
  if _uid is null then
    raise exception 'Not authenticated';
  end if;
  if not public.has_workspace_role(p_workspace, array['owner', 'admin', 'member']) then
    raise exception 'You do not have access to this workspace';
  end if;
  insert into public.ai_usage_logs (workspace_id, user_id, task, model, status, latency_ms, error)
  values (p_workspace, _uid, 'discovery', 'openstreetmap', _status, _latency, left(coalesce(p_error, ''), 100));
end;
$$;

-- ---------- 11. Atomic Instagram send claim (prevents double send race) ----------
create or replace function public.claim_instagram_send(p_workspace uuid, p_message_id uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  _uid uuid := auth.uid();
  _msg public.outreach_messages%rowtype;
  _approval public.approval_status;
begin
  if _uid is null then
    raise exception 'Not authenticated';
  end if;
  if not public.has_workspace_role(p_workspace, array['owner', 'admin', 'member']) then
    return false;
  end if;

  select * into _msg
  from public.outreach_messages
  where id = p_message_id and workspace_id = p_workspace
  for update;

  if not found then return false; end if;
  if _msg.channel <> 'instagram' or _msg.status <> 'approved' then return false; end if;

  select status into _approval
  from public.approvals
  where message_id = _msg.id and workspace_id = p_workspace;

  if _approval is distinct from 'approved' then return false; end if;

  -- A fresh lock means another request is sending right now.
  if _msg.dispatch_started_at is not null and _msg.dispatch_started_at > now() - interval '2 minutes' then
    return false;
  end if;

  update public.outreach_messages
     set dispatch_started_at = now(), dispatch_started_by = _uid
   where id = _msg.id;

  return true;
end;
$$;

create or replace function public.release_instagram_send(p_message_id uuid)
returns boolean
language plpgsql security definer set search_path = public, pg_temp
as $$
declare
  _uid uuid := auth.uid();
  _msg public.outreach_messages%rowtype;
begin
  if _uid is null then return false; end if;
  select * into _msg from public.outreach_messages where id = p_message_id;
  if not found then return false; end if;
  if not public.has_workspace_role(_msg.workspace_id, array['owner', 'admin', 'member']) then return false; end if;
  if _msg.dispatch_started_by is distinct from _uid then return false; end if;
  update public.outreach_messages
     set dispatch_started_at = null, dispatch_started_by = null
   where id = p_message_id and status = 'approved';
  return true;
end;
$$;

-- ---------- 12. Column-level write limits on outreach_messages ----------
-- Clients may edit draft content and mark approved messages as sent, but cannot set
-- workspace/lead links, approval stamps, or the internal send-lock columns.
revoke insert, update on public.outreach_messages from authenticated;
grant insert (workspace_id, lead_id, offer_id, channel, language, tone, subject, body, status, proposed_send_date, generated_by, generated_at)
  on public.outreach_messages to authenticated;
grant update (offer_id, channel, language, tone, subject, body, status, proposed_send_date, generated_by, generated_at, sent_at, sent_by, send_notes)
  on public.outreach_messages to authenticated;

-- ---------- 13. Privilege cleanup ----------
-- No direct anonymous table access; RLS policies are for authenticated members only.
revoke all on all tables in schema public from anon;
-- TRUNCATE ignores RLS, so authenticated users must never hold it.
revoke truncate, references, trigger on all tables in schema public from authenticated;

-- Logs and integration tables are written only by trusted server code / security definer RPCs.
revoke insert, update, delete on public.ai_usage_logs from authenticated;
revoke update, delete on public.audit_logs from authenticated;
revoke insert, update, delete on public.instagram_conversations, public.instagram_messages from authenticated;
revoke delete on public.profiles from authenticated;

-- Functions: no default PUBLIC/anon execute. Grant only the helpers and RPCs the app needs.
revoke execute on all functions in schema public from public, anon;
grant execute on function public.is_workspace_member(uuid) to authenticated, service_role;
grant execute on function public.has_workspace_role(uuid, text[]) to authenticated, service_role;
grant execute on function public.shares_workspace(uuid) to authenticated, service_role;
grant execute on function public.refresh_due_notifications(uuid) to authenticated, service_role;
grant execute on function public.claim_ai_request(uuid, text) to authenticated, service_role;
grant execute on function public.log_discovery_search(uuid, text, integer, text) to authenticated, service_role;
grant execute on function public.claim_instagram_send(uuid, uuid) to authenticated, service_role;
grant execute on function public.release_instagram_send(uuid) to authenticated, service_role;

-- Signup trigger runs under the auth admin role.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'supabase_auth_admin') then
    grant execute on function public.handle_new_user() to supabase_auth_admin;
  end if;
end $$;
