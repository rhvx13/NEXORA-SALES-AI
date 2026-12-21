-- NEXORA SALES AI — 0003 fix approval insert and preserve already-sent messages
-- New messages start in draft or pending_approval. The approval row must not
-- overwrite the draft state on insert, and a sent/manual_sent message must not
-- be moved back by an approval status change.

create or replace function public.sync_approval_to_message()
returns trigger
language plpgsql security definer set search_path = public
as $$
begin
  if tg_op = 'INSERT' then
    return new;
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
