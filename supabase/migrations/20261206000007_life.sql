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
