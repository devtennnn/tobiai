-- TOB AI core schema. All timestamps are timestamptz (UTC).
-- Access model: browser roles may only SELECT their own tenant's rows through RLS.
-- Every write goes through the API, which verifies identity and membership first.
create schema if not exists app;
revoke all on schema app from public;
grant usage on schema app to authenticated;

create type public.member_role as enum ('owner','admin','staff');
create type public.channel_provider as enum ('messenger','telegram');
create type public.message_status as enum ('received','queued','sending','accepted','failed','unknown','cancelled');
create type public.order_status as enum ('requested','confirmed','completed','cancelled');

create table public.platform_settings (
  key text primary key, value jsonb not null, is_public boolean not null default false,
  updated_at timestamptz not null default now(), updated_by uuid
);

create table public.plans (
  code text primary key, name text not null, price_usd_cents integer not null check (price_usd_cents >= 0),
  ai_replies integer not null check (ai_replies >= 0), channel_rule text not null check (channel_rule in ('one_total','per_provider')),
  channels_per_provider integer not null check (channels_per_provider > 0), seats integer not null check (seats > 0),
  playground_per_day integer not null default 50, drafts_per_day integer not null default 500,
  sort integer not null default 0, is_public boolean not null default true
);
insert into public.plans (code,name,price_usd_cents,ai_replies,channel_rule,channels_per_provider,seats,playground_per_day,drafts_per_day,sort,is_public) values
  ('trial','Trial',0,100,'one_total',1,1,20,100,0,false),
  ('receptionist','AI Receptionist',1500,1500,'one_total',1,1,50,500,1,true),
  ('sales_agent','AI Sales Agent',2900,5000,'per_provider',1,3,100,1500,2,true),
  ('sales_team','AI Sales Team',5900,12000,'per_provider',3,10,200,4000,3,true);

create table public.profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null default '' check (length(display_name) <= 120),
  locale text not null default 'km' check (locale in ('km','en')), created_at timestamptz not null default now()
);

create table public.workspaces (
  id uuid primary key default gen_random_uuid(), name text not null check (length(name) between 1 and 120),
  business_type text not null default 'other', timezone text not null default 'Asia/Phnom_Penh',
  phone text, address text, email text, locale text not null default 'km' check (locale in ('km','en')),
  is_demo boolean not null default false, onboarding jsonb not null default '{"step":1}',
  daily_ai_spend_limit_micros bigint not null default 1000000 check (daily_ai_spend_limit_micros >= 0),
  retention_days integer not null default 365 check (retention_days between 30 and 1825),
  deletion_requested_at timestamptz, created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);

