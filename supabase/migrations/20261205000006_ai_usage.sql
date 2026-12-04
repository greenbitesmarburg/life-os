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
