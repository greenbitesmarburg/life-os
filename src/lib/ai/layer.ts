/**
 * Provider-independent AI layer: cache → limits → providers in order with fallback → validation → metering.
 * Pure orchestration with injected dependencies, so it is unit-tested without network or database.
 */
import { z } from 'zod';
import type { AiCall, AiRaw, ProviderId } from './providers';
import { AiError } from './errors';

export interface LayerProvider { id: ProviderId; dailyLimit: number; call(c: AiCall): Promise<AiRaw> }
export interface LayerStore {
  getCache(key: string): Promise<{ provider: string; value: unknown } | null>;
  setCache(key: string, provider: string, value: unknown, ttlSeconds: number): Promise<void>;
  track(provider: string, ok: boolean, cached: boolean, inTok: number, outTok: number): Promise<void>;
  userRequestsToday(): Promise<number>;
  providerRequestsToday(id: ProviderId): Promise<number>;
}
export interface LayerRequest<T> {
  feature: string;
  system?: string;
  prompt: string;
  schema?: z.ZodType<T>;          // JSON mode when given
  cacheTtlSeconds?: number;       // 0 = no cache
  timeoutMs?: number;
  maxTokens?: number;
}
export interface Attempt { provider: ProviderId; error: string; code: AiError['code'] | 'budget' }
export interface LayerResult<T> { data: T; provider: ProviderId; cached: boolean; attempts: Attempt[] }

export async function cacheKey(userId: string, r: { feature: string; system?: string; prompt: string; json: boolean }): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify([userId, r.feature, r.system ?? '', r.prompt, r.json]));
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Strips ```json fences and parses; throws AiError('invalid') on anything that isn't valid JSON. */
export function parseJson(raw: string): unknown {
  const s = raw.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '');
  try { return JSON.parse(s); } catch {
    const m = s.match(/\{[\s\S]*\}/);
    if (m) { try { return JSON.parse(m[0]); } catch { /* fall through */ } }
    throw new AiError('AI returned malformed JSON', 'invalid');
  }
}

export async function runLayer<T = string>(userId: string, req: LayerRequest<T>, deps: { providers: LayerProvider[]; store: LayerStore; userDailyLimit: number; perMinute?: () => boolean }): Promise<LayerResult<T>> {
  const json = Boolean(req.schema);
  if (!deps.providers.length) throw new AiError('No AI provider is configured', 'not_configured');
  const key = req.cacheTtlSeconds ? await cacheKey(userId, { feature: req.feature, system: req.system, prompt: req.prompt, json }) : null;
  if (key) {
    const hit = await deps.store.getCache(key).catch(() => null);
    if (hit) {
      const ok = req.schema ? req.schema.safeParse(hit.value) : { success: true as const, data: hit.value as T };
      if (ok.success) {
        await deps.store.track(hit.provider, true, true, 0, 0).catch(() => undefined);
        return { data: ok.data as T, provider: hit.provider as ProviderId, cached: true, attempts: [] };
      }
    }
  }
  if (deps.perMinute && !deps.perMinute()) throw new AiError('Too many AI requests in a short time — wait a minute.', 'limit');
  if ((await deps.store.userRequestsToday().catch(() => 0)) >= deps.userDailyLimit) {
    throw new AiError(`Your daily AI limit (${deps.userDailyLimit} requests) is reached. It resets at midnight; built-in rules still work.`, 'limit');
  }

  const attempts: Attempt[] = [];
  for (const p of deps.providers) {
    if ((await deps.store.providerRequestsToday(p.id).catch(() => 0)) >= p.dailyLimit) { attempts.push({ provider: p.id, error: 'daily budget used', code: 'budget' }); continue; }
    try {
      const raw = await p.call({ system: req.system, prompt: req.prompt, json, timeoutMs: req.timeoutMs ?? 30000, maxTokens: req.maxTokens });
      let data: T;
      if (req.schema) {
        const out = req.schema.safeParse(parseJson(raw.text));
        if (!out.success) throw new AiError('AI output did not pass validation', 'invalid');
        data = out.data;
      } else data = raw.text.trim() as T;
      await deps.store.track(p.id, true, false, raw.inputTokens, raw.outputTokens).catch(() => undefined);
      if (key) await deps.store.setCache(key, p.id, data, req.cacheTtlSeconds!).catch(() => undefined);
      return { data, provider: p.id, cached: false, attempts };
    } catch (e) {
      const err = e instanceof AiError ? e : new AiError('AI request failed', 'upstream');
      attempts.push({ provider: p.id, error: err.message, code: err.code });
      await deps.store.track(p.id, false, false, 0, 0).catch(() => undefined);
    }
  }
  const quota = attempts.every((a) => a.code === 'quota' || a.code === 'budget');
  throw new AiError(quota ? 'The free AI quota is used up for today.' : `AI unavailable (${attempts.map((a) => `${a.provider}: ${a.error}`).join('; ')})`, quota ? 'quota' : 'upstream');
}
