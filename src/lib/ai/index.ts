import 'server-only';
import type { z } from 'zod';
import { supabaseAdmin } from '@/lib/supabase/server';
import { configuredProviders, providers, type ProviderId } from './providers';
import { runLayer, type LayerRequest, type LayerResult, type LayerStore } from './layer';

export { AiError } from './providers';

/** Requests per user per day across all providers (AI_USER_DAILY_LIMIT, default 60). */
export const userDailyLimit = () => { const n = Number(process.env.AI_USER_DAILY_LIMIT); return Number.isFinite(n) && n > 0 ? n : 60; };

export function aiConfigured(): boolean { return configuredProviders().length > 0; }
export function aiSummary() {
  return providers().map((p) => ({ id: p.id, label: p.label, model: p.model, configured: p.configured, dailyLimit: p.dailyLimit, external: p.external }));
}
/** Human-readable list of providers that receive data, for the consent dialog. */
export function aiProviderNames(): string {
  const c = configuredProviders();
  return c.length ? c.map((p) => `${p.label} (${p.model})`).join(', ') : 'none configured';
}

// best-effort burst protection per server instance; the daily limits are enforced in the database
const recent = new Map<string, number[]>();
function perMinute(userId: string, max = 12) {
  const now = Date.now();
  const list = (recent.get(userId) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= max) return false;
  list.push(now); recent.set(userId, list);
  return true;
}

/** Store backed by Supabase (service role). Without a service key, AI still works but isn't cached or metered. */
function store(userId: string, feature: string): LayerStore {
  let admin: ReturnType<typeof supabaseAdmin> | null = null;
  try { admin = supabaseAdmin(); } catch { admin = null; }
  const today = new Date().toISOString().slice(0, 10);
  return {
    async getCache(key) {
      if (!admin) return null;
      const { data } = await admin.from('ai_cache').select('provider, value, expires_at').eq('key', key).maybeSingle();
      return data && new Date(data.expires_at) > new Date() ? { provider: data.provider, value: data.value } : null;
    },
    async setCache(key, provider, value, ttl) {
      if (!admin) return;
      await admin.from('ai_cache').upsert({ key, user_id: userId, provider, value, expires_at: new Date(Date.now() + ttl * 1000).toISOString() });
    },
    async track(provider, ok, cached, inTok, outTok) {
      if (!admin) return;
      await admin.rpc('ai_track', { p_user: userId, p_provider: provider, p_feature: feature, p_ok: ok, p_cached: cached, p_in: inTok, p_out: outTok });
    },
    async userRequestsToday() {
      if (!admin) return 0;
      // embedding requests (smart search) have their own budget, see ./embed.ts
      const { data } = await admin.from('ai_usage').select('requests').eq('user_id', userId).eq('day', today).not('feature', 'like', 'embed%');
      return (data ?? []).reduce((s, r) => s + r.requests, 0);
    },
    async providerRequestsToday(id: ProviderId) {
      if (!admin) return 0;
      const { data } = await admin.from('ai_usage').select('requests').eq('provider', id).eq('day', today).limit(10000);
      return (data ?? []).reduce((s, r) => s + r.requests, 0);
    },
  };
}

/** Run one AI request through the layer. Only call this after checking the user's AI consent. */
export function ai<T = string>(userId: string, req: LayerRequest<T>): Promise<LayerResult<T>> {
  return runLayer(userId, req, { providers: configuredProviders(), store: store(userId, req.feature), userDailyLimit: userDailyLimit(), perMinute: () => perMinute(userId) });
}

/** Convenience for JSON responses validated by a zod schema. */
export function aiJson<T>(userId: string, feature: string, prompt: string, schema: z.ZodType<T>, opts: Omit<LayerRequest<T>, 'feature' | 'prompt' | 'schema'> = {}) {
  return ai<T>(userId, { feature, prompt, schema, ...opts });
}
