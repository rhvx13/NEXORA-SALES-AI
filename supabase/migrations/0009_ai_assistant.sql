-- RUVANTIR SALES AI — 0009 personal AI assistant chat history
-- Stores each user's assistant chat messages inside their workspace.
-- Safe to run repeatedly. No data is deleted.

create table if not exists public.assistant_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  role text not null check (role in ('user','assistant')),
  content text not null check (char_length(content) between 1 and 12000),
  model text not null default '',
  created_at timestamptz not null default now()
);

create index if not exists assistant_messages_owner_idx
  on public.assistant_messages (workspace_id, user_id, created_at);

alter table public.assistant_messages enable row level security;

drop policy if exists assistant_messages_select on public.assistant_messages;
create policy assistant_messages_select on public.assistant_messages for select to authenticated
  using (public.is_workspace_member(workspace_id) and user_id = auth.uid());

drop policy if exists assistant_messages_insert on public.assistant_messages;
create policy assistant_messages_insert on public.assistant_messages for insert to authenticated
  with check (public.is_workspace_member(workspace_id) and user_id = auth.uid());

drop policy if exists assistant_messages_delete on public.assistant_messages;
create policy assistant_messages_delete on public.assistant_messages for delete to authenticated
  using (public.is_workspace_member(workspace_id) and user_id = auth.uid());
