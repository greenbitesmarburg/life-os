import 'server-only';
import { supabaseAdmin } from '@/lib/supabase/server';
import { AiError } from './errors';

/**
 * Text embeddings for meaning-based document search ("smart search"). Optional — keyword search works without it.
 *
 *   EMBEDDING_PROVIDER   gemini | ollama | none   (default: gemini when GEMINI_API_KEY is set, else ollama when OLLAMA_URL is set)
 *   EMBEDDING_MODEL      default gemini-embedding-001 (Gemini) / nomic-embed-text (Ollama). Must produce 768-dimensional vectors
 *                        (Gemini is asked for 768 dimensions; nomic-embed-text is 768 natively).
 *   EMBEDDING_DAILY_LIMIT  embedding requests per user per day (default 300; one request embeds up to 32 text pieces)
 *
 * Embedding requests are metered under the provider "<id>-embed" and the feature "embed_*", so they don't use up
 * the daily budgets of the chat/analysis models.
 */
export const EMBED_DIM = 768;
export type EmbedTask = 'document' | 'query';

export interface EmbedConfig { provider: 'gemini' | 'ollama'; model: string; id: string; external: boolean }

export function embedConfig(): EmbedConfig | null {
  const wanted = (process.env.EMBEDDING_PROVIDER || '').trim().toLowerCase();
  if (wanted === 'none') return null;
  const provider = wanted === 'gemini' || wanted === 'ollama' ? wanted : process.env.GEMINI_API_KEY ? 'gemini' : process.env.OLLAMA_URL ? 'ollama' : null;
  if (provider === 'gemini' && !process.env.GEMINI_API_KEY) return null;
  if (provider === 'ollama' && !process.env.OLLAMA_URL) return null;
  if (!provider) return null;
  const model = process.env.EMBEDDING_MODEL || (provider === 'gemini' ? 'gemini-embedding-001' : 'nomic-embed-text');
  return { provider, model, id: `${provider}:${model}`, external: provider === 'gemini' };
}

export const embedDailyLimit = () => { const n = Number(process.env.EMBEDDING_DAILY_LIMIT); return Number.isFinite(n) && n > 0 ? n : 300; };

async function post(url: string, body: unknown, headers: Record<string, string>, timeoutMs: number) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: 'POST', signal: ctrl.signal, headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    if (res.status === 429) throw new AiError('The embedding quota is used up for now', 'quota');
    if (!res.ok) throw new AiError(`Embedding request failed (${res.status})`, 'upstream');
    return (await res.json()) as unknown;
  } catch (e) {
    if (e instanceof AiError) throw e;
    throw new AiError(e instanceof Error && e.name === 'AbortError' ? 'Embedding request timed out' : 'Embedding request failed', 'upstream');
  } finally { clearTimeout(timer); }
}

async function callProvider(c: EmbedConfig, texts: string[], task: EmbedTask): Promise<number[][]> {
  if (c.provider === 'gemini') {
    const body = await post(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(c.model)}:batchEmbedContents`, {
      requests: texts.map((text) => ({
        model: `models/${c.model}`, content: { parts: [{ text }] },
        taskType: task === 'query' ? 'RETRIEVAL_QUERY' : 'RETRIEVAL_DOCUMENT', outputDimensionality: EMBED_DIM,
      })),
    }, { 'x-goog-api-key': process.env.GEMINI_API_KEY! }, 30000) as { embeddings?: { values?: number[] }[] };
    return (body.embeddings ?? []).map((e) => e.values ?? []);
  }
  // nomic-embed-text expects task prefixes; other Ollama models ignore them harmlessly
  const prefix = /nomic/i.test(c.model) ? (task === 'query' ? 'search_query: ' : 'search_document: ') : '';
  const body = await post(`${process.env.OLLAMA_URL!.replace(/\/$/, '')}/api/embed`, { model: c.model, input: texts.map((t) => prefix + t) },
    process.env.OLLAMA_API_KEY ? { authorization: `Bearer ${process.env.OLLAMA_API_KEY}` } : {}, 60000) as { embeddings?: number[][] };
  return body.embeddings ?? [];
}

/** Unit length, so cosine distance behaves the same for every model (Gemini's reduced-size vectors aren't normalised). */
function normalise(v: number[]): number[] {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return n > 0 ? v.map((x) => x / n) : v;
}

export const toPgVector = (v: number[]) => `[${v.map((x) => (Number.isFinite(x) ? +x.toFixed(7) : 0)).join(',')}]`;

/** Embed up to 32 texts in one request, metered per user. Only call after checking the user's smart-search consent. */
export async function embed(userId: string, texts: string[], task: EmbedTask): Promise<{ vectors: number[][]; model: string }> {
  const c = embedConfig();
  if (!c) throw new AiError('No embedding provider is configured', 'not_configured');
  if (!texts.length) return { vectors: [], model: c.id };
  if (texts.length > 32) throw new AiError('Too many texts in one embedding request', 'invalid');
  let admin: ReturnType<typeof supabaseAdmin> | null = null;
  try { admin = supabaseAdmin(); } catch { admin = null; }
  const providerKey = `${c.provider}-embed`, feature = `embed_${task}`;
  if (admin) {
    const { data } = await admin.from('ai_usage').select('requests, failures').eq('user_id', userId).eq('day', new Date().toISOString().slice(0, 10)).eq('provider', providerKey);
    const used = (data ?? []).reduce((s, r) => s + r.requests + r.failures, 0);
    if (used >= embedDailyLimit()) throw new AiError(`Your daily smart-search limit (${embedDailyLimit()} requests) is reached. Keyword search still works.`, 'limit');
  }
  const track = (ok: boolean) => admin?.rpc('ai_track', { p_user: userId, p_provider: providerKey, p_feature: feature, p_ok: ok, p_cached: false, p_in: ok ? texts.reduce((s, t) => s + Math.ceil(t.length / 4), 0) : 0, p_out: 0 });
  try {
    const vectors = await callProvider(c, texts.map((t) => t.slice(0, 8000)), task);
    if (vectors.length !== texts.length || vectors.some((v) => v.length !== EMBED_DIM)) {
      throw new AiError(`The embedding model must return ${EMBED_DIM} dimensions (check EMBEDDING_MODEL)`, 'invalid');
    }
    await track(true);
    return { vectors: vectors.map(normalise), model: c.id };
  } catch (e) {
    await track(false);
    throw e;
  }
}
