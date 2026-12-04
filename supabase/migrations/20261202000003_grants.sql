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
