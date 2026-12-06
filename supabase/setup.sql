-- ════════════════════════════════════════════════════════════════════════
-- Life OS — complete database setup for a NEW Supabase project
--
-- How to use: Supabase dashboard → SQL Editor → New query → paste this whole
-- file → Run. Run it once, on an empty project.
--
-- Creates: all tables, row-level security, triggers (a new user gets a
-- Personal workspace with default categories), the private "documents"
-- storage bucket with its policies, search, grants and realtime.
-- (Same content as supabase/migrations/*, combined in order.)
-- ════════════════════════════════════════════════════════════════════════


-- ─── 20261202000001_core.sql ───

-- Life OS — core schema
-- Every business record belongs to exactly one workspace. Access is decided by
-- workspace membership (owner today, shared workspaces in Phase 2), enforced by RLS.
-- Calendar entries for tasks, payments and contract deadlines are NOT stored twice:
-- the calendar reads them from their own tables (single source of truth).

create extension if not exists pgcrypto;

-- ───────────────────────── helpers ─────────────────────────
create or replace function public.tags_text(t text[]) returns text
language sql immutable parallel safe as $$ select coalesce(array_to_string(t, ' '), '') $$;

create or replace function public.touch_updated_at() returns trigger
language plpgsql as $$ begin new.updated_at = now(); return new; end $$;

-- ───────────────────────── profiles ─────────────────────────
create table public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text,
  locale text not null default 'en',
  currency text not null default 'EUR' check (char_length(currency) = 3),
  timezone text not null default 'Europe/Berlin',
  ai_consent boolean not null default false,          -- consent to send content to external AI
  ai_consent_at timestamptz,
  notification_prefs jsonb not null default jsonb_build_object(
    'in_app', true, 'browser', false, 'email', false,
    'daily_agenda', true, 'weekly_review', true,
    'task_days_before', 1, 'payment_days_before', 3, 'appointment_minutes_before', 60,
    'contract_days_before', 30
  ),
  dashboard_widgets jsonb not null default '["agenda","overdue","tasks","money","cashflow","budgets","contracts","upcoming"]',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger profiles_touch before update on public.profiles for each row execute function touch_updated_at();

-- ───────────────────────── workspaces ─────────────────────────
create type public.workspace_kind as enum ('personal', 'business', 'custom');
create type public.member_role as enum ('owner', 'editor', 'viewer');

create table public.workspaces (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 80),
  kind public.workspace_kind not null default 'custom',
  color text not null default 'sage',
  icon text not null default 'folder',
  currency text not null default 'EUR',
  vat_id text,
  archived boolean not null default false,
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger workspaces_touch before update on public.workspaces for each row execute function touch_updated_at();

create table public.workspace_members (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role public.member_role not null default 'owner',
  created_at timestamptz not null default now(),
  primary key (workspace_id, user_id)
);
create index on public.workspace_members (user_id);

-- security definer so policies on workspace_members itself don't recurse
create or replace function public.is_member(ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from workspace_members where workspace_id = ws and user_id = auth.uid());
$$;
create or replace function public.can_write(ws uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from workspace_members where workspace_id = ws and user_id = auth.uid() and role in ('owner','editor'));
$$;

create or replace function public.add_owner_membership() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into workspace_members (workspace_id, user_id, role) values (new.id, new.owner_id, 'owner')
  on conflict do nothing;
  return new;
end $$;
create trigger workspaces_owner after insert on public.workspaces for each row execute function add_owner_membership();

-- new sign-up → profile + Personal workspace
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles (id, display_name) values (new.id, coalesce(new.raw_user_meta_data->>'display_name', split_part(new.email, '@', 1)));
  insert into workspaces (owner_id, name, kind, color, icon, position) values (new.id, 'Personal', 'personal', 'sage', 'home', 0);
  return new;
end $$;
create trigger on_auth_user_created after insert on auth.users for each row execute function handle_new_user();

-- ───────────────────────── shared reference data ─────────────────────────
create type public.category_scope as enum ('task', 'finance', 'event', 'contract', 'document');

create table public.categories (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  scope public.category_scope not null,
  name text not null check (char_length(name) between 1 and 60),
  color text not null default 'sage',
  parent_id uuid references public.categories(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (workspace_id, scope, name)
);

create type public.account_type as enum ('bank', 'cash', 'card', 'paypal', 'other');
create table public.accounts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  type public.account_type not null default 'bank',
  iban_last4 text check (iban_last4 is null or iban_last4 ~ '^[0-9A-Za-z]{2,4}$'),
  opening_balance numeric(14,2) not null default 0,
  currency text not null default 'EUR',
  archived boolean not null default false,
  created_at timestamptz not null default now()
);

create table public.projects (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  color text not null default 'lavender',
  status text not null default 'active' check (status in ('active','on_hold','done','archived')),
  due_date date,
  created_at timestamptz not null default now()
);

-- ───────────────────────── documents ─────────────────────────
create table public.document_folders (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null,
  parent_id uuid references public.document_folders(id) on delete cascade,
  created_at timestamptz not null default now()
);

create type public.document_type as enum ('invoice','receipt','contract','letter','insurance','tax','id','medical','personal','other');

create table public.documents (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  folder_id uuid references public.document_folders(id) on delete set null,
  uploaded_by uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null,
  doc_type public.document_type not null default 'other',
  storage_path text not null unique,          -- private bucket "documents"; original is never modified
  file_name text not null,
  mime_type text not null,
  size_bytes bigint not null check (size_bytes >= 0),
  sha256 text not null,                        -- duplicate-upload guard
  tags text[] not null default '{}',
  document_date date,
  ocr_text text,
  ocr_engine text,                             -- 'tesseract' | 'pdf-text' | null
  language text,
  summary text,
  translation text,
  extracted jsonb,                             -- validated AI / rule-based extraction
  ai_confidence numeric(3,2) check (ai_confidence is null or ai_confidence between 0 and 1),
  ai_provider text,                            -- 'gemini' | 'rules'
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  search tsvector generated always as (
    setweight(to_tsvector('simple', coalesce(title,'')), 'A') ||
    setweight(to_tsvector('simple', public.tags_text(tags)), 'A') ||
    setweight(to_tsvector('simple', coalesce(summary,'')), 'B') ||
    setweight(to_tsvector('simple', coalesce(ocr_text,'')), 'C')
  ) stored,
  unique (workspace_id, sha256)
);
create index on public.documents using gin (search);
create index on public.documents (workspace_id, created_at desc);
create trigger documents_touch before update on public.documents for each row execute function touch_updated_at();

-- ───────────────────────── tasks ─────────────────────────
create type public.task_status as enum ('todo', 'in_progress', 'waiting', 'done');
create type public.priority as enum ('low', 'medium', 'high', 'urgent');

create table public.tasks (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  project_id uuid references public.projects(id) on delete set null,
  parent_id uuid references public.tasks(id) on delete cascade,     -- subtasks
  category_id uuid references public.categories(id) on delete set null,
  title text not null check (char_length(title) between 1 and 300),
  notes text,
  status public.task_status not null default 'todo',
  priority public.priority not null default 'medium',
  due_at timestamptz,
  due_all_day boolean not null default true,
  checklist jsonb not null default '[]',      -- [{id, text, done}]
  recurrence text,                             -- RFC 5545 RRULE, e.g. FREQ=WEEKLY;BYDAY=MO
  recurrence_source uuid references public.tasks(id) on delete set null,
  position double precision not null default 0,
  completed_at timestamptz,
  created_by uuid default auth.uid(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  search tsvector generated always as (to_tsvector('simple', coalesce(title,'') || ' ' || coalesce(notes,''))) stored
);
create index on public.tasks (workspace_id, status, position);
create index on public.tasks (workspace_id, due_at);
create index on public.tasks using gin (search);
-- a recurring task spawns exactly one successor per due date
create unique index tasks_recurrence_once on public.tasks (recurrence_source, due_at) where recurrence_source is not null;
create trigger tasks_touch before update on public.tasks for each row execute function touch_updated_at();

create or replace function public.task_completed_at() returns trigger language plpgsql as $$
begin
  if new.status = 'done' and (old is null or old.status <> 'done') then new.completed_at = now();
  elsif new.status <> 'done' then new.completed_at = null; end if;
  return new;
end $$;
create trigger tasks_completed before insert or update of status on public.tasks for each row execute function task_completed_at();

-- ───────────────────────── appointments / events ─────────────────────────
create type public.event_kind as enum ('appointment', 'personal', 'birthday', 'anniversary', 'reminder', 'meeting');

create table public.events (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  category_id uuid references public.categories(id) on delete set null,
  kind public.event_kind not null default 'appointment',
  title text not null check (char_length(title) between 1 and 300),
  description text,
  location text,
  start_at timestamptz not null,
  end_at timestamptz,
  all_day boolean not null default false,
  recurrence text,                              -- RRULE; birthdays default to FREQ=YEARLY
  remind_minutes_before int check (remind_minutes_before is null or remind_minutes_before >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  search tsvector generated always as (to_tsvector('simple', coalesce(title,'') || ' ' || coalesce(description,'') || ' ' || coalesce(location,''))) stored,
  check (end_at is null or end_at >= start_at)
);
create index on public.events (workspace_id, start_at);
create index on public.events using gin (search);
create trigger events_touch before update on public.events for each row execute function touch_updated_at();

-- ───────────────────────── contracts & subscriptions ─────────────────────────
create type public.billing_frequency as enum ('one_time', 'weekly', 'monthly', 'quarterly', 'half_yearly', 'yearly');
create type public.contract_status as enum ('active', 'cancellation_planned', 'cancellation_sent', 'cancelled', 'expired');

create table public.contracts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  category_id uuid references public.categories(id) on delete set null,
  account_id uuid references public.accounts(id) on delete set null,
  partner text not null check (char_length(partner) between 1 and 200),
  title text not null check (char_length(title) between 1 and 200),
  contract_number text,
  is_subscription boolean not null default false,
  start_date date not null,
  initial_term_months int check (initial_term_months is null or initial_term_months > 0),
  end_date date,                                -- explicit fixed end, else derived from term
  auto_renew boolean not null default true,
  renewal_term_months int not null default 12 check (renewal_term_months > 0),
  notice_period_value int not null default 0 check (notice_period_value >= 0),
  notice_period_unit text not null default 'months' check (notice_period_unit in ('days','weeks','months')),
  notice_anytime boolean not null default false, -- §309 BGB style: cancellable any time with notice after the initial term
  billing_frequency public.billing_frequency not null default 'monthly',
  amount numeric(12,2) not null default 0 check (amount >= 0),
  currency text not null default 'EUR',
  remind_days_before int not null default 30 check (remind_days_before between 0 and 365),
  status public.contract_status not null default 'active',
  cancellation_sent_at date,
  cancellation_confirmed_at date,
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  search tsvector generated always as (to_tsvector('simple', coalesce(partner,'') || ' ' || coalesce(title,'') || ' ' || coalesce(contract_number,'') || ' ' || coalesce(notes,''))) stored,
  check (end_date is null or end_date >= start_date)
);
create index on public.contracts (workspace_id, status);
create index on public.contracts using gin (search);
create trigger contracts_touch before update on public.contracts for each row execute function touch_updated_at();

-- ───────────────────────── finance ─────────────────────────
create type public.tx_kind as enum ('income', 'expense', 'transfer');
create type public.tx_status as enum ('paid', 'open');   -- open income = receivable, open expense = payable
create type public.payment_method as enum ('bank_transfer', 'direct_debit', 'card', 'cash', 'paypal', 'other');

-- Recurring templates. Instances are materialised into transactions (one per date, enforced by a unique index).
create table public.recurring_transactions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  contract_id uuid references public.contracts(id) on delete set null,
  category_id uuid references public.categories(id) on delete set null,
  account_id uuid references public.accounts(id) on delete set null,
  kind public.tx_kind not null check (kind <> 'transfer'),
  counterparty text not null,
  description text,
  amount numeric(12,2) not null check (amount > 0),
  currency text not null default 'EUR',
  payment_method public.payment_method,
  frequency public.billing_frequency not null check (frequency <> 'one_time'),
  start_date date not null,
  end_date date,
  auto_paid boolean not null default true,      -- direct debits are booked as paid, invoices as open
  active boolean not null default true,
  generated_until date,
  created_at timestamptz not null default now()
);

create table public.transactions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind public.tx_kind not null,
  status public.tx_status not null default 'paid',
  amount numeric(12,2) not null check (amount > 0),     -- gross, always positive; kind gives the sign
  net_amount numeric(12,2),
  vat_amount numeric(12,2),
  vat_rate numeric(5,2),
  currency text not null default 'EUR',
  booking_date date not null default current_date,     -- invoice / transaction date
  due_date date,
  paid_at date,
  counterparty text,
  description text,
  invoice_number text,
  category_id uuid references public.categories(id) on delete set null,
  account_id uuid references public.accounts(id) on delete set null,
  to_account_id uuid references public.accounts(id) on delete set null,   -- transfers
  payment_method public.payment_method,
  recurring_id uuid references public.recurring_transactions(id) on delete set null,
  contract_id uuid references public.contracts(id) on delete set null,
  import_hash text,                                    -- CSV row fingerprint
  source text not null default 'manual' check (source in ('manual','ocr','csv','recurring','inbox')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  search tsvector generated always as (to_tsvector('simple', coalesce(counterparty,'') || ' ' || coalesce(description,'') || ' ' || coalesce(invoice_number,''))) stored,
  check (kind <> 'transfer' or to_account_id is not null),
  check (status = 'paid' or kind <> 'transfer')
);
create index on public.transactions (workspace_id, booking_date desc);
create index on public.transactions (workspace_id, status, due_date);
create index on public.transactions using gin (search);
-- duplicate prevention
create unique index transactions_invoice_once on public.transactions (workspace_id, kind, lower(coalesce(counterparty,'')), lower(invoice_number)) where invoice_number is not null and invoice_number <> '';
create unique index transactions_import_once on public.transactions (workspace_id, import_hash) where import_hash is not null;
create unique index transactions_recurring_once on public.transactions (recurring_id, booking_date) where recurring_id is not null;
create trigger transactions_touch before update on public.transactions for each row execute function touch_updated_at();

create or replace function public.tx_paid_at() returns trigger language plpgsql as $$
begin
  if new.status = 'paid' and new.paid_at is null then new.paid_at = coalesce(new.booking_date, current_date); end if;
  if new.status = 'open' then new.paid_at = null; end if;
  return new;
end $$;
create trigger transactions_paid before insert or update of status on public.transactions for each row execute function tx_paid_at();

create table public.budgets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  category_id uuid references public.categories(id) on delete cascade,   -- null = whole workspace
  amount numeric(12,2) not null check (amount > 0),
  period text not null default 'monthly' check (period in ('monthly','yearly')),
  created_at timestamptz not null default now(),
  unique nulls not distinct (workspace_id, category_id, period)
);

-- ───────────────────────── cross-module links ─────────────────────────
-- a document can be attached to any number of records; each row links to exactly one record
create table public.document_links (
  id uuid primary key default gen_random_uuid(),
  document_id uuid not null references public.documents(id) on delete cascade,
  task_id uuid references public.tasks(id) on delete cascade,
  transaction_id uuid references public.transactions(id) on delete cascade,
  contract_id uuid references public.contracts(id) on delete cascade,
  event_id uuid references public.events(id) on delete cascade,
  created_at timestamptz not null default now(),
  check (num_nonnulls(task_id, transaction_id, contract_id, event_id) = 1)
);
create unique index document_links_once on public.document_links (document_id, coalesce(task_id, transaction_id, contract_id, event_id));
create index on public.document_links (task_id) where task_id is not null;
create index on public.document_links (transaction_id) where transaction_id is not null;
create index on public.document_links (contract_id) where contract_id is not null;
create index on public.document_links (event_id) where event_id is not null;

-- ───────────────────────── smart inbox ─────────────────────────
create table public.inbox_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  workspace_id uuid references public.workspaces(id) on delete set null,
  raw_text text,
  document_id uuid references public.documents(id) on delete set null,
  status text not null default 'new' check (status in ('new','processed','dismissed')),
  suggestion jsonb,                 -- {record_type, workspace_id, category, title, amount, date, due_date, ...}
  confidence numeric(3,2),
  provider text,                    -- 'gemini' | 'rules'
  created_record_type text,
  created_record_id uuid,
  created_at timestamptz not null default now(),
  check (raw_text is not null or document_id is not null)
);
create index on public.inbox_items (user_id, status, created_at desc);

-- ───────────────────────── notifications ─────────────────────────
create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  workspace_id uuid references public.workspaces(id) on delete cascade,
  kind text not null,               -- task_due, task_overdue, payment_due, payment_overdue, receivable_overdue, appointment, contract_deadline, digest
  title text not null,
  body text,
  link text,
  due_at timestamptz,
  dedupe_key text not null,         -- one notification per (record, reason, date)
  read_at timestamptz,
  emailed_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, dedupe_key)
);
create index on public.notifications (user_id, read_at, created_at desc);

-- ───────────────────────── RLS ─────────────────────────
alter table public.profiles enable row level security;
alter table public.workspaces enable row level security;
alter table public.workspace_members enable row level security;
alter table public.inbox_items enable row level security;
alter table public.notifications enable row level security;

create policy "own profile" on public.profiles for all using (id = auth.uid()) with check (id = auth.uid());

create policy "members read workspace" on public.workspaces for select using (public.is_member(id));
create policy "owner creates workspace" on public.workspaces for insert with check (owner_id = auth.uid());
create policy "owner updates workspace" on public.workspaces for update using (owner_id = auth.uid()) with check (owner_id = auth.uid());
create policy "owner deletes workspace" on public.workspaces for delete using (owner_id = auth.uid() and kind <> 'personal');

create policy "members read membership" on public.workspace_members for select using (public.is_member(workspace_id));
create policy "owner manages membership" on public.workspace_members for all
  using (exists (select 1 from public.workspaces w where w.id = workspace_id and w.owner_id = auth.uid()))
  with check (exists (select 1 from public.workspaces w where w.id = workspace_id and w.owner_id = auth.uid()));

create policy "own inbox" on public.inbox_items for all using (user_id = auth.uid())
  with check (user_id = auth.uid() and (workspace_id is null or public.can_write(workspace_id)));
create policy "own notifications" on public.notifications for all using (user_id = auth.uid()) with check (user_id = auth.uid());

-- every workspace-scoped table: members read, owners/editors write
do $$
declare t text;
begin
  foreach t in array array['categories','accounts','projects','document_folders','documents','tasks','events','contracts','recurring_transactions','transactions','budgets']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "members read" on public.%I for select using (public.is_member(workspace_id))', t);
    execute format('create policy "writers insert" on public.%I for insert with check (public.can_write(workspace_id))', t);
    execute format('create policy "writers update" on public.%I for update using (public.can_write(workspace_id)) with check (public.can_write(workspace_id))', t);
    execute format('create policy "writers delete" on public.%I for delete using (public.can_write(workspace_id))', t);
  end loop;
end $$;

alter table public.document_links enable row level security;
create policy "members read links" on public.document_links for select
  using (exists (select 1 from public.documents d where d.id = document_id and public.is_member(d.workspace_id)));
create policy "writers manage links" on public.document_links for all
  using (exists (select 1 from public.documents d where d.id = document_id and public.can_write(d.workspace_id)))
  with check (exists (select 1 from public.documents d where d.id = document_id and public.can_write(d.workspace_id)));

-- cross-workspace guard: a record may only reference rows of its own workspace
create or replace function public.same_workspace_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare ref record;
begin
  for ref in select * from jsonb_each_text(to_jsonb(new)) loop
    if ref.value is null then continue; end if;
    if ref.key = 'category_id' and not exists (select 1 from categories where id = ref.value::uuid and workspace_id = new.workspace_id) then raise exception 'category belongs to another workspace'; end if;
    if ref.key in ('account_id','to_account_id') and not exists (select 1 from accounts where id = ref.value::uuid and workspace_id = new.workspace_id) then raise exception 'account belongs to another workspace'; end if;
    if ref.key = 'project_id' and not exists (select 1 from projects where id = ref.value::uuid and workspace_id = new.workspace_id) then raise exception 'project belongs to another workspace'; end if;
    if ref.key = 'contract_id' and not exists (select 1 from contracts where id = ref.value::uuid and workspace_id = new.workspace_id) then raise exception 'contract belongs to another workspace'; end if;
    if ref.key = 'folder_id' and not exists (select 1 from document_folders where id = ref.value::uuid and workspace_id = new.workspace_id) then raise exception 'folder belongs to another workspace'; end if;
  end loop;
  return new;
end $$;
do $$
declare t text;
begin
  foreach t in array array['tasks','events','contracts','recurring_transactions','transactions','budgets','documents']
  loop
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.same_workspace_guard()', t || '_ws_guard', t);
  end loop;
end $$;

-- ───────────────────────── storage ─────────────────────────
-- Private bucket. Object path: <workspace_id>/<uuid>/<file name>. Files are served only through signed URLs.
insert into storage.buckets (id, name, public, file_size_limit)
values ('documents', 'documents', false, 26214400)
on conflict (id) do nothing;

create policy "members read files" on storage.objects for select
  using (bucket_id = 'documents' and public.is_member(((storage.foldername(name))[1])::uuid));
create policy "writers upload files" on storage.objects for insert
  with check (bucket_id = 'documents' and public.can_write(((storage.foldername(name))[1])::uuid));
create policy "writers delete files" on storage.objects for delete
  using (bucket_id = 'documents' and public.can_write(((storage.foldername(name))[1])::uuid));

-- ───────────────────────── global search ─────────────────────────
create or replace function public.search_all(q text, ws uuid[] default null)
returns table (kind text, id uuid, workspace_id uuid, title text, subtitle text, at timestamptz)
language sql stable security invoker set search_path = public as $$
  with query as (select websearch_to_tsquery('simple', q) as tsq, '%' || q || '%' as pat)
  select * from (
    select 'task'::text, t.id, t.workspace_id, t.title, t.status::text, t.due_at from tasks t, query
      where (t.search @@ query.tsq or t.title ilike query.pat) and (ws is null or t.workspace_id = any(ws))
    union all
    select 'event', e.id, e.workspace_id, e.title, coalesce(e.location, e.kind::text), e.start_at from events e, query
      where (e.search @@ query.tsq or e.title ilike query.pat) and (ws is null or e.workspace_id = any(ws))
    union all
    select 'contract', c.id, c.workspace_id, c.partner || ' — ' || c.title, c.status::text, c.start_date::timestamptz from contracts c, query
      where (c.search @@ query.tsq or c.partner ilike query.pat or c.title ilike query.pat) and (ws is null or c.workspace_id = any(ws))
    union all
    select 'transaction', x.id, x.workspace_id, coalesce(x.counterparty, x.description, 'Transaction'), x.kind::text || ' · ' || x.amount::text || ' ' || x.currency, x.booking_date::timestamptz from transactions x, query
      where (x.search @@ query.tsq or x.counterparty ilike query.pat or x.invoice_number ilike query.pat) and (ws is null or x.workspace_id = any(ws))
    union all
    select 'document', d.id, d.workspace_id, d.title, d.doc_type::text, d.created_at from documents d, query
      where (d.search @@ query.tsq or d.title ilike query.pat) and (ws is null or d.workspace_id = any(ws))
  ) r limit 40;
$$;

-- ───────────────────────── realtime ─────────────────────────
alter publication supabase_realtime add table public.tasks, public.notifications, public.inbox_items, public.transactions, public.events;

-- ─── 20261202000002_defaults.sql ───

-- Default categories for every new workspace (users can rename / delete them).
create or replace function public.seed_workspace_defaults() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  fin_expense text[];
  fin_income text[];
begin
  if new.kind = 'business' then
    fin_expense := array['Goods & materials','Rent','Salaries','Software & subscriptions','Marketing','Insurance','Taxes & fees','Utilities','Travel','Bank fees','Other expenses'];
    fin_income := array['Sales','Services','Other income'];
  else
    fin_expense := array['Housing','Groceries','Transport','Insurance','Health','Subscriptions','Leisure','Shopping','Taxes & fees','Other expenses'];
    fin_income := array['Salary','Refunds','Other income'];
  end if;

  insert into categories (workspace_id, scope, name, color)
  select new.id, 'finance', n, 'sage' from unnest(fin_expense || fin_income) n
  on conflict do nothing;

  insert into categories (workspace_id, scope, name, color) values
    (new.id, 'task', 'Admin', 'sky'), (new.id, 'task', 'Errands', 'sage'), (new.id, 'task', 'Follow-up', 'lavender'),
    (new.id, 'contract', 'Insurance', 'sky'), (new.id, 'contract', 'Telecom & internet', 'lavender'),
    (new.id, 'contract', 'Utilities', 'sage'), (new.id, 'contract', 'Software', 'sky'), (new.id, 'contract', 'Lease', 'sand'),
    (new.id, 'event', 'Health', 'rose'), (new.id, 'event', 'Family', 'lavender'), (new.id, 'event', 'Work', 'sky')
  on conflict do nothing;

  insert into accounts (workspace_id, name, type) values (new.id, case when new.kind = 'business' then 'Business account' else 'Main account' end, 'bank');
  return new;
end $$;

create trigger workspaces_defaults after insert on public.workspaces for each row execute function seed_workspace_defaults();

-- store "kind" of finance category so expense/income pickers can be split
alter table public.categories add column if not exists finance_kind text check (finance_kind in ('income','expense'));
create or replace function public.category_finance_kind() returns trigger language plpgsql as $$
begin
  if new.scope = 'finance' and new.finance_kind is null then
    new.finance_kind := case when new.name in ('Sales','Services','Other income','Salary','Refunds') then 'income' else 'expense' end;
  end if;
  return new;
end $$;
create trigger categories_finance_kind before insert on public.categories for each row execute function category_finance_kind();

-- Full account removal (GDPR art. 17). Called by the server with the service role after the user confirms;
-- storage objects are removed by the API route first, then the auth user (cascades to every table).
create or replace function public.owned_storage_paths(uid uuid) returns setof text
language sql stable security definer set search_path = public as $$
  select d.storage_path from documents d join workspaces w on w.id = d.workspace_id where w.owner_id = uid;
$$;
revoke execute on function public.owned_storage_paths(uuid) from public, anon, authenticated;

-- ─── 20261202000003_grants.sql ───

-- Explicit privileges. Recent Supabase versions no longer grant table access to API roles automatically.
-- Row Level Security still decides WHICH rows a signed-in user can touch; anon gets nothing.
grant usage on schema public to authenticated, service_role;

grant select, insert, update, delete on all tables in schema public to authenticated;
grant all on all tables in schema public to service_role;
revoke all on all tables in schema public from anon;

grant execute on function public.search_all(text, uuid[]) to authenticated;
grant execute on function public.is_member(uuid), public.can_write(uuid) to authenticated;
revoke execute on function public.search_all(text, uuid[]) from anon;

-- tables added later by future migrations get the same treatment
alter default privileges in schema public grant select, insert, update, delete on tables to authenticated;
alter default privileges in schema public grant all on tables to service_role;

-- ─── 20261202000004_service_grants.sql ───

-- account deletion (server, service role) lists the user's stored files before removing them
grant execute on function public.owned_storage_paths(uuid) to service_role;


-- ─── 20261204000005_wealth_goals_audit.sql ───

-- Phase 2 · increment 2: net worth (assets & liabilities), savings goals & emergency fund, activity (audit) log.
-- Safe to run once on a project that already has migrations 001–004. Adds tables only; changes no existing data.

-- ───────────────────────── assets & liabilities ─────────────────────────
-- Bank/cash accounts already count as assets (their computed balance); these are everything else.
create table public.balance_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  side text not null check (side in ('asset', 'liability')),
  category text not null default 'other' check (category in (
    'cash', 'savings', 'investment', 'pension', 'property', 'vehicle', 'business_asset', 'receivable', 'other',
    'loan', 'mortgage', 'credit_card', 'tax', 'leasing')),
  name text not null check (char_length(name) between 1 and 120),
  value numeric(14,2) not null default 0 check (value >= 0),      -- current value / outstanding balance
  currency text not null default 'EUR',
  interest_rate numeric(6,3) check (interest_rate is null or interest_rate between 0 and 100),  -- % per year
  monthly_payment numeric(12,2) check (monthly_payment is null or monthly_payment >= 0),
  valued_at date not null default current_date,
  notes text,
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.balance_items (workspace_id, side);
create trigger balance_items_touch before update on public.balance_items for each row execute function touch_updated_at();

-- one row per workspace and month, written when the net-worth view is opened → history chart
create table public.net_worth_snapshots (
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  month date not null check (extract(day from month) = 1),
  assets numeric(14,2) not null,
  liabilities numeric(14,2) not null,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, month)
);

-- ───────────────────────── savings goals ─────────────────────────
create table public.savings_goals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null default 'goal' check (kind in ('goal', 'emergency_fund')),
  name text not null check (char_length(name) between 1 and 120),
  target_amount numeric(14,2) not null check (target_amount > 0),
  target_date date,
  account_id uuid references public.accounts(id) on delete set null,   -- if set, progress = that account's balance
  starting_amount numeric(14,2) not null default 0,
  color text not null default 'sage',
  notes text,
  archived boolean not null default false,
  achieved_at date,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.savings_goals (workspace_id);
create unique index savings_goals_one_emergency on public.savings_goals (workspace_id) where kind = 'emergency_fund' and not archived;
create trigger savings_goals_touch before update on public.savings_goals for each row execute function touch_updated_at();

create table public.goal_contributions (
  id uuid primary key default gen_random_uuid(),
  goal_id uuid not null references public.savings_goals(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  amount numeric(12,2) not null check (amount <> 0),     -- negative = withdrawal
  contributed_on date not null default current_date,
  note text,
  created_at timestamptz not null default now()
);
create index on public.goal_contributions (goal_id, contributed_on);

create or replace function public.goal_contribution_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from savings_goals g where g.id = new.goal_id and g.workspace_id = new.workspace_id) then
    raise exception 'goal belongs to another workspace';
  end if;
  return new;
end $$;
create trigger goal_contributions_guard before insert or update on public.goal_contributions for each row execute function public.goal_contribution_guard();
create trigger savings_goals_ws_guard before insert or update on public.savings_goals for each row execute function public.same_workspace_guard();

-- ───────────────────────── row level security ─────────────────────────
do $$
declare t text;
begin
  foreach t in array array['balance_items', 'net_worth_snapshots', 'savings_goals', 'goal_contributions']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "members read" on public.%I for select using (public.is_member(workspace_id))', t);
    execute format('create policy "writers insert" on public.%I for insert with check (public.can_write(workspace_id))', t);
    execute format('create policy "writers update" on public.%I for update using (public.can_write(workspace_id)) with check (public.can_write(workspace_id))', t);
    execute format('create policy "writers delete" on public.%I for delete using (public.can_write(workspace_id))', t);
  end loop;
end $$;

-- ───────────────────────── activity (audit) log ─────────────────────────
-- Append-only. Written only by the trigger below (security definer); users can read their workspaces' entries.
-- Stores WHAT changed (table, action, changed column names, a short label) — not the old/new values.
create table public.audit_log (
  id bigint generated always as identity primary key,
  workspace_id uuid not null,            -- no FK on purpose: rows are removed by the cleanup trigger below
  user_id uuid,                          -- null = system (cron, recurring bookings)
  table_name text not null,
  record_id uuid,
  action text not null check (action in ('insert', 'update', 'delete')),
  label text,
  changed text[],
  created_at timestamptz not null default now()
);
create index on public.audit_log (workspace_id, created_at desc);

alter table public.audit_log enable row level security;
create policy "members read" on public.audit_log for select using (public.is_member(workspace_id));
revoke insert, update, delete on public.audit_log from authenticated;

create or replace function public.audit_row() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  rec jsonb := to_jsonb(coalesce(new, old));
  ws uuid := (rec ->> 'workspace_id')::uuid;
  cols text[];
begin
  if ws is null or not exists (select 1 from workspaces where id = ws) then return null; end if;  -- workspace being deleted
  if tg_op = 'UPDATE' then
    select array_agg(n.key order by n.key) into cols
    from jsonb_each(to_jsonb(new)) n
    where n.key not in ('updated_at', 'search', 'generated_until') and n.value is distinct from (to_jsonb(old) -> n.key);
    if cols is null then return null; end if;   -- nothing meaningful changed
  end if;
  insert into audit_log (workspace_id, user_id, table_name, record_id, action, label, changed)
  values (ws, auth.uid(), tg_table_name, (rec ->> 'id')::uuid, lower(tg_op),
          left(coalesce(rec ->> 'counterparty', rec ->> 'title', rec ->> 'name', rec ->> 'partner', rec ->> 'file_name', rec ->> 'role'), 120), cols);
  return null;
end $$;

do $$
declare t text;
begin
  foreach t in array array['transactions', 'recurring_transactions', 'contracts', 'documents', 'budgets', 'accounts',
                           'balance_items', 'savings_goals', 'goal_contributions', 'workspace_members']
  loop
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.audit_row()', t || '_audit', t);
  end loop;
end $$;

-- After a workspace is deleted (its rows cascade first), drop its log. Named zz_ so it runs after the cascades.
create or replace function public.audit_cleanup() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  delete from audit_log where workspace_id = old.id;
  return null;
end $$;
create trigger zz_audit_cleanup after delete on public.workspaces for each row execute function public.audit_cleanup();

-- privileges for the new tables (default privileges from migration 003 cover them; repeated here for clarity)
grant select, insert, update, delete on public.balance_items, public.net_worth_snapshots, public.savings_goals, public.goal_contributions to authenticated;
grant select on public.audit_log to authenticated;
grant all on public.balance_items, public.net_worth_snapshots, public.savings_goals, public.goal_contributions, public.audit_log to service_role;


-- ════════════════════ 20261205000006_ai_usage.sql ════════════════════
-- Phase 2 · increment 3: AI usage metering and response cache for the provider-independent AI layer.
-- Both tables are written only by the server (service role). Users can read their own usage, never the cache.

create table public.ai_usage (
  user_id uuid not null references auth.users(id) on delete cascade,
  day date not null default current_date,
  provider text not null check (char_length(provider) between 1 and 40),   -- gemini | groq | openrouter | ollama | rules
  feature text not null default 'other' check (char_length(feature) between 1 and 40),
  requests int not null default 0,        -- successful provider calls
  failures int not null default 0,        -- failed calls (quota, timeout, invalid output) — the layer then falls back
  cached int not null default 0,          -- answered from cache, no provider call
  input_tokens int not null default 0,
  output_tokens int not null default 0,
  primary key (user_id, day, provider, feature)
);
create index on public.ai_usage (day, provider);

alter table public.ai_usage enable row level security;
create policy "own usage" on public.ai_usage for select using (user_id = auth.uid());
revoke insert, update, delete on public.ai_usage from authenticated;

-- Cached AI responses. The key is a hash that includes the user id, so entries are never shared between users.
create table public.ai_cache (
  key text primary key check (char_length(key) = 64),
  user_id uuid not null references auth.users(id) on delete cascade,
  provider text not null,
  value jsonb not null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null
);
create index on public.ai_cache (expires_at);
alter table public.ai_cache enable row level security;      -- no policies: not readable through the API
revoke all on public.ai_cache from authenticated, anon;

-- Atomic counter used by the server after each AI call.
create or replace function public.ai_track(p_user uuid, p_provider text, p_feature text, p_ok boolean, p_cached boolean, p_in int, p_out int)
returns void language sql security definer set search_path = public as $$
  insert into ai_usage (user_id, day, provider, feature, requests, failures, cached, input_tokens, output_tokens)
  values (p_user, current_date, p_provider, p_feature,
          case when p_ok and not p_cached then 1 else 0 end, case when p_ok then 0 else 1 end, case when p_cached then 1 else 0 end,
          greatest(coalesce(p_in, 0), 0), greatest(coalesce(p_out, 0), 0))
  on conflict (user_id, day, provider, feature) do update set
    requests = ai_usage.requests + excluded.requests,
    failures = ai_usage.failures + excluded.failures,
    cached = ai_usage.cached + excluded.cached,
    input_tokens = ai_usage.input_tokens + excluded.input_tokens,
    output_tokens = ai_usage.output_tokens + excluded.output_tokens;
$$;
revoke execute on function public.ai_track(uuid, text, text, boolean, boolean, int, int) from public, anon, authenticated;
grant execute on function public.ai_track(uuid, text, text, boolean, boolean, int, int) to service_role;

grant select on public.ai_usage to authenticated;
grant all on public.ai_usage, public.ai_cache to service_role;

-- The assistant sends summaries of the user's records (not just one document's text) to the AI provider.
-- That is a broader use than the original AI consent, so it needs its own, separate opt-in.
alter table public.profiles add column if not exists ai_assistant_consent_at timestamptz;


-- ════════════════════ 20261206000007_life.sql ════════════════════
-- Phase 2 · increment 4: life & goal management — life goals with milestones, habits & routines, people & birthdays,
-- owned things (warranties & maintenance), focus sessions and time blocks.
-- Safe to run once on a project that already has migrations 001–006. Adds tables and one nullable column; changes no data.

-- ───────────────────────── life goals ─────────────────────────
create table public.life_goals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 160),
  area text not null default 'personal' check (area in ('health', 'career', 'finance', 'relationships', 'learning', 'personal', 'business', 'home', 'other')),
  why text check (why is null or char_length(why) <= 2000),
  target_date date,
  status text not null default 'active' check (status in ('active', 'paused', 'achieved', 'dropped')),
  achieved_at date,
  color text not null default 'sage',
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.life_goals (workspace_id, status);
create trigger life_goals_touch before update on public.life_goals for each row execute function touch_updated_at();

create table public.goal_milestones (
  id uuid primary key default gen_random_uuid(),
  goal_id uuid not null references public.life_goals(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  title text not null check (char_length(title) between 1 and 200),
  due_date date,
  done_at timestamptz,
  position int not null default 0,
  created_at timestamptz not null default now()
);
create index on public.goal_milestones (goal_id, position);

-- ───────────────────────── habits & routines ─────────────────────────
-- A routine is a habit with ordered steps (e.g. a morning routine). Both are ticked off per day in habit_logs.
create table public.habits (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  goal_id uuid references public.life_goals(id) on delete set null,
  kind text not null default 'habit' check (kind in ('habit', 'routine')),
  title text not null check (char_length(title) between 1 and 120),
  frequency text not null default 'daily' check (frequency in ('daily', 'weekly')),
  weekdays smallint[] not null default '{1,2,3,4,5,6,7}' check (weekdays <@ '{1,2,3,4,5,6,7}'::smallint[] and cardinality(weekdays) between 1 and 7),  -- ISO 1 = Monday, for daily habits
  per_week smallint not null default 3 check (per_week between 1 and 7),   -- for weekly habits
  time_of_day text not null default 'any' check (time_of_day in ('morning', 'midday', 'evening', 'any')),
  steps jsonb not null default '[]' check (jsonb_typeof(steps) = 'array' and jsonb_array_length(steps) <= 30),
  color text not null default 'sky',
  archived boolean not null default false,
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.habits (workspace_id) where not archived;
create trigger habits_touch before update on public.habits for each row execute function touch_updated_at();

create table public.habit_logs (
  habit_id uuid not null references public.habits(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  day date not null,
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now(),
  primary key (habit_id, day)
);
create index on public.habit_logs (workspace_id, day);

-- ───────────────────────── people & birthdays ─────────────────────────
-- Birthdays are stored without a mandatory year (many people don't know a friend's birth year).
create table public.contacts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  relation text not null default 'friend' check (relation in ('family', 'partner', 'friend', 'colleague', 'customer', 'supplier', 'other')),
  email text check (email is null or char_length(email) <= 200),
  phone text check (phone is null or char_length(phone) <= 60),
  birthday_month smallint check (birthday_month between 1 and 12),
  birthday_day smallint check (birthday_day between 1 and 31),
  birth_year smallint check (birth_year between 1900 and 2100),
  keep_in_touch_days int check (keep_in_touch_days is null or keep_in_touch_days between 1 and 730),
  last_contact_on date,
  notes text check (notes is null or char_length(notes) <= 4000),
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((birthday_month is null) = (birthday_day is null))
);
create index on public.contacts (workspace_id) where not archived;
create trigger contacts_touch before update on public.contacts for each row execute function touch_updated_at();

-- ───────────────────────── things: warranties & maintenance ─────────────────────────
create table public.owned_items (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 160),
  category text not null default 'other' check (category in ('electronics', 'appliance', 'vehicle', 'furniture', 'home', 'tool', 'sports', 'equipment', 'other')),
  purchased_on date,
  price numeric(12,2) check (price is null or price >= 0),
  seller text check (seller is null or char_length(seller) <= 160),
  serial_number text check (serial_number is null or char_length(serial_number) <= 120),
  warranty_until date,
  document_id uuid references public.documents(id) on delete set null,     -- receipt / warranty card
  maintenance_every_months smallint check (maintenance_every_months is null or maintenance_every_months between 1 and 120),
  last_maintenance_on date,
  maintenance_note text check (maintenance_note is null or char_length(maintenance_note) <= 300),
  notes text check (notes is null or char_length(notes) <= 4000),
  archived boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.owned_items (workspace_id) where not archived;
create trigger owned_items_touch before update on public.owned_items for each row execute function touch_updated_at();

-- ───────────────────────── focus sessions & time blocks ─────────────────────────
create table public.focus_sessions (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  task_id uuid references public.tasks(id) on delete set null,
  started_at timestamptz not null default now(),
  ended_at timestamptz,
  planned_minutes smallint not null default 25 check (planned_minutes between 1 and 480),
  note text check (note is null or char_length(note) <= 500),
  created_at timestamptz not null default now(),
  check (ended_at is null or ended_at >= started_at)
);
create index on public.focus_sessions (workspace_id, started_at desc);

-- A time block is a calendar event of kind 'focus' that can point at the task it is reserved for.
alter type public.event_kind add value if not exists 'focus';
alter table public.events add column if not exists task_id uuid references public.tasks(id) on delete set null;
create index if not exists events_task_id_idx on public.events (task_id) where task_id is not null;

-- ───────────────────────── references stay inside the workspace ─────────────────────────
create or replace function public.life_ref_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb := to_jsonb(new);
begin
  if r ? 'goal_id' and r->>'goal_id' is not null and not exists (select 1 from life_goals where id = (r->>'goal_id')::uuid and workspace_id = new.workspace_id) then raise exception 'goal belongs to another workspace'; end if;
  if r ? 'habit_id' and r->>'habit_id' is not null and not exists (select 1 from habits where id = (r->>'habit_id')::uuid and workspace_id = new.workspace_id) then raise exception 'habit belongs to another workspace'; end if;
  if r ? 'task_id' and r->>'task_id' is not null and not exists (select 1 from tasks where id = (r->>'task_id')::uuid and workspace_id = new.workspace_id) then raise exception 'task belongs to another workspace'; end if;
  if r ? 'document_id' and r->>'document_id' is not null and not exists (select 1 from documents where id = (r->>'document_id')::uuid and workspace_id = new.workspace_id) then raise exception 'document belongs to another workspace'; end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['goal_milestones', 'habits', 'habit_logs', 'owned_items', 'focus_sessions', 'events']
  loop
    execute format('create trigger %I before insert or update on public.%I for each row execute function public.life_ref_guard()', t || '_life_guard', t);
  end loop;
end $$;

-- ───────────────────────── row level security ─────────────────────────
do $$
declare t text;
begin
  foreach t in array array['life_goals', 'goal_milestones', 'habits', 'habit_logs', 'contacts', 'owned_items']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "members read" on public.%I for select using (public.is_member(workspace_id))', t);
    execute format('create policy "writers insert" on public.%I for insert with check (public.can_write(workspace_id))', t);
    execute format('create policy "writers update" on public.%I for update using (public.can_write(workspace_id)) with check (public.can_write(workspace_id))', t);
    execute format('create policy "writers delete" on public.%I for delete using (public.can_write(workspace_id))', t);
  end loop;
end $$;

-- focus sessions are personal: members see the workspace's sessions, but only write their own
alter table public.focus_sessions enable row level security;
create policy "members read" on public.focus_sessions for select using (public.is_member(workspace_id));
create policy "own insert" on public.focus_sessions for insert with check (user_id = auth.uid() and public.can_write(workspace_id));
create policy "own update" on public.focus_sessions for update using (user_id = auth.uid()) with check (user_id = auth.uid() and public.can_write(workspace_id));
create policy "own delete" on public.focus_sessions for delete using (user_id = auth.uid());

-- activity log for the records people care about (not for every habit tick)
do $$
declare t text;
begin
  foreach t in array array['life_goals', 'contacts', 'owned_items']
  loop
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.audit_row()', t || '_audit', t);
  end loop;
end $$;

grant select, insert, update, delete on public.life_goals, public.goal_milestones, public.habits, public.habit_logs, public.contacts, public.owned_items, public.focus_sessions to authenticated;
grant all on public.life_goals, public.goal_milestones, public.habits, public.habit_logs, public.contacts, public.owned_items, public.focus_sessions to service_role;

-- ════════════════════ 20261207000008_doc_intelligence.sql ════════════════════
-- Phase 2 · increment 5: document intelligence — searchable text chunks (keyword search for everyone, optional
-- AI embeddings for meaning-based search), Q&A over documents, plain-language explanations, versions.
-- Safe to run once on a project that already has migrations 001–007. Adds a table, columns and functions; changes no data.

create extension if not exists vector with schema extensions;

-- ───────────────────────── documents: versions & explanation ─────────────────────────
alter table public.documents
  add column if not exists replaces_id uuid references public.documents(id) on delete set null,   -- this file is a newer version of …
  add column if not exists superseded_by uuid references public.documents(id) on delete set null, -- set automatically when a newer version is added
  add column if not exists version int not null default 1 check (version between 1 and 1000),
  add column if not exists explanation jsonb;                                                       -- plain-language explanation (rules or AI)
create index if not exists documents_replaces_idx on public.documents (replaces_id) where replaces_id is not null;

create or replace function public.document_version_link() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.replaces_id is null then return new; end if;
  if new.replaces_id = new.id or not exists (select 1 from documents where id = new.replaces_id and workspace_id = new.workspace_id) then
    raise exception 'the previous version must be a document of the same workspace';
  end if;
  return new;
end $$;
create trigger documents_version_guard before insert or update of replaces_id, workspace_id on public.documents
  for each row execute function public.document_version_link();

create or replace function public.document_mark_superseded() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.replaces_id is not null and (tg_op = 'INSERT' or new.replaces_id is distinct from old.replaces_id) then
    update documents set superseded_by = new.id where id = new.replaces_id;
  end if;
  return null;
end $$;
create trigger documents_mark_superseded after insert or update of replaces_id on public.documents
  for each row execute function public.document_mark_superseded();

-- ───────────────────────── text chunks ─────────────────────────
create table public.document_chunks (
  id bigint generated always as identity primary key,
  document_id uuid not null references public.documents(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  chunk_index int not null,
  content text not null,
  tsv tsvector generated always as (to_tsvector('simple', content)) stored,
  embedding extensions.vector(768),      -- optional; only filled when the user enabled smart search
  embedding_model text,                  -- e.g. gemini:gemini-embedding-001 — vectors of different models are never compared
  created_at timestamptz not null default now(),
  unique (document_id, chunk_index)
);
create index on public.document_chunks using gin (tsv);
create index on public.document_chunks (workspace_id);
create index on public.document_chunks (document_id) where embedding is null;
create index on public.document_chunks using hnsw (embedding extensions.vector_cosine_ops);

-- Split text into ~1200-character pieces on paragraph boundaries, with a little overlap so sentences aren't lost at the edges.
create or replace function public.chunk_text(t text, size int default 1200, overlap int default 200) returns setof text
language plpgsql immutable set search_path = public as $$
declare
  paras text[];
  p text;
  buf text := '';
  tail text;
begin
  if t is null or length(btrim(t)) = 0 then return; end if;
  paras := regexp_split_to_array(replace(t, E'\r', ''), E'\n[ \t]*\n');
  foreach p in array paras loop
    p := btrim(regexp_replace(p, '[ \t]+', ' ', 'g'));
    if p = '' then continue; end if;
    while length(p) > size loop                       -- a very long paragraph: hard split with overlap
      if buf <> '' then return next buf; buf := ''; end if;
      return next left(p, size);
      p := substr(p, size - overlap + 1);
    end loop;
    if buf <> '' and length(buf) + length(p) + 2 > size then
      return next buf;
      tail := right(buf, overlap);
      tail := coalesce(substring(tail from position(' ' in tail) + 1), tail);   -- start the overlap at a word
      buf := tail || E'\n\n' || p;
    else
      buf := case when buf = '' then p else buf || E'\n\n' || p end;
    end if;
  end loop;
  if buf <> '' then return next buf; end if;
end $$;

-- Re-chunk whenever the text (or title / workspace) changes. Embeddings of changed chunks are dropped and rebuilt later.
create or replace function public.document_rechunk() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' and new.ocr_text is not distinct from old.ocr_text and new.title is not distinct from old.title and new.workspace_id = old.workspace_id then
    return null;
  end if;
  delete from document_chunks where document_id = new.id;
  insert into document_chunks (document_id, workspace_id, chunk_index, content)
  select new.id, new.workspace_id, (x.n - 1)::int, x.c
  from chunk_text(left(new.title || E'\n\n' || coalesce(new.ocr_text, ''), 250000)) with ordinality as x(c, n)
  limit 300;
  return null;
end $$;
create trigger documents_rechunk after insert or update of ocr_text, title, workspace_id on public.documents
  for each row execute function public.document_rechunk();

-- chunks always belong to their document's workspace
create or replace function public.document_chunk_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not exists (select 1 from documents where id = new.document_id and workspace_id = new.workspace_id) then
    raise exception 'chunk belongs to another workspace';
  end if;
  return new;
end $$;
create trigger document_chunks_guard before insert or update of document_id, workspace_id on public.document_chunks
  for each row execute function public.document_chunk_guard();

-- existing documents become searchable right away
insert into public.document_chunks (document_id, workspace_id, chunk_index, content)
select d.id, d.workspace_id, (x.n - 1)::int, x.c
from public.documents d
cross join lateral (select * from public.chunk_text(left(d.title || E'\n\n' || coalesce(d.ocr_text, ''), 250000)) with ordinality as y(c, n) limit 300) x
on conflict (document_id, chunk_index) do nothing;

-- ───────────────────────── row level security ─────────────────────────
-- Chunks are created only by the trigger. Users may read them and fill in the embedding columns — nothing else.
alter table public.document_chunks enable row level security;
create policy "members read" on public.document_chunks for select using (public.is_member(workspace_id));
create policy "writers set embeddings" on public.document_chunks for update using (public.can_write(workspace_id)) with check (public.can_write(workspace_id));
revoke all on public.document_chunks from anon, authenticated;
grant select on public.document_chunks to authenticated;
grant update (embedding, embedding_model) on public.document_chunks to authenticated;
grant all on public.document_chunks to service_role;

-- ───────────────────────── hybrid search ─────────────────────────
-- Keyword ranking (full-text) fused with meaning-based ranking (vectors, when given) by reciprocal rank fusion.
-- Runs as the caller, so row-level security decides which chunks can be found.
create or replace function public.match_document_chunks(
  q text,
  q_embedding extensions.vector(768) default null,
  q_model text default null,
  ws uuid[] default null,
  match_count int default 10,
  doc uuid default null,
  any_word boolean default false     -- true for questions: any of the words may match (prefix match), ranked by coverage
)
returns table (chunk_id bigint, document_id uuid, workspace_id uuid, title text, doc_type public.document_type, document_date date,
               chunk_index int, content text, score double precision, keyword_rank int, meaning_rank int)
language sql stable security invoker set search_path = public, extensions as $$
  with qq as (
    select case when any_word then (
             select to_tsquery('simple', coalesce(string_agg(quote_literal(w) || ':*', ' | '), ''))
             from unnest(regexp_split_to_array(lower(coalesce(q, '')), '[^[:alnum:]äöüß]+')) w
             where length(w) > 2)
           else websearch_to_tsquery('simple', coalesce(q, '')) end as query
  ),
  kw as (
    select c.id, row_number() over (order by ts_rank_cd(c.tsv, qq.query, 32) desc, c.id) as r
    from document_chunks c, qq
    where c.tsv @@ qq.query
      and (ws is null or c.workspace_id = any(ws)) and (doc is null or c.document_id = doc)
    order by ts_rank_cd(c.tsv, qq.query, 32) desc, c.id
    limit 60
  ),
  mn as (
    select c.id, row_number() over (order by c.embedding operator(extensions.<=>) q_embedding, c.id) as r
    from document_chunks c
    where q_embedding is not null and c.embedding is not null and c.embedding_model = q_model
      and (ws is null or c.workspace_id = any(ws)) and (doc is null or c.document_id = doc)
    order by c.embedding operator(extensions.<=>) q_embedding, c.id
    limit 60
  ),
  fused as (
    select coalesce(k.id, m.id) as id, coalesce(1.0 / (60 + k.r), 0) + coalesce(1.0 / (60 + m.r), 0) as score, k.r as kr, m.r as mr
    from kw k full outer join mn m on m.id = k.id
  )
  select c.id, c.document_id, c.workspace_id, d.title, d.doc_type, d.document_date, c.chunk_index, c.content,
         f.score::double precision, f.kr::int, f.mr::int
  from fused f
  join document_chunks c on c.id = f.id
  join documents d on d.id = c.document_id
  order by f.score desc, c.id
  limit greatest(1, least(coalesce(match_count, 10), 50));
$$;
grant execute on function public.match_document_chunks(text, extensions.vector, text, uuid[], int, uuid, boolean) to authenticated;

-- ───────────────────────── consent for smart search ─────────────────────────
-- Building embeddings sends the text of ALL documents to the embedding provider, which is broader than analysing
-- one document on request — so it has its own opt-in.
alter table public.profiles add column if not exists ai_search_consent_at timestamptz;

-- ════════════════════ 20261208000009_automations.sql ════════════════════
-- Phase 2 · increment 6: automations — "when this happens, if …, then do …" rules, a run log with retries and
-- de-duplication, n8n webhooks in both directions, and letter drafts (payment reminders, cancellations).
-- Safe to run once on a project that already has migrations 001–008. Adds tables only; changes no data.

-- ───────────────────────── rules ─────────────────────────
create table public.automations (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  name text not null check (char_length(name) between 1 and 120),
  enabled boolean not null default true,
  trigger text not null check (trigger in ('bill_due', 'bill_overdue', 'invoice_overdue', 'contract_deadline', 'task_overdue', 'document_added', 'schedule', 'webhook')),
  params jsonb not null default '{}' check (jsonb_typeof(params) = 'object'),                 -- e.g. {"days": 3}
  conditions jsonb not null default '[]' check (jsonb_typeof(conditions) = 'array' and jsonb_array_length(conditions) <= 10),
  actions jsonb not null check (jsonb_typeof(actions) = 'array' and jsonb_array_length(actions) between 1 and 5),
  hook_token_hash text unique check (hook_token_hash is null or hook_token_hash ~ '^[0-9a-f]{64}$'),   -- SHA-256 of the incoming-webhook token; the token itself is never stored
  signing_secret text not null default replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''), -- HMAC key for outgoing webhooks
  last_run_at timestamptz,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index on public.automations (workspace_id);
create index on public.automations (trigger) where enabled;
create trigger automations_touch before update on public.automations for each row execute function touch_updated_at();

-- ───────────────────────── run log ─────────────────────────
-- One row per rule and event (dedupe_key), so the same bill never triggers the same rule twice.
-- Written only by the server (service role); members can read it.
create table public.automation_runs (
  id bigint generated always as identity primary key,
  automation_id uuid not null references public.automations(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  dedupe_key text not null check (char_length(dedupe_key) between 1 and 300),
  status text not null default 'running' check (status in ('running', 'success', 'partial', 'failed', 'retry', 'skipped')),
  attempts int not null default 0 check (attempts between 0 and 10),
  next_retry_at timestamptz,
  event jsonb not null default '{}',
  results jsonb not null default '[]',
  error text,
  manual boolean not null default false,
  created_at timestamptz not null default now(),
  finished_at timestamptz,
  unique (automation_id, dedupe_key)
);
create index on public.automation_runs (workspace_id, created_at desc);
create index on public.automation_runs (next_retry_at) where status = 'retry';

-- ───────────────────────── letter drafts ─────────────────────────
create table public.drafts (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  kind text not null check (kind in ('payment_reminder', 'cancellation', 'letter')),
  lang text not null default 'de' check (lang in ('de', 'en')),
  title text not null check (char_length(title) between 1 and 200),
  recipient text check (char_length(recipient) <= 500),
  subject text check (char_length(subject) <= 300),
  body text not null check (char_length(body) <= 20000),
  status text not null default 'draft' check (status in ('draft', 'sent', 'archived')),
  sent_at timestamptz,
  transaction_id uuid references public.transactions(id) on delete set null,
  contract_id uuid references public.contracts(id) on delete set null,
  automation_id uuid references public.automations(id) on delete set null,
  dedupe_key text,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, dedupe_key)
);
create index on public.drafts (workspace_id, status, created_at desc);
create trigger drafts_touch before update on public.drafts for each row execute function touch_updated_at();

-- links stay inside the workspace
create or replace function public.automation_ref_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb := to_jsonb(new);
begin
  if r ? 'automation_id' and r->>'automation_id' is not null and not exists (select 1 from automations where id = (r->>'automation_id')::uuid and workspace_id = new.workspace_id) then raise exception 'automation belongs to another workspace'; end if;
  if r ? 'transaction_id' and r->>'transaction_id' is not null and not exists (select 1 from transactions where id = (r->>'transaction_id')::uuid and workspace_id = new.workspace_id) then raise exception 'payment belongs to another workspace'; end if;
  if r ? 'contract_id' and r->>'contract_id' is not null and not exists (select 1 from contracts where id = (r->>'contract_id')::uuid and workspace_id = new.workspace_id) then raise exception 'contract belongs to another workspace'; end if;
  return new;
end $$;
create trigger drafts_ref_guard before insert or update on public.drafts for each row execute function public.automation_ref_guard();
create trigger automation_runs_ref_guard before insert or update on public.automation_runs for each row execute function public.automation_ref_guard();

-- ───────────────────────── row level security ─────────────────────────
do $$
declare t text;
begin
  foreach t in array array['automations', 'drafts']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "members read" on public.%I for select using (public.is_member(workspace_id))', t);
    execute format('create policy "writers insert" on public.%I for insert with check (public.can_write(workspace_id))', t);
    execute format('create policy "writers update" on public.%I for update using (public.can_write(workspace_id)) with check (public.can_write(workspace_id))', t);
    execute format('create policy "writers delete" on public.%I for delete using (public.can_write(workspace_id))', t);
    execute format('create trigger %I after insert or update or delete on public.%I for each row execute function public.audit_row()', t || '_audit', t);
  end loop;
end $$;

alter table public.automation_runs enable row level security;
create policy "members read" on public.automation_runs for select using (public.is_member(workspace_id));

-- the signing secret is readable by members (they paste it into n8n); last_run_at is maintained by the server
revoke all on public.automations, public.automation_runs, public.drafts from anon, authenticated;   -- undo default privileges, then grant exactly
grant select, insert, delete on public.automations to authenticated;
grant update (name, enabled, trigger, params, conditions, actions, hook_token_hash, signing_secret) on public.automations to authenticated;
grant select, insert, update, delete on public.drafts to authenticated;
grant select on public.automation_runs to authenticated;
grant all on public.automations, public.drafts, public.automation_runs to service_role;

-- ════════════════════ 20261209000010_integrations.sql ════════════════════
-- Phase 2 · increment 7: integrations — Google (Calendar + Gmail) and Microsoft 365 / Outlook (Calendar + Mail).
-- Two-way calendar sync, import of mail attachments into Documents.
-- Safe to run once on a project that already has migrations 001–009. Adds tables and columns; changes no data.
--
-- Security model
--   · A connection belongs to one user (not to a workspace). Only that user can see it.
--   · All writes go through the server (service role), which checks ownership first. Users have read access only.
--   · OAuth tokens live in integration_secrets, encrypted by the app (AES-256-GCM), readable by the service role only.
--   · Sync columns on events can only be set by the server; a signed-in user can't link an event to a connection.

-- ───────────────────────── connections ─────────────────────────
create table public.integrations (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  workspace_id uuid not null references public.workspaces(id) on delete cascade,   -- where imported events and attachments go
  provider text not null check (provider in ('google', 'microsoft')),
  account_email text not null check (char_length(account_email) between 3 and 320),
  features text[] not null default '{}' check (features <@ array['calendar', 'mail']::text[]),
  scopes text[] not null default '{}',
  status text not null default 'active' check (status in ('active', 'error', 'revoked')),
  -- {calendar_id, calendar_name, two_way, push_new, push_since, import_mail, mail_filter, mail_since, time_zone}
  settings jsonb not null default '{}' check (jsonb_typeof(settings) = 'object'),
  sync_state jsonb not null default '{}' check (jsonb_typeof(sync_state) = 'object'),  -- sync tokens / delta links; server only
  sync_lock_until timestamptz,                                                     -- one sync at a time
  last_sync_at timestamptz,
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, provider, account_email)
);
create index on public.integrations (workspace_id);
create trigger integrations_touch before update on public.integrations for each row execute function touch_updated_at();

create table public.integration_secrets (
  integration_id uuid primary key references public.integrations(id) on delete cascade,
  access_token text not null,          -- encrypted: v1:<iv>:<tag>:<ciphertext> (base64)
  refresh_token text,                  -- encrypted
  expires_at timestamptz,
  updated_at timestamptz not null default now()
);

-- ───────────────────────── events: link to the external calendar ─────────────────────────
alter table public.events
  add column integration_id uuid references public.integrations(id) on delete set null,
  add column external_id text check (external_id is null or char_length(external_id) <= 1024),
  add column external_etag text,
  add column external_updated_at timestamptz,
  add column synced_at timestamptz,
  add column sync_dirty boolean not null default false;   -- changed here since the last sync → push it
create unique index events_external_uq on public.events (integration_id, external_id) where integration_id is not null;
create index on public.events (integration_id) where sync_dirty;

-- A signed-in user can edit an imported event (that marks it for pushing back) but can never set or move the link
-- columns. The sync server has no auth.uid() and is left alone.
create or replace function public.events_sync_guard() returns trigger language plpgsql as $$
begin
  if auth.uid() is null then return new; end if;
  if tg_op = 'INSERT' then
    new.integration_id := null; new.external_id := null; new.external_etag := null;
    new.external_updated_at := null; new.synced_at := null; new.sync_dirty := false;
  else
    new.integration_id := old.integration_id; new.external_id := old.external_id; new.external_etag := old.external_etag;
    new.external_updated_at := old.external_updated_at; new.synced_at := old.synced_at;
    new.sync_dirty := old.sync_dirty or (old.integration_id is not null and
      (new.title, new.description, new.location, new.start_at, new.end_at, new.all_day, new.recurrence)
        is distinct from (old.title, old.description, old.location, old.start_at, old.end_at, old.all_day, old.recurrence));
  end if;
  return new;
end $$;
create trigger events_sync_guard before insert or update on public.events for each row execute function public.events_sync_guard();

-- ───────────────────────── outbox: deletions to send to the provider ─────────────────────────
-- No foreign key on purpose: a queued deletion must never block deleting a workspace or a connection.
-- The sync server drops rows whose connection is gone or isn't two-way.
create table public.integration_outbox (
  id bigint generated always as identity primary key,
  integration_id uuid not null,
  external_id text not null,
  op text not null default 'delete' check (op in ('delete')),
  created_at timestamptz not null default now()
);
create index on public.integration_outbox (integration_id);

create or replace function public.events_queue_delete() returns trigger language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is not null and old.integration_id is not null and old.external_id is not null then
    insert into public.integration_outbox (integration_id, external_id) values (old.integration_id, old.external_id);
  end if;
  return old;
end $$;
revoke all on function public.events_queue_delete() from public;
create trigger events_queue_delete after delete on public.events for each row execute function public.events_queue_delete();

-- ───────────────────────── mail attachments ─────────────────────────
create table public.mail_imports (
  id bigint generated always as identity primary key,
  integration_id uuid not null references public.integrations(id) on delete cascade,
  message_id text not null,
  attachment_key text not null,
  received_at timestamptz,
  sender text,
  subject text,
  file_name text,
  status text not null check (status in ('imported', 'duplicate', 'skipped', 'failed')),
  detail text,
  document_id uuid references public.documents(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (integration_id, message_id, attachment_key)
);
create index on public.mail_imports (integration_id, created_at desc);

-- ───────────────────────── access ─────────────────────────
alter table public.integrations enable row level security;
alter table public.integration_secrets enable row level security;
alter table public.integration_outbox enable row level security;
alter table public.mail_imports enable row level security;

create policy "owner reads" on public.integrations for select using (user_id = auth.uid());
create policy "owner reads" on public.mail_imports for select
  using (exists (select 1 from public.integrations i where i.id = integration_id and i.user_id = auth.uid()));
-- integration_secrets and integration_outbox: no policies → no access for anon/authenticated.

revoke all on public.integrations, public.integration_secrets, public.integration_outbox, public.mail_imports from anon, authenticated;
grant select (id, user_id, workspace_id, provider, account_email, features, scopes, status, settings, last_sync_at, last_error, created_at, updated_at)
  on public.integrations to authenticated;          -- sync_state (tokens/links) stays server-side
grant select on public.mail_imports to authenticated;
grant all on public.integrations, public.integration_secrets, public.integration_outbox, public.mail_imports to service_role;
grant usage on sequence public.integration_outbox_id_seq, public.mail_imports_id_seq to service_role;

-- Not audited on purpose: the activity log is visible to every workspace member, a connection is personal.

-- ════════════════════ 20261210000011_business.sql ════════════════════
-- Phase 2 · increment 8: business — CRM (customers, suppliers, leads), sales pipeline, activities, KPI targets,
-- invitations and granular roles (access per area).
-- Safe to run once on a project that already has migrations 001–010. Adds tables, columns and policies; changes no data.
--
-- Granular roles
--   Every member keeps their role (owner / editor / viewer). On top of it, `workspace_members.access` can LIMIT a
--   member per area: {"finance": "none", "documents": "read", …}. Missing areas = no limit. Limits are enforced with
--   RESTRICTIVE row-level-security policies, which can only take rights away — a viewer can never gain write access.
--   Areas: finance, documents, contracts, planning, crm, automations. Owners are never limited.

-- ───────────────────────── access per area ─────────────────────────
create or replace function public.valid_access(a jsonb) returns boolean language sql immutable as $$
  select jsonb_typeof(a) = 'object' and not exists (
    select 1 from jsonb_each(a) e
    where e.key not in ('finance', 'documents', 'contracts', 'planning', 'crm', 'automations')
       or jsonb_typeof(e.value) <> 'string' or e.value #>> '{}' not in ('none', 'read', 'write'));
$$;

alter table public.workspace_members add column access jsonb not null default '{}' check (public.valid_access(access));

-- true when the signed-in user may `need` ('read' | 'write') in `area` of workspace `ws`. Not a member (or the server,
-- which has no auth.uid()) → true: the normal membership policies decide.
create or replace function public.area_ok(ws uuid, area text, need text) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((
    select m.role = 'owner'
        or coalesce(m.access ->> area, 'write') = 'write'
        or (need = 'read' and m.access ->> area = 'read')
    from workspace_members m where m.workspace_id = ws and m.user_id = auth.uid()), true);
$$;

create or replace function public.table_area(t text) returns text language sql immutable as $$
  select case
    when t in ('transactions', 'recurring_transactions', 'budgets', 'accounts', 'balance_items', 'net_worth_snapshots', 'savings_goals', 'goal_contributions', 'kpi_targets') then 'finance'
    when t in ('documents', 'document_folders', 'document_chunks') then 'documents'
    when t = 'contracts' then 'contracts'
    when t in ('tasks', 'events', 'projects') then 'planning'
    when t in ('contacts', 'deals', 'crm_activities') then 'crm'
    when t in ('automations', 'automation_runs', 'drafts') then 'automations'
  end;
$$;

-- ───────────────────────── CRM: contacts become customers / suppliers / leads ─────────────────────────
alter table public.contacts drop constraint if exists contacts_relation_check;
alter table public.contacts add constraint contacts_relation_check
  check (relation in ('family', 'partner', 'friend', 'colleague', 'customer', 'supplier', 'lead', 'other'));
alter table public.contacts
  add column company text check (company is null or char_length(company) <= 160),
  add column vat_id text check (vat_id is null or char_length(vat_id) <= 40),
  add column address text check (address is null or char_length(address) <= 400),
  add column website text check (website is null or char_length(website) <= 200),
  add column customer_number text check (customer_number is null or char_length(customer_number) <= 40),
  add column payment_terms_days smallint check (payment_terms_days is null or payment_terms_days between 0 and 365),
  add column tags text[] not null default '{}' check (cardinality(tags) <= 20);
create index on public.contacts (workspace_id, relation) where not archived;

-- payments can name their customer / supplier
alter table public.transactions add column contact_id uuid references public.contacts(id) on delete set null;
create index on public.transactions (contact_id) where contact_id is not null;

-- ───────────────────────── pipeline ─────────────────────────
create table public.deals (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  contact_id uuid references public.contacts(id) on delete set null,
  title text not null check (char_length(title) between 1 and 200),
  value numeric(14,2) not null default 0 check (value >= 0),
  currency text not null default 'EUR' check (char_length(currency) = 3),
  stage text not null default 'lead' check (stage in ('lead', 'qualified', 'proposal', 'negotiation', 'won', 'lost')),
  probability smallint check (probability is null or probability between 0 and 100),   -- null = stage default
  expected_close date,
  owner_id uuid default auth.uid() references auth.users(id) on delete set null,
  source text check (source is null or char_length(source) <= 80),
  lost_reason text check (lost_reason is null or char_length(lost_reason) <= 300),
  notes text check (notes is null or char_length(notes) <= 4000),
  closed_at timestamptz,
  position int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check ((stage in ('won', 'lost')) = (closed_at is not null))
);
create index on public.deals (workspace_id, stage);
create index on public.deals (contact_id);
create trigger deals_touch before update on public.deals for each row execute function touch_updated_at();

-- closed_at follows the stage: set when a deal is won or lost, cleared when it is reopened
create or replace function public.deals_close() returns trigger language plpgsql as $$
begin
  if new.stage in ('won', 'lost') then
    if tg_op = 'INSERT' or old.stage not in ('won', 'lost') or new.closed_at is null then new.closed_at := coalesce(new.closed_at, now()); end if;
  else
    new.closed_at := null; new.lost_reason := null;
  end if;
  return new;
end $$;
create trigger deals_close before insert or update of stage, closed_at on public.deals for each row execute function public.deals_close();

create table public.crm_activities (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  contact_id uuid references public.contacts(id) on delete cascade,
  deal_id uuid references public.deals(id) on delete cascade,
  kind text not null default 'note' check (kind in ('call', 'email', 'meeting', 'note', 'offer', 'order')),
  summary text not null check (char_length(summary) between 1 and 2000),
  happened_at timestamptz not null default now(),
  task_id uuid references public.tasks(id) on delete set null,     -- follow-up
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (contact_id is not null or deal_id is not null)
);
create index on public.crm_activities (workspace_id, happened_at desc);
create index on public.crm_activities (contact_id);
create index on public.crm_activities (deal_id);

-- ───────────────────────── KPI targets ─────────────────────────
create table public.kpi_targets (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  metric text not null check (metric in ('revenue', 'expenses', 'profit', 'margin', 'new_customers', 'deals_won', 'won_value', 'pipeline_value', 'win_rate')),
  period text not null check (period in ('month', 'quarter', 'year')),
  period_start date not null,
  target numeric(14,2) not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (workspace_id, metric, period, period_start),
  check ((period = 'month' and extract(day from period_start) = 1)
      or (period = 'quarter' and extract(day from period_start) = 1 and extract(month from period_start) in (1, 4, 7, 10))
      or (period = 'year' and extract(day from period_start) = 1 and extract(month from period_start) = 1))
);
create trigger kpi_targets_touch before update on public.kpi_targets for each row execute function touch_updated_at();

-- links stay inside the workspace
create or replace function public.business_ref_guard() returns trigger
language plpgsql security definer set search_path = public as $$
declare r jsonb := to_jsonb(new);
begin
  if r ->> 'contact_id' is not null and not exists (select 1 from contacts where id = (r ->> 'contact_id')::uuid and workspace_id = new.workspace_id) then raise exception 'contact belongs to another workspace'; end if;
  if r ->> 'deal_id' is not null and not exists (select 1 from deals where id = (r ->> 'deal_id')::uuid and workspace_id = new.workspace_id) then raise exception 'deal belongs to another workspace'; end if;
  if r ->> 'task_id' is not null and not exists (select 1 from tasks where id = (r ->> 'task_id')::uuid and workspace_id = new.workspace_id) then raise exception 'task belongs to another workspace'; end if;
  return new;
end $$;
create trigger transactions_contact_guard before insert or update of contact_id, workspace_id on public.transactions for each row execute function public.business_ref_guard();
create trigger deals_ref_guard before insert or update on public.deals for each row execute function public.business_ref_guard();
create trigger crm_activities_ref_guard before insert or update on public.crm_activities for each row execute function public.business_ref_guard();

do $$
declare t text;
begin
  foreach t in array array['deals', 'crm_activities', 'kpi_targets']
  loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy "members read" on public.%I for select using (public.is_member(workspace_id))', t);
    execute format('create policy "writers insert" on public.%I for insert with check (public.can_write(workspace_id))', t);
    execute format('create policy "writers update" on public.%I for update using (public.can_write(workspace_id)) with check (public.can_write(workspace_id))', t);
    execute format('create policy "writers delete" on public.%I for delete using (public.can_write(workspace_id))', t);
  end loop;
end $$;
create trigger deals_audit after insert or update or delete on public.deals for each row execute function public.audit_row();
create trigger kpi_targets_audit after insert or update or delete on public.kpi_targets for each row execute function public.audit_row();

-- ───────────────────────── restrictive area policies ─────────────────────────
do $$
declare t text; a text;
begin
  foreach t in array array['transactions', 'recurring_transactions', 'budgets', 'accounts', 'balance_items', 'net_worth_snapshots', 'savings_goals',
                           'goal_contributions', 'kpi_targets', 'documents', 'document_folders', 'document_chunks', 'contracts', 'tasks', 'events',
                           'projects', 'contacts', 'deals', 'crm_activities', 'automations', 'automation_runs', 'drafts']
  loop
    a := public.table_area(t);
    execute format('create policy "area read" on public.%I as restrictive for select using (public.area_ok(workspace_id, %L, ''read''))', t, a);
    execute format('create policy "area insert" on public.%I as restrictive for insert with check (public.area_ok(workspace_id, %L, ''write''))', t, a);
    execute format('create policy "area update" on public.%I as restrictive for update using (public.area_ok(workspace_id, %L, ''write'')) with check (public.area_ok(workspace_id, %L, ''write''))', t, a, a);
    execute format('create policy "area delete" on public.%I as restrictive for delete using (public.area_ok(workspace_id, %L, ''write''))', t, a);
  end loop;
end $$;

create policy "area read" on public.document_links as restrictive for select
  using (exists (select 1 from public.documents d where d.id = document_id and public.area_ok(d.workspace_id, 'documents', 'read')));
create policy "area write" on public.document_links as restrictive for all
  using (exists (select 1 from public.documents d where d.id = document_id and public.area_ok(d.workspace_id, 'documents', 'write')))
  with check (exists (select 1 from public.documents d where d.id = document_id and public.area_ok(d.workspace_id, 'documents', 'write')));

-- the activity log shows record titles and changed fields → same limits as the records
create policy "area read" on public.audit_log as restrictive for select
  using (public.table_area(table_name) is null or public.area_ok(workspace_id, public.table_area(table_name), 'read'));

-- stored files
create policy "documents area read" on storage.objects as restrictive for select
  using (bucket_id <> 'documents' or public.area_ok(((storage.foldername(name))[1])::uuid, 'documents', 'read'));
create policy "documents area insert" on storage.objects as restrictive for insert
  with check (bucket_id <> 'documents' or public.area_ok(((storage.foldername(name))[1])::uuid, 'documents', 'write'));
create policy "documents area delete" on storage.objects as restrictive for delete
  using (bucket_id <> 'documents' or public.area_ok(((storage.foldername(name))[1])::uuid, 'documents', 'write'));

-- ───────────────────────── members & invitations ─────────────────────────
-- Owners stay owners: their membership can't be changed or removed (except when the workspace or account is deleted).
create or replace function public.owner_membership_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if auth.uid() is null then return coalesce(new, old); end if;
  if exists (select 1 from workspaces w where w.id = old.workspace_id and w.owner_id = old.user_id) then
    if tg_op = 'DELETE' or new.role <> 'owner' or new.user_id <> old.user_id or new.workspace_id <> old.workspace_id then
      raise exception 'the owner''s membership can''t be changed';
    end if;
  elsif tg_op = 'UPDATE' and new.role = 'owner' then
    raise exception 'there is only one owner per workspace';
  end if;
  return coalesce(new, old);
end $$;
create trigger workspace_members_owner_guard before update or delete on public.workspace_members for each row execute function public.owner_membership_guard();

-- members may leave a workspace themselves
create policy "member leaves" on public.workspace_members for delete using (user_id = auth.uid() and role <> 'owner');

create table public.workspace_invites (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references public.workspaces(id) on delete cascade,
  email text not null check (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' and char_length(email) <= 320),
  role public.member_role not null default 'editor' check (role in ('editor', 'viewer')),
  access jsonb not null default '{}' check (public.valid_access(access)),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),   -- SHA-256 of the link token; the token itself is never stored
  invited_by uuid default auth.uid() references auth.users(id) on delete set null,
  expires_at timestamptz not null default now() + interval '14 days',
  accepted_at timestamptz,
  accepted_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index on public.workspace_invites (workspace_id);
alter table public.workspace_invites enable row level security;
create policy "owner manages invites" on public.workspace_invites for all
  using (exists (select 1 from public.workspaces w where w.id = workspace_id and w.owner_id = auth.uid()))
  with check (exists (select 1 from public.workspaces w where w.id = workspace_id and w.owner_id = auth.uid() and w.kind <> 'personal'));
revoke all on public.workspace_invites from anon, authenticated;
grant select, insert, delete on public.workspace_invites to authenticated;
grant all on public.workspace_invites to service_role;

-- Accept an invitation link. Only the invited e-mail address can accept it, once, before it expires.
create or replace function public.accept_invite(token text) returns uuid
language plpgsql security definer set search_path = public as $$
declare inv workspace_invites; me text;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  select * into inv from workspace_invites where token_hash = encode(sha256(convert_to(token, 'UTF8')), 'hex') for update;
  if not found then raise exception 'invitation not found'; end if;
  if inv.accepted_at is not null then
    if inv.accepted_by = auth.uid() then return inv.workspace_id; end if;
    raise exception 'invitation already used';
  end if;
  if inv.expires_at < now() then raise exception 'invitation expired'; end if;
  select lower(email) into me from auth.users where id = auth.uid();
  if me is distinct from inv.email then raise exception 'this invitation is for another e-mail address'; end if;
  insert into workspace_members (workspace_id, user_id, role, access) values (inv.workspace_id, auth.uid(), inv.role, inv.access)
    on conflict (workspace_id, user_id) do nothing;
  update workspace_invites set accepted_at = now(), accepted_by = auth.uid() where id = inv.id;
  return inv.workspace_id;
end $$;
revoke all on function public.accept_invite(text) from public, anon;
grant execute on function public.accept_invite(text) to authenticated;

-- Who is in a workspace (names and e-mails are otherwise private to each profile). Members only.
create or replace function public.workspace_people(ws uuid)
returns table (user_id uuid, role public.member_role, access jsonb, display_name text, email text, joined_at timestamptz)
language sql stable security definer set search_path = public as $$
  select m.user_id, m.role, m.access, p.display_name, u.email::text, m.created_at
  from workspace_members m join auth.users u on u.id = m.user_id left join profiles p on p.id = m.user_id
  where m.workspace_id = ws and public.is_member(ws)
  order by (m.role = 'owner') desc, m.created_at;
$$;
revoke all on function public.workspace_people(uuid) from public, anon;
grant execute on function public.workspace_people(uuid) to authenticated;

grant select, insert, update, delete on public.deals, public.crm_activities, public.kpi_targets to authenticated;
grant all on public.deals, public.crm_activities, public.kpi_targets to service_role;

-- Phase 2 · increment 9: experience and security
-- Morning and evening reviews, scheduled backups into a private bucket, and optional MFA enforced in the database.
-- Run once in the Supabase SQL editor after 20261210000011_business.sql. Safe to run again.

-- ───────────────────────── MFA ─────────────────────────
-- A user who has a verified second factor must be signed in with it (aal2) to read or change any data.
-- Users without a verified factor are not affected. Enforced as restrictive policies, so it can only take rights away.
create or replace function public.mfa_ok() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce(auth.jwt() ->> 'aal', 'aal1') = 'aal2'
      or not exists (select 1 from auth.mfa_factors f where f.user_id = auth.uid() and f.status::text = 'verified');
$$;
revoke all on function public.mfa_ok() from public, anon;
grant execute on function public.mfa_ok() to authenticated, service_role;

-- ───────────────────────── reviews ─────────────────────────
create table if not exists public.daily_reviews (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  day date not null,
  kind text not null check (kind in ('morning', 'evening')),
  priorities uuid[] not null default '{}' check (cardinality(priorities) <= 3),   -- task ids, the day's top three
  intention text check (char_length(intention) <= 500),
  mood smallint check (mood between 1 and 5),
  energy smallint check (energy between 1 and 5),
  wins text check (char_length(wins) <= 2000),
  lessons text check (char_length(lessons) <= 2000),
  notes text check (char_length(notes) <= 4000),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, day, kind)
);
create index if not exists daily_reviews_user_day on public.daily_reviews (user_id, day desc);
drop trigger if exists daily_reviews_touch on public.daily_reviews;
create trigger daily_reviews_touch before update on public.daily_reviews for each row execute function touch_updated_at();
alter table public.daily_reviews enable row level security;
drop policy if exists "own reviews" on public.daily_reviews;
create policy "own reviews" on public.daily_reviews for all using (user_id = auth.uid()) with check (user_id = auth.uid());
revoke all on public.daily_reviews from anon;
grant select, insert, update, delete on public.daily_reviews to authenticated;
grant all on public.daily_reviews to service_role;

-- ───────────────────────── backups ─────────────────────────
alter table public.profiles
  add column if not exists backup_frequency text not null default 'off' check (backup_frequency in ('off', 'weekly', 'monthly')),
  add column if not exists backup_keep smallint not null default 6 check (backup_keep between 1 and 24),
  add column if not exists last_backup_at timestamptz;

insert into storage.buckets (id, name, public, file_size_limit)
values ('backups', 'backups', false, 52428800)
on conflict (id) do nothing;

-- files live under backups/<user id>/…; only the user can see, add or delete them
drop policy if exists "own backups read" on storage.objects;
drop policy if exists "own backups add" on storage.objects;
drop policy if exists "own backups delete" on storage.objects;
create policy "own backups read" on storage.objects for select
  using (bucket_id = 'backups' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "own backups add" on storage.objects for insert
  with check (bucket_id = 'backups' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "own backups delete" on storage.objects for delete
  using (bucket_id = 'backups' and (storage.foldername(name))[1] = auth.uid()::text);

-- ───────────────────────── MFA on every table ─────────────────────────
-- (select …) makes Postgres evaluate it once per query instead of once per row.
do $$
declare t record;
begin
  for t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity loop
    execute format('drop policy if exists "mfa required" on public.%I', t.relname);
    execute format('create policy "mfa required" on public.%I as restrictive for all to authenticated using ((select public.mfa_ok())) with check ((select public.mfa_ok()))', t.relname);
  end loop;
end $$;
drop policy if exists "mfa required" on storage.objects;
create policy "mfa required" on storage.objects as restrictive for all to authenticated
  using ((select public.mfa_ok())) with check ((select public.mfa_ok()));

-- the co-member list runs with owner rights, so it checks MFA itself
create or replace function public.workspace_people(ws uuid)
returns table (user_id uuid, role public.member_role, access jsonb, display_name text, email text, joined_at timestamptz)
language sql stable security definer set search_path = public as $$
  select m.user_id, m.role, m.access, p.display_name, u.email::text, m.created_at
  from workspace_members m join auth.users u on u.id = m.user_id left join profiles p on p.id = m.user_id
  where m.workspace_id = ws and public.is_member(ws) and public.mfa_ok()
  order by (m.role = 'owner') desc, m.created_at;
$$;
