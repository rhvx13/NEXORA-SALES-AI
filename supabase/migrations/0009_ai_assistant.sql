-- RUVANTIR SALES AI — 0009 personal AI assistant history and confirmed workspace actions.
-- Stores chat history and pending action proposals in the member's own workspace.
-- All mutations still run through the signed-in user's RLS-protected client.

create table if not exists public.assistant_messages (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  role text not null check (role in ('user','assistant')),
  content text not null check (char_length(content) between 1 and 12000),
  model text not null default '',
  action jsonb,
  action_status text not null default 'none',
  created_at timestamptz not null default now()
);

alter table public.assistant_messages add column if not exists action jsonb;
alter table public.assistant_messages add column if not exists action_status text not null default 'none';

do $$
begin
  if not exists (
    select 1 from pg_constraint
    where conrelid = 'public.assistant_messages'::regclass
      and conname = 'assistant_messages_action_status_check'
  ) then
    alter table public.assistant_messages
      add constraint assistant_messages_action_status_check
      check (action_status in ('none','pending','processing','completed','dismissed'));
  end if;
end $$;

create index if not exists assistant_messages_owner_idx
  on public.assistant_messages (workspace_id, user_id, created_at);

alter table public.assistant_messages enable row level security;
grant select, insert, update, delete on public.assistant_messages to authenticated;

drop policy if exists assistant_messages_select on public.assistant_messages;
create policy assistant_messages_select on public.assistant_messages for select to authenticated
  using (public.is_workspace_member(workspace_id) and user_id = auth.uid());

drop policy if exists assistant_messages_insert on public.assistant_messages;
create policy assistant_messages_insert on public.assistant_messages for insert to authenticated
  with check (public.is_workspace_member(workspace_id) and user_id = auth.uid());

drop policy if exists assistant_messages_update on public.assistant_messages;
create policy assistant_messages_update on public.assistant_messages for update to authenticated
  using (public.is_workspace_member(workspace_id) and user_id = auth.uid())
  with check (public.is_workspace_member(workspace_id) and user_id = auth.uid());

drop policy if exists assistant_messages_delete on public.assistant_messages;
create policy assistant_messages_delete on public.assistant_messages for delete to authenticated
  using (public.is_workspace_member(workspace_id) and user_id = auth.uid());
