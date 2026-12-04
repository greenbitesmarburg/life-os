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
