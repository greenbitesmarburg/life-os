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
