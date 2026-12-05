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
