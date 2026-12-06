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
