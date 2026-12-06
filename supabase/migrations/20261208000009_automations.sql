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
