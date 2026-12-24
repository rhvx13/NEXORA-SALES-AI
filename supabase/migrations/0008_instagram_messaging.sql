-- RUVANTIR SALES AI — 0008 Instagram messaging integration
-- Stores Instagram DM conversations and messages linked to leads.
-- Safe to run repeatedly. No data is deleted.

create table if not exists public.instagram_conversations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  lead_id uuid references public.leads(id) on delete set null,
  igsid text not null check (char_length(igsid) between 1 and 120),
  username text not null default '',
  last_message_at timestamptz not null default now(),
  last_inbound_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, igsid)
);

create table if not exists public.instagram_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  conversation_id uuid not null references public.instagram_conversations(id) on delete cascade,
  direction text not null check (direction in ('in','out')),
  body text not null default '',
  meta_message_id text,
  status text not null default 'received' check (status in ('received','sent','failed')),
  error text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists instagram_conversations_workspace_idx on public.instagram_conversations (workspace_id, last_message_at desc);
create index if not exists instagram_conversations_lead_idx on public.instagram_conversations (lead_id);
create index if not exists instagram_messages_conversation_idx on public.instagram_messages (conversation_id, created_at desc);
create index if not exists instagram_messages_workspace_idx on public.instagram_messages (workspace_id, created_at desc);

drop trigger if exists set_updated_at on public.instagram_conversations;
create trigger set_updated_at before update on public.instagram_conversations
  for each row execute function public.set_updated_at();

alter table public.instagram_conversations enable row level security;
alter table public.instagram_messages enable row level security;

drop policy if exists instagram_conversations_select on public.instagram_conversations;
create policy instagram_conversations_select on public.instagram_conversations for select to authenticated
  using (public.is_workspace_member(workspace_id));
drop policy if exists instagram_conversations_insert on public.instagram_conversations;
create policy instagram_conversations_insert on public.instagram_conversations for insert to authenticated
  with check (public.is_workspace_member(workspace_id));
drop policy if exists instagram_conversations_update on public.instagram_conversations;
create policy instagram_conversations_update on public.instagram_conversations for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));

drop policy if exists instagram_messages_select on public.instagram_messages;
create policy instagram_messages_select on public.instagram_messages for select to authenticated
  using (public.is_workspace_member(workspace_id));
drop policy if exists instagram_messages_insert on public.instagram_messages;
create policy instagram_messages_insert on public.instagram_messages for insert to authenticated
  with check (public.is_workspace_member(workspace_id));
drop policy if exists instagram_messages_update on public.instagram_messages;
create policy instagram_messages_update on public.instagram_messages for update to authenticated
  using (public.is_workspace_member(workspace_id))
  with check (public.is_workspace_member(workspace_id));
