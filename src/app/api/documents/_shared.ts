import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { embed, embedConfig, toPgVector } from '@/lib/ai/embed';
import { AiError } from '@/lib/ai/errors';
import { looksLikeQuestion, type ChunkHit } from '@/lib/domain/doc-intel';

export async function searchConsent(db: SupabaseClient, userId: string) {
  const { data } = await db.from('profiles').select('ai_consent, ai_search_consent_at').eq('id', userId).single();
  return { ai: Boolean(data?.ai_consent), smart: Boolean(data?.ai_consent && data?.ai_search_consent_at) };
}

/**
 * Hybrid retrieval: keyword ranking for everyone; meaning-based ranking added when the user enabled smart search and an
 * embedding provider is configured. Runs the database function as the user, so row-level security limits the results.
 */
export async function retrieve(db: SupabaseClient, userId: string, opts: { q: string; workspaceIds?: string[] | null; docId?: string | null; limit: number; smart: boolean; question?: boolean }) {
  let warning: string | null = null;
  let vector: string | null = null, model: string | null = null;
  const cfg = embedConfig();
  if (opts.smart && cfg) {
    try {
      const r = await embed(userId, [opts.q], 'query');
      vector = toPgVector(r.vectors[0]); model = r.model;
    } catch (e) {
      warning = `${e instanceof AiError ? e.message : 'Smart search failed'} — showing keyword results.`;
    }
  }
  const question = opts.question ?? looksLikeQuestion(opts.q);
  const call = (anyWord: boolean) => db.rpc('match_document_chunks', {
    q: opts.q, q_embedding: vector, q_model: model, ws: opts.workspaceIds?.length ? opts.workspaceIds : null,
    match_count: opts.limit, doc: opts.docId ?? null, any_word: anyWord,
  });
  let { data, error } = await call(question);
  // strict keyword match found nothing → retry matching any of the words
  if (!error && !question && !(data ?? []).length) ({ data, error } = await call(true));
  if (error) throw new Error(error.message);
  return { hits: (data ?? []) as ChunkHit[], mode: vector ? 'hybrid' as const : 'keyword' as const, warning };
}

export function errorStatus(e: unknown) {
  const code = e instanceof AiError ? e.code : null;
  return code === 'limit' || code === 'quota' ? 429 : code === 'not_configured' ? 503 : 502;
}
