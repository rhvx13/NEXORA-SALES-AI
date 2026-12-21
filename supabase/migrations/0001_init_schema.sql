-- NEXORA SALES AI — 0001 initial schema
-- Safe to apply once to an empty database. All tables use UUID keys and workspace-level RLS.

create extension if not exists pgcrypto;

-- ---------- Enums ----------
do $$ begin
  create type public.lead_status as enum ('new','analyzed','qualified','offer_prepared','awaiting_approval','approved','contacted','response_received','interested','negotiation','converted','not_interested','archived');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.message_channel as enum ('email','whatsapp','instagram','facebook');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.message_status as enum ('draft','pending_approval','approved','rejected','sent','manual_sent','cancelled');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.approval_status as enum ('pending','approved','rejected','draft');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.response_type as enum ('positive','negative','no_response','more_info','meeting_request','purchase_interest');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.followup_status as enum ('pending','completed','cancelled','skipped');
exception when duplicate_object then null; end $$;

do $$ begin
  create type public.notification_type as enum ('new_lead','pending_approval','follow_up_due','customer_response','converted','system_error','info');
exception when duplicate_object then null; end $$;

-- ---------- Core tables ----------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null default '',
  full_name text not null default '',
  company text not null default '',
  phone text not null default '',
  language text not null default 'en' check (language in ('en','fr','ar')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null check (char_length(name) between 1 and 120),
  slug text not null unique,
  created_by uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','admin','member','viewer')),
  joined_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);

