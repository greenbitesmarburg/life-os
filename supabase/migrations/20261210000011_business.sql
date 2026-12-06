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
