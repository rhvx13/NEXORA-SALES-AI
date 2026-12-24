-- NEXORA SALES AI — 0007 automation settings and outreach guards
-- Adds workspace-level limits used by the campaign automation layer.
-- Safe to run repeatedly. No data is deleted.

alter table public.automation_settings
  add column if not exists max_leads_per_campaign integer check (max_leads_per_campaign is null or max_leads_per_campaign between 1 and 5000),
  add column if not exists max_outreach_attempts integer not null default 3 check (max_outreach_attempts between 1 and 20),
  add column if not exists min_qualification_score integer not null default 40 check (min_qualification_score between 0 and 100),
  add column if not exists allowed_channels text[] not null default '{email,whatsapp}',
  add column if not exists working_hours_start time not null default '09:00',
  add column if not exists working_hours_end time not null default '18:00',
  add column if not exists pause_on_opt_out boolean not null default true,
  add column if not exists require_approval_before_send boolean not null default true;

-- Keep the default channel list valid.
create or replace function public.automation_channel_defaults()
returns trigger language plpgsql security definer set search_path = public
as $$
begin
  if coalesce(array_length(new.allowed_channels, 1), 0) = 0 then
    new.allowed_channels := array['email', 'whatsapp'];
  end if;
  return new;
end;
$$;

drop trigger if exists trg_automation_channel_defaults on public.automation_settings;
create trigger trg_automation_channel_defaults
  before insert or update on public.automation_settings
  for each row execute function public.automation_channel_defaults();

revoke all on function public.automation_channel_defaults() from public, anon, authenticated;