create table if not exists public.services (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 160),
  description text not null default '',
  default_price numeric(12,2) check (default_price is null or default_price >= 0),
  currency text not null default 'EUR' check (char_length(currency) = 3),
  language text not null default 'en' check (language in ('en','fr','ar')),
  tone text not null default 'professional' check (tone in ('professional','friendly','direct','formal')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.lead_sources (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  kind text not null default 'manual' check (kind in ('manual','csv','open_data','search_api','other')),
  base_url text not null default '',
  notes text not null default '',
  created_at timestamptz not null default now(),
  unique (workspace_id, name)
);

create table if not exists public.campaigns (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  service_id uuid references public.services(id) on delete set null,
  name text not null check (char_length(name) between 1 and 160),
  category text not null default '',
  country text not null default '',
  city text not null default '',
  target_type text not null default '',
  keywords text not null default '',
  status text not null default 'active' check (status in ('active','paused','archived')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.leads (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  campaign_id uuid references public.campaigns(id) on delete set null,
  source_id uuid references public.lead_sources(id) on delete set null,
  business_name text not null check (char_length(business_name) between 1 and 200),
  category text not null default '',
  country text not null default '',
  city text not null default '',
  target_type text not null default '',
  website text,
  email text,
  phone text,
  whatsapp text,
  instagram_url text,
  facebook_url text,
  source_url text,
  discovery_date date not null default current_date,
  verification_status text not null default 'unverified' check (verification_status in ('unverified','partial','verified')),
  quality_score integer not null default 0 check (quality_score between 0 and 100),
  status public.lead_status not null default 'new',
  notes text not null default '',
  ai_analysis jsonb,
  analysis_method text check (analysis_method is null or analysis_method in ('ai','rules')),
  opted_out boolean not null default false,
  dedupe_key text generated always as (lower(btrim(business_name)) || '|' || lower(btrim(coalesce(city,''))) || '|' || lower(btrim(coalesce(country,'')))) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, dedupe_key)
);

create table if not exists public.lead_notes (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null default auth.uid(),
  content text not null check (char_length(content) between 1 and 4000),
  created_at timestamptz not null default now()
);

create table if not exists public.lead_activities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null,
  activity_type text not null,
  description text not null,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create table if not exists public.offers (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  service_id uuid references public.services(id) on delete set null,
  title text not null default '',
  introduction text not null default '',
  problem text not null default '',
  solution text not null default '',
  benefits jsonb not null default '[]'::jsonb,
  price numeric(12,2) check (price is null or price >= 0),
  currency text not null default 'EUR',
  price_display text not null default '',
  call_to_action text not null default '',
  customer_needs text not null default '',
  language text not null default 'en' check (language in ('en','fr','ar')),
  tone text not null default 'professional' check (tone in ('professional','friendly','direct','formal')),
  status text not null default 'saved' check (status in ('draft','saved')),
  generated_by text not null default 'manual' check (generated_by in ('ai','template','manual')),
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.outreach_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  offer_id uuid references public.offers(id) on delete set null,
  channel public.message_channel not null,
  language text not null default 'en' check (language in ('en','fr','ar')),
  tone text not null default 'professional' check (tone in ('professional','friendly','direct','formal')),
  subject text not null default '',
  body text not null check (char_length(body) between 1 and 8000),
  status public.message_status not null default 'pending_approval',
  generated_at timestamptz not null default now(),
  proposed_send_date date,
  approved_at timestamptz,
  approved_by uuid references auth.users(id) on delete set null,
  rejected_at timestamptz,
  sent_at timestamptz,
  sent_by uuid references auth.users(id) on delete set null,
  send_notes text not null default '',
  generated_by text not null default 'ai' check (generated_by in ('ai','template','manual')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.approvals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  message_id uuid not null unique references public.outreach_messages(id) on delete cascade,
  status public.approval_status not null default 'pending',
  notes text not null default '',
  reviewed_by uuid references auth.users(id) on delete set null,
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.follow_ups (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  message_id uuid references public.outreach_messages(id) on delete set null,
  due_date timestamptz not null,
  channel public.message_channel not null default 'email',
  draft_subject text not null default '',
  draft_body text not null default '',
  status public.followup_status not null default 'pending',
  notes text not null default '',
  completed_at timestamptz,
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.customer_responses (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id uuid not null references public.leads(id) on delete cascade,
  message_id uuid references public.outreach_messages(id) on delete set null,
  response_type public.response_type not null,
  content text not null default '',
  suggested_reply text not null default '',
  received_at timestamptz not null default now(),
  created_by uuid references auth.users(id) on delete set null default auth.uid(),
  created_at timestamptz not null default now()
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid references auth.users(id) on delete cascade,
  type public.notification_type not null default 'info',
  title text not null,
  body text not null default '',
  entity_type text not null default '',
  entity_id uuid,
  read_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists public.integrations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  provider text not null,
  status text not null default 'not_configured' check (status in ('not_configured','configured','connected','error')),
  config jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, provider)
);

create table if not exists public.automation_settings (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null unique references public.workspaces(id) on delete cascade,
  ai_enabled boolean not null default true,
  follow_up_days integer not null default 3 check (follow_up_days between 1 and 60),
  notify_followups boolean not null default true,
  daily_ai_limit integer not null default 60 check (daily_ai_limit between 1 and 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.ai_usage_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  task text not null,
  model text not null default '',
  status text not null,
  prompt_tokens integer not null default 0,
  completion_tokens integer not null default 0,
  latency_ms integer not null default 0,
  error text not null default '',
  created_at timestamptz not null default now()
);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid references auth.users(id) on delete set null default auth.uid(),
  action text not null,
  entity_type text not null default '',
  entity_id uuid,
  metadata jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

-- ---------- Indexes ----------
create index if not exists leads_workspace_idx on public.leads (workspace_id);
create index if not exists leads_workspace_status_idx on public.leads (workspace_id, status);
create index if not exists leads_workspace_score_idx on public.leads (workspace_id, quality_score desc);
create index if not exists leads_workspace_created_idx on public.leads (workspace_id, created_at desc);
create index if not exists leads_workspace_city_idx on public.leads (workspace_id, city);
create index if not exists leads_workspace_category_idx on public.leads (workspace_id, category);
create index if not exists lead_notes_lead_idx on public.lead_notes (lead_id, created_at desc);
create index if not exists lead_activities_lead_idx on public.lead_activities (lead_id, created_at desc);
create index if not exists lead_activities_workspace_idx on public.lead_activities (workspace_id, created_at desc);
create index if not exists campaigns_workspace_idx on public.campaigns (workspace_id);
create index if not exists services_workspace_idx on public.services (workspace_id);
create index if not exists offers_workspace_idx on public.offers (workspace_id);
create index if not exists offers_lead_idx on public.offers (lead_id, created_at desc);
create index if not exists outreach_messages_workspace_idx on public.outreach_messages (workspace_id);
create index if not exists outreach_messages_status_idx on public.outreach_messages (workspace_id, status);
create index if not exists outreach_messages_lead_idx on public.outreach_messages (lead_id, created_at desc);
create index if not exists approvals_workspace_idx on public.approvals (workspace_id, status);
create index if not exists follow_ups_workspace_idx on public.follow_ups (workspace_id, status, due_date);
create index if not exists follow_ups_lead_idx on public.follow_ups (lead_id, created_at desc);
create unique index if not exists follow_ups_one_pending_per_lead on public.follow_ups (lead_id) where status = 'pending';
create index if not exists customer_responses_workspace_idx on public.customer_responses (workspace_id, created_at desc);
create index if not exists customer_responses_lead_idx on public.customer_responses (lead_id, created_at desc);
create index if not exists notifications_workspace_idx on public.notifications (workspace_id, created_at desc);
create index if not exists ai_usage_logs_workspace_idx on public.ai_usage_logs (workspace_id, created_at desc);
create index if not exists ai_usage_logs_user_idx on public.ai_usage_logs (user_id, created_at desc);
create index if not exists audit_logs_workspace_idx on public.audit_logs (workspace_id, created_at desc);
create index if not exists workspace_members_user_idx on public.workspace_members (user_id);
