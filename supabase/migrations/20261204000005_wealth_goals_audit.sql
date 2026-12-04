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
