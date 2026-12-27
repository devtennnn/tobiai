-- Membership helper lives in a non-exposed schema and only ever answers for the calling user.
create function app.is_member(ws uuid, min_role public.member_role default 'staff') returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.memberships m
    where m.workspace_id = ws and m.user_id = (select auth.uid()) and m.role <= min_role)
$$;
revoke all on function app.is_member(uuid, public.member_role) from public;
grant execute on function app.is_member(uuid, public.member_role) to authenticated;

-- Deny by default: RLS on everything, and strip any default Supabase grants.
do $$ declare t text; begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
  end loop;
end $$;

-- Tenant tables any member may read.
do $$ declare t text; begin
  foreach t in array array['subscriptions','channel_connections','contacts','contact_identities','conversations','messages','ai_suggestions',
    'conversation_notes','agent_settings','faqs','products','orders','order_items','order_events','usage_reservations','usage_ledger','memberships'] loop
    execute format('create policy tenant_read on public.%I for select to authenticated using ((select app.is_member(workspace_id)))', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
  -- Admin-only reads.
  foreach t in array array['audit_events','ai_calls','invoices'] loop
    execute format('create policy admin_read on public.%I for select to authenticated using ((select app.is_member(workspace_id, ''admin'')))', t);
    execute format('grant select on public.%I to authenticated', t);
  end loop;
end $$;
create policy tenant_read on public.workspaces for select to authenticated using ((select app.is_member(id)));
grant select on public.workspaces to authenticated;
create policy admin_read on public.invitations for select to authenticated using ((select app.is_member(workspace_id, 'admin')));
grant select (id, workspace_id, email, role, invited_by, expires_at, accepted_at, revoked_at, created_at) on public.invitations to authenticated;
create policy own_read on public.profiles for select to authenticated using (user_id = (select auth.uid()));
grant select on public.profiles to authenticated;
create policy public_read on public.plans for select to anon, authenticated using (true);
grant select on public.plans to anon, authenticated;
create policy public_read on public.platform_settings for select to anon, authenticated using (is_public);
grant select on public.platform_settings to anon, authenticated;
-- No policy or grant at all for: connection_credentials, oauth_states, telegram_*, webhook_receipts,
-- job_outbox, rate_limits, trial_claims, deletion_requests.

create function app.handle_new_user() returns trigger language plpgsql security definer set search_path = '' as $$
begin insert into public.profiles(user_id) values (new.id) on conflict do nothing; return new; end $$;
revoke all on function app.handle_new_user() from public;
create trigger tob_new_user after insert on auth.users for each row execute function app.handle_new_user();

-- Realtime carries only identifiers; clients refetch through the authenticated API.
create function app.notify_change() returns trigger language plpgsql security definer set search_path = '' as $$
declare r jsonb := to_jsonb(coalesce(new, old));
begin
  if to_regprocedure('realtime.send(jsonb,text,text,boolean)') is not null then
    begin
      execute 'select realtime.send($1,$2,$3,true)' using
        jsonb_build_object('table', tg_table_name, 'conversation_id', coalesce(r->>'conversation_id', case when tg_table_name='conversations' then r->>'id' end)),
        'changed', 'ws:' || (r->>'workspace_id');
    exception when others then raise warning 'realtime notify failed: %', sqlstate;
    end;
  end if;
  return null;
end $$;
revoke all on function app.notify_change() from public;
do $$ declare t text; begin
  foreach t in array array['messages','conversations','ai_suggestions','conversation_notes','orders','channel_connections'] loop
    execute format('create trigger tob_notify after insert or update on public.%I for each row execute function app.notify_change()', t);
  end loop;
  if to_regclass('realtime.messages') is not null then
    execute $p$create policy tob_ws_topic on realtime.messages for select to authenticated using (
      realtime.messages.extension = 'broadcast' and (select realtime.topic()) ~ '^ws:[0-9a-f-]{36}$'
      and (select app.is_member(substr((select realtime.topic()), 4)::uuid)))$p$;
  end if;
end $$;

-- Claims the next runnable job, preserving order inside each ordering_key.
create function app.claim_job(lease interval) returns setof public.job_outbox language sql volatile set search_path = '' as $$
  update public.job_outbox j set status = 'running', attempts = j.attempts + 1, locked_until = now() + lease
  where j.seq = (
    select c.seq from public.job_outbox c
    where ((c.status = 'pending' and c.run_after <= now()) or (c.status = 'running' and c.locked_until < now()))
      and not exists (select 1 from public.job_outbox p where p.ordering_key = c.ordering_key and p.seq < c.seq and p.status in ('pending','running'))
    order by c.seq limit 1 for update skip locked)
  returning j.*
$$;
revoke all on function app.claim_job(interval) from public;