create table public.memberships (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.member_role not null, created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index memberships_user on public.memberships(user_id);
create unique index memberships_one_owner on public.memberships(workspace_id) where role = 'owner';

create table public.invitations (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade,
  email text not null, role public.member_role not null check (role <> 'owner'), token_hash text not null unique,
  invited_by uuid not null, expires_at timestamptz not null, accepted_at timestamptz, revoked_at timestamptz,
  created_at timestamptz not null default now()
);
create index invitations_ws on public.invitations(workspace_id);

create table public.trial_claims (user_id uuid primary key, workspace_id uuid not null, claimed_at timestamptz not null default now());

create table public.subscriptions (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  plan_code text not null references public.plans(code), status text not null check (status in ('trialing','active','inactive')),
  period_start timestamptz not null default now(), period_end timestamptz not null, updated_at timestamptz not null default now()
);

create table public.channel_connections (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade,
  provider public.channel_provider not null,
  app_id text not null, -- Meta app id or Telegram bot id: part of the routing key
  external_id text not null, -- Page id or business_connection_id
  external_owner_id text, display_name text not null default '',
  status text not null default 'active' check (status in ('active','disabled','revoked','error','disconnected')),
  automation_enabled boolean not null default false, is_enabled boolean not null default true,
  rights jsonb not null default '{}', chat_scope jsonb not null default '{}',
  token_expires_at timestamptz, last_inbound_at timestamptz, last_sync_at timestamptz, last_error text,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (workspace_id, id)
);
-- One live claim per external account across ALL tenants.
create unique index channel_connections_claim on public.channel_connections(provider, app_id, external_id) where status <> 'disconnected';
create index channel_connections_ws on public.channel_connections(workspace_id);

create table public.connection_credentials (
  connection_id uuid primary key references public.channel_connections(id) on delete cascade,
  ciphertext text not null, iv text not null, key_version integer not null, updated_at timestamptz not null default now()
);

create table public.oauth_states (
  state_hash text primary key, workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null, browser_hash text not null, expires_at timestamptz not null, used_at timestamptz,
  pages_ciphertext text, pages_iv text, pages_key_version integer, created_at timestamptz not null default now()
);
create index oauth_states_ws on public.oauth_states(workspace_id);

create table public.telegram_link_challenges (
  token_hash text primary key, workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null, bot_id text not null, telegram_user_id text, private_chat_id text, telegram_name text, code_hash text,
  attempts integer not null default 0, expires_at timestamptz not null, used_at timestamptz, created_at timestamptz not null default now()
);
create index telegram_link_challenges_ws on public.telegram_link_challenges(workspace_id);
create table public.telegram_links (
  bot_id text not null, telegram_user_id text not null,
  workspace_id uuid not null references public.workspaces(id) on delete cascade, user_id uuid not null,
  private_chat_id text not null, verified_at timestamptz not null default now(), primary key (bot_id, telegram_user_id)
);
create index telegram_links_ws on public.telegram_links(workspace_id);
-- Business connections seen before (or without) a verified link; never tenant readable.
create table public.telegram_pending_connections (
  bot_id text not null, business_connection_id text not null, telegram_user_id text not null, payload jsonb not null,
  updated_at timestamptz not null default now(), primary key (bot_id, business_connection_id)
);

create table public.contacts (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null default '' check (length(name) <= 200), phone text, email text, preferences text, tags text[] not null default '{}',
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique (workspace_id, id)
);
create index contacts_page on public.contacts(workspace_id, created_at desc, id);
create table public.contact_identities (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null, contact_id uuid not null, connection_id uuid not null,
  provider public.channel_provider not null, external_user_id text not null, display_name text, username text,
  created_at timestamptz not null default now(), unique (connection_id, external_user_id),
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete cascade,
  foreign key (workspace_id, connection_id) references public.channel_connections(workspace_id, id) on delete cascade
);
create index contact_identities_contact on public.contact_identities(workspace_id, contact_id);

create table public.conversations (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null, connection_id uuid not null, contact_id uuid not null,
  provider public.channel_provider not null, external_chat_id text not null,
  handler text not null default 'ai' check (handler in ('ai','human')), revision integer not null default 1,
  assigned_to uuid references auth.users(id) on delete set null, status text not null default 'open' check (status in ('open','closed')),
  needs_staff boolean not null default false, staff_reason text, unread_count integer not null default 0,
  last_message_at timestamptz not null default now(), last_message_preview text not null default '', last_inbound_at timestamptz,
  ai_summary text, ai_summary_at timestamptz, pending_request jsonb, is_test boolean not null default false,
  created_at timestamptz not null default now(), unique (workspace_id, id), unique (connection_id, external_chat_id),
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete cascade,
  foreign key (workspace_id, connection_id) references public.channel_connections(workspace_id, id) on delete cascade
);
create index conversations_page on public.conversations(workspace_id, last_message_at desc, id desc);
create index conversations_contact on public.conversations(workspace_id, contact_id);
create index conversations_assigned on public.conversations(assigned_to) where assigned_to is not null;

create table public.messages (
  id uuid primary key default gen_random_uuid(), seq bigint generated always as identity,
  workspace_id uuid not null, conversation_id uuid not null,
  direction text not null check (direction in ('in','out')),
  sender text not null check (sender in ('customer','staff','ai','external_staff','system')), sent_by uuid,
  body text not null default '' check (length(body) <= 8000), attachments jsonb not null default '[]',
  status public.message_status not null, error_code text, provider_message_id text, client_key text,
  ai_revision integer, is_handoff boolean not null default false, provider_ts timestamptz, dispatched_at timestamptz, accepted_at timestamptz, delivered_at timestamptz, read_at timestamptz,
  edited_at timestamptz, deleted_at timestamptz, is_test boolean not null default false,
  created_at timestamptz not null default now(), unique (workspace_id, id),
  foreign key (workspace_id, conversation_id) references public.conversations(workspace_id, id) on delete cascade
);
create unique index messages_provider on public.messages(conversation_id, provider_message_id) where provider_message_id is not null;
create unique index messages_client_key on public.messages(conversation_id, client_key) where client_key is not null;
create index messages_page on public.messages(conversation_id, created_at desc, seq desc);
create index messages_stats on public.messages(workspace_id, created_at);

create table public.ai_suggestions (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null, conversation_id uuid not null,
  body text not null, facts jsonb not null default '[]', next_pending jsonb, reason text, revision integer not null,
  status text not null default 'ready' check (status in ('ready','used','dismissed','stale')), created_at timestamptz not null default now(),
  foreign key (workspace_id, conversation_id) references public.conversations(workspace_id, id) on delete cascade
);
create index ai_suggestions_conv on public.ai_suggestions(workspace_id, conversation_id, created_at desc);

create table public.conversation_notes (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null, conversation_id uuid not null,
  author_id uuid not null, body text not null check (length(body) between 1 and 4000), created_at timestamptz not null default now(),
  foreign key (workspace_id, conversation_id) references public.conversations(workspace_id, id) on delete cascade
);
create index conversation_notes_conv on public.conversation_notes(workspace_id, conversation_id, created_at);

create table public.agent_settings (
  workspace_id uuid primary key references public.workspaces(id) on delete cascade,
  agent_name text not null default 'TOB' check (length(agent_name) between 1 and 60),
  language text not null default 'auto' check (language in ('auto','km','en')),
  tone text not null default 'friendly' check (tone in ('friendly','formal','concise')),
  customer_term text not null default 'បង', self_term text not null default 'អូន',
  mode text not null default 'copilot' check (mode in ('manual','copilot','auto')),
  reply_length text not null default 'short' check (reply_length in ('short','medium')),
  hours jsonb not null default '{"always":true}', fallback text not null default 'អូនសុំផ្ទៀងផ្ទាត់ជាមួយបុគ្គលិកសិន រួចនឹងឆ្លើយបងវិញណា៎។' check (length(fallback) between 1 and 500),
  business_facts jsonb not null default '[]', updated_at timestamptz not null default now()
);

create table public.faqs (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade,
  question text not null check (length(question) between 1 and 500), answer text not null check (length(answer) between 1 and 2000),
  keywords text[] not null default '{}', approved boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now()
);
create index faqs_ws on public.faqs(workspace_id, created_at);

create table public.products (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null check (kind in ('product','room')), name text not null check (length(name) between 1 and 200), description text not null default '' check (length(description) <= 2000),
  aliases text[] not null default '{}', price_minor bigint not null check (price_minor >= 0), currency text not null check (currency in ('USD','KHR')),
  valid_from date, valid_to date, capacity integer check (capacity > 0), stock integer check (stock >= 0),
  photo_key text, active boolean not null default true, created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (workspace_id, id), check (valid_to is null or valid_from is null or valid_to >= valid_from)
);

create table public.orders (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade,
  number bigint generated always as identity, contact_id uuid, conversation_id uuid,
  kind text not null check (kind in ('order','booking')), status public.order_status not null default 'requested',
  check_in date, check_out date, party_size integer check (party_size between 1 and 500),
  contact_name text, contact_phone text, preferences text check (length(preferences) <= 2000),
  total_minor bigint not null default 0 check (total_minor >= 0), currency text not null check (currency in ('USD','KHR')),
  payment_status text not null default 'unverified' check (payment_status in ('unverified','review','verified')),
  source text not null check (source in ('ai','staff')), dedupe_key text, availability_checked_by uuid,
  confirmed_by uuid, confirmed_at timestamptz, is_test boolean not null default false,
  created_at timestamptz not null default now(), updated_at timestamptz not null default now(),
  unique (workspace_id, id), check (kind <> 'booking' or (check_in is not null and check_out > check_in)),
  foreign key (workspace_id, contact_id) references public.contacts(workspace_id, id) on delete set null (contact_id),
  foreign key (workspace_id, conversation_id) references public.conversations(workspace_id, id) on delete set null (conversation_id)
);
create unique index orders_dedupe on public.orders(workspace_id, dedupe_key) where dedupe_key is not null;
create index orders_page on public.orders(workspace_id, created_at desc, id);
create index orders_contact on public.orders(workspace_id, contact_id);
create index orders_conv on public.orders(workspace_id, conversation_id);
create table public.order_items (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null, order_id uuid not null, product_id uuid,
  name text not null, quantity integer not null check (quantity > 0), unit_price_minor bigint not null check (unit_price_minor >= 0),
  foreign key (workspace_id, order_id) references public.orders(workspace_id, id) on delete cascade,
  foreign key (workspace_id, product_id) references public.products(workspace_id, id) on delete set null (product_id)
);
create index order_items_order on public.order_items(workspace_id, order_id);
create index order_items_product on public.order_items(workspace_id, product_id);
create table public.order_events (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null, order_id uuid not null,
  actor_id uuid, action text not null, detail jsonb not null default '{}', created_at timestamptz not null default now(),
  foreign key (workspace_id, order_id) references public.orders(workspace_id, id) on delete cascade
);
create index order_events_order on public.order_events(workspace_id, order_id, created_at);

create table public.usage_reservations (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null check (kind in ('live','draft','playground')), message_id uuid unique,
  state text not null default 'reserved' check (state in ('reserved','settled','released')),
  created_at timestamptz not null default now(), resolved_at timestamptz
);
create index usage_reservations_count on public.usage_reservations(workspace_id, kind, created_at) where state <> 'released';
create table public.usage_ledger (
  id bigint generated always as identity primary key, workspace_id uuid not null references public.workspaces(id) on delete cascade,
  reservation_id uuid unique references public.usage_reservations(id), kind text not null, units integer not null, created_at timestamptz not null default now()
);
create index usage_ledger_ws on public.usage_ledger(workspace_id, created_at);
create table public.ai_calls (
  id bigint generated always as identity primary key, workspace_id uuid not null references public.workspaces(id) on delete cascade,
  purpose text not null, model text not null, input_tokens integer not null default 0, output_tokens integer not null default 0,
  cost_micros bigint not null default 0, latency_ms integer not null default 0, outcome text not null, created_at timestamptz not null default now()
);
create index ai_calls_ws on public.ai_calls(workspace_id, created_at);

create table public.invoices (
  id uuid primary key default gen_random_uuid(), workspace_id uuid not null references public.workspaces(id) on delete cascade,
  reference text not null unique, plan_code text not null references public.plans(code), amount_usd_cents integer not null check (amount_usd_cents > 0),
  status text not null default 'awaiting_payment' check (status in ('awaiting_payment','submitted','approved','rejected','cancelled')),
  bank_reference text unique, reviewed_by uuid, reviewed_at timestamptz, review_note text, created_by uuid not null, created_at timestamptz not null default now()
);
create index invoices_ws on public.invoices(workspace_id, created_at desc);
create unique index invoices_one_open on public.invoices(workspace_id) where status in ('awaiting_payment','submitted');

create table public.webhook_receipts (
  id uuid primary key default gen_random_uuid(), provider text not null, scope_id text not null, dedupe_key text not null,
  workspace_id uuid references public.workspaces(id) on delete cascade, payload jsonb, received_at timestamptz not null default now(),
  unique (provider, scope_id, dedupe_key)
);
create index webhook_receipts_ws on public.webhook_receipts(workspace_id);
create index webhook_receipts_age on public.webhook_receipts(received_at);

create table public.job_outbox (
  seq bigint generated always as identity primary key, kind text not null, workspace_id uuid references public.workspaces(id) on delete cascade,
  conversation_id uuid references public.conversations(id) on delete cascade, ordering_key text not null, payload jsonb not null default '{}',
  status text not null default 'pending' check (status in ('pending','running','done','dead','cancelled')),
  attempts integer not null default 0, run_after timestamptz not null default now(), locked_until timestamptz, last_error text,
  created_at timestamptz not null default now(), finished_at timestamptz
);
create index job_outbox_ready on public.job_outbox(run_after, seq) where status in ('pending','running');
create index job_outbox_order on public.job_outbox(ordering_key, seq) where status in ('pending','running');
create index job_outbox_conv on public.job_outbox(conversation_id);
create index job_outbox_ws on public.job_outbox(workspace_id);

create table public.audit_events (
  id bigint generated always as identity primary key, workspace_id uuid references public.workspaces(id) on delete cascade,
  actor_id uuid, action text not null, target text, detail jsonb not null default '{}', created_at timestamptz not null default now()
);
create index audit_events_ws on public.audit_events(workspace_id, created_at desc);

create table public.rate_limits (key text primary key, window_start timestamptz not null, count integer not null);
create table public.deletion_requests (
  code text primary key, provider text not null, external_user_hash text not null, status text not null default 'pending', created_at timestamptz not null default now(), completed_at timestamptz
);
