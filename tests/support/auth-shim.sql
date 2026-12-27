-- LOCAL/TEST ONLY. Minimal stand-in for the parts of Supabase that migrations depend on.
-- Roles are shared by the whole server, so parallel test databases may race to create them.
do $$ declare r text; begin
  foreach r in array array['anon','authenticated'] loop
    begin execute format('create role %I nologin', r); exception when duplicate_object or unique_violation then null; end;
  end loop;
end $$;
create schema auth; grant usage on schema auth to anon, authenticated;
create table auth.users (id uuid primary key default gen_random_uuid(), email text unique not null, encrypted_password text, email_confirmed_at timestamptz, created_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claims', true)::jsonb->>'sub','')::uuid $$;
grant execute on function auth.uid() to anon, authenticated;
create schema realtime; grant usage on schema realtime to authenticated;
create table realtime.messages (id bigint generated always as identity, topic text, extension text, event text, payload jsonb, private boolean);
alter table realtime.messages enable row level security; grant select on realtime.messages to authenticated;
create function realtime.topic() returns text language sql stable as $$ select nullif(current_setting('realtime.topic', true),'') $$;
create function realtime.send(payload jsonb, event text, topic text, private boolean) returns void language sql as $$
  insert into realtime.messages(topic,extension,event,payload,private) values (topic,'broadcast',event,payload,private) $$;
