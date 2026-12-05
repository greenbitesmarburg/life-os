import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase/server';
import { AiError, aiConfigured, aiJson } from '@/lib/ai';
import { retrieve, searchConsent } from '../_shared';

export const runtime = 'nodejs';

const Body = z.object({
  question: z.string().trim().min(3).max(1000),
  lang: z.enum(['en', 'de']).default('en'),
  workspaceIds: z.array(z.string().uuid()).max(50).nullable().optional(),
  docId: z.string().uuid().nullable().optional(),
  /** the user switched AI on for this question (only the retrieved passages are sent, not whole documents) */
  useAi: z.boolean().default(false),
});

const AnswerSchema = z.object({
  found: z.boolean().catch(false),
  answer: z.string().min(1).max(3000),
  sources: z.array(z.number().int()).max(12).catch([]),
  confidence: z.number().min(0).max(1).catch(0.5),
});

const PASSAGES = 8;

/**
 * Questions about the user's documents. Always returns the most relevant passages (found by search, no AI).
 * With AI switched on and consent given, it also writes a short answer that may only use — and must cite — those passages.
 */
export async function POST(req: NextRequest) {
  const db = await supabaseServer();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  const { question, lang, workspaceIds, docId, useAi } = parsed.data;

  const consent = await searchConsent(db, user.id);
  let found;
  try {
    found = await retrieve(db, user.id, { q: question, workspaceIds, docId, limit: PASSAGES, smart: consent.smart, question: true });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Search failed';
    if (/match_document_chunks|document_chunks/.test(msg)) return NextResponse.json({ error: 'Run the SQL migration 20261207000008_doc_intelligence.sql first.', code: 'migration' }, { status: 501 });
    return NextResponse.json({ error: msg }, { status: 500 });
  }
  const passages = found.hits;
  const base = { passages, mode: found.mode, answer: null as string | null, sources: [] as number[], confidence: null as number | null, provider: 'search' };

  if (!useAi) return NextResponse.json({ ...base, warning: found.warning });
  if (!consent.ai) return NextResponse.json({ ...base, warning: 'AI consent is off (Settings → Privacy & AI) — here are the most relevant passages instead.' });
  if (!aiConfigured()) return NextResponse.json({ ...base, warning: 'No AI provider is configured on the server — here are the most relevant passages instead.' });
  if (!passages.length) return NextResponse.json({ ...base, answer: lang === 'de' ? 'Dazu habe ich in deinen Dokumenten nichts gefunden.' : 'I couldn’t find anything about this in your documents.', confidence: 0 });

  const language = lang === 'de' ? 'German (informal "du")' : 'English';
  const ctx = passages.map((p) => `[${p.chunk_id}] from "${p.title}"${p.document_date ? ` (${p.document_date})` : ''}:\n${p.content.slice(0, 1600)}`).join('\n\n---\n\n');
  try {
    const { data, provider, cached } = await aiJson(user.id, 'doc_qa',
      `Answer the question using ONLY the numbered passages from the user's own documents below. Answer in ${language}, in at most ~120 words, plainly.
Quote amounts, dates and periods exactly as written. If the passages don't contain the answer, set "found" to false and say briefly that the documents don't say — never guess or use outside knowledge about the companies.
"sources": the numbers in [brackets] of the passages your answer uses.
Return JSON {"found": boolean, "answer": string, "sources": number[], "confidence": number 0..1}.

PASSAGES:
${ctx}

QUESTION: ${question}`,
      AnswerSchema, { cacheTtlSeconds: 3600, maxTokens: 900, timeoutMs: 30000 });
    // grounding: only passages that were actually given can be cited
    const ids = new Set(passages.map((p) => p.chunk_id));
    const sources = data.sources.filter((s) => ids.has(s));
    return NextResponse.json({
      ...base, answer: data.answer, sources, provider, cached,
      confidence: data.found ? (sources.length ? data.confidence : Math.min(data.confidence, 0.4)) : 0,
      warning: found.warning,
    });
  } catch (e) {
    const msg = e instanceof AiError ? e.message : 'AI request failed';
    return NextResponse.json({ ...base, warning: `${msg} — here are the most relevant passages instead.` });
  }
}
