-- NEXORA SALES AI — 0005 campaign operations and new audit actions
-- Adds the fields the Campaign Creation Center and the automation layer need.
-- Safe to run repeatedly. No data is deleted.

alter table public.campaigns
  add column if not exists budget numeric(12,2) check (budget is null or budget >= 0),
  add column if not exists target_languages text[] not null default '{}',
  add column if not exists business_types text[] not null default '{}',
  add column if not exists max_leads integer check (max_leads is null or max_leads between 1 and 5000),
  add column if not exists max_outreach_attempts integer not null default 3 check (max_outreach_attempts between 1 and 20),
  add column if not exists pause_conditions text not null default '',
  add column if not exists created_by uuid references auth.users(id) on delete set null default auth.uid();

-- Keep single-language and single-category campaigns working.
create or replace function public.campaign_defaults()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if coalesce(array_length(new.target_languages, 1), 0) = 0 then
    new.target_languages := array['en'];
  end if;
  if coalesce(array_length(new.business_types, 1), 0) = 0 and new.category <> '' then
    new.business_types := array[new.category];
  end if;
  return new;
end;
$$;

drop trigger if exists trg_campaign_defaults on public.campaigns;
create trigger trg_campaign_defaults
  before insert or update on public.campaigns
  for each row execute function public.campaign_defaults();

revoke all on function public.campaign_defaults() from public, anon, authenticated;

-- Stop an active campaign when a lead in it opts out.
create or replace function public.check_campaign_stop()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.opted_out and not old.opted_out then
    update public.campaigns
       set status = 'paused'
     where id = new.campaign_id
       and workspace_id = new.workspace_id
       and status = 'active';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_check_campaign_stop on public.leads;
create trigger trg_check_campaign_stop
  before insert or update of opted_out on public.leads
  for each row execute function public.check_campaign_stop();

revoke all on function public.check_campaign_stop() from public, anon, authenticated;

-- Pause an active campaign when a lead in it is archived.
create or replace function public.pause_campaign_on_closed_lead()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if tg_op = 'UPDATE' and new.status = 'archived' and old.status is distinct from 'archived' then
    update public.campaigns
       set status = 'paused'
     where id = new.campaign_id
       and workspace_id = new.workspace_id
       and status = 'active';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_pause_campaign_on_closed_lead on public.leads;
create trigger trg_pause_campaign_on_closed_lead
  before update of status on public.leads
  for each row execute function public.pause_campaign_on_closed_lead();

revoke all on function public.pause_campaign_on_closed_lead() from public, anon, authenticated;
