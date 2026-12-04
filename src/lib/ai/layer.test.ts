import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { runLayer, parseJson, type LayerProvider, type LayerStore } from './layer';
import { AiError } from './errors';

function memStore(opts: { userToday?: number; providerToday?: Record<string, number> } = {}) {
  const cache = new Map<string, { provider: string; value: unknown }>();
  const tracked: [string, boolean, boolean][] = [];
  const store: LayerStore = {
    getCache: async (k) => cache.get(k) ?? null,
    setCache: async (k, provider, value) => { cache.set(k, { provider, value }); },
    track: async (p, ok, cached) => { tracked.push([p, ok, cached]); },
    userRequestsToday: async () => opts.userToday ?? 0,
    providerRequestsToday: async (id) => opts.providerToday?.[id] ?? 0,
  };
  return { store, tracked, cache };
}
const ok = (id: LayerProvider['id'], text: string): LayerProvider => ({ id, dailyLimit: 100, call: async () => ({ text, inputTokens: 10, outputTokens: 5 }) });
const fail = (id: LayerProvider['id'], code: 'quota' | 'upstream' = 'quota'): LayerProvider => ({ id, dailyLimit: 100, call: async () => { throw new AiError(`${id} down`, code); } });
const Schema = z.object({ answer: z.string() });

describe('AI layer', () => {
  it('falls back to the next provider and records both attempts', async () => {
    const { store, tracked } = memStore();
    const r = await runLayer('u', { feature: 'qa', prompt: 'hi', schema: Schema }, { providers: [fail('gemini'), ok('groq', '```json\n{"answer":"42"}\n```')], store, userDailyLimit: 10 });
    expect(r).toMatchObject({ data: { answer: '42' }, provider: 'groq', cached: false });
    expect(tracked).toEqual([['gemini', false, false], ['groq', true, false]]);
  });
  it('rejects output that fails validation and tries the next provider', async () => {
    const { store } = memStore();
    const r = await runLayer('u', { feature: 'qa', prompt: 'hi', schema: Schema }, { providers: [ok('gemini', '{"nope":1}'), ok('ollama', '{"answer":"ok"}')], store, userDailyLimit: 10 });
    expect(r.provider).toBe('ollama');
    expect(r.attempts[0].error).toMatch(/validation/);
  });
  it('serves repeated requests from the per-user cache', async () => {
    const { store, tracked } = memStore();
    let calls = 0;
    const p: LayerProvider = { id: 'gemini', dailyLimit: 100, call: async () => { calls++; return { text: '{"answer":"x"}', inputTokens: 1, outputTokens: 1 }; } };
    const deps = { providers: [p], store, userDailyLimit: 10 };
    await runLayer('u', { feature: 'qa', prompt: 'same', schema: Schema, cacheTtlSeconds: 60 }, deps);
    const second = await runLayer('u', { feature: 'qa', prompt: 'same', schema: Schema, cacheTtlSeconds: 60 }, deps);
    const otherUser = await runLayer('v', { feature: 'qa', prompt: 'same', schema: Schema, cacheTtlSeconds: 60 }, deps);
    expect(second.cached).toBe(true);
    expect(otherUser.cached).toBe(false);
    expect(calls).toBe(2);
    expect(tracked.filter((t) => t[2])).toHaveLength(1);
  });
  it('enforces the per-user daily limit and provider budgets', async () => {
    await expect(runLayer('u', { feature: 'qa', prompt: 'x' }, { providers: [ok('gemini', 'hi')], store: memStore({ userToday: 10 }).store, userDailyLimit: 10 })).rejects.toMatchObject({ code: 'limit' });
    const r = await runLayer('u', { feature: 'qa', prompt: 'x' }, { providers: [ok('gemini', 'a'), ok('groq', 'b')], store: memStore({ providerToday: { gemini: 100 } }).store, userDailyLimit: 10 });
    expect(r).toMatchObject({ data: 'b', provider: 'groq' });
    await expect(runLayer('u', { feature: 'qa', prompt: 'x' }, { providers: [fail('gemini'), fail('groq')], store: memStore().store, userDailyLimit: 10 })).rejects.toMatchObject({ code: 'quota' });
    await expect(runLayer('u', { feature: 'qa', prompt: 'x' }, { providers: [], store: memStore().store, userDailyLimit: 10 })).rejects.toMatchObject({ code: 'not_configured' });
    await expect(runLayer('u', { feature: 'qa', prompt: 'x' }, { providers: [ok('gemini', 'a')], store: memStore().store, userDailyLimit: 10, perMinute: () => false })).rejects.toMatchObject({ code: 'limit' });
  });
  it('parses JSON wrapped in prose or fences', () => {
    expect(parseJson('Sure! {"a":1} hope that helps')).toEqual({ a: 1 });
    expect(() => parseJson('no json here')).toThrow(AiError);
  });
});
