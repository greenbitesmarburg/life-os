import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase/server';
import { AiError, aiConfigured, aiJson } from '@/lib/ai';

export const runtime = 'nodejs';

/**
 * AI part of the assistant. Briefings and common questions are answered in the browser from the user's own
 * records (no AI). This route is only used for free-form questions and briefing wording, and only when the user
 * has given both the general AI consent and the separate assistant consent. The context is built in the browser
 * from data the user can already read (RLS); it is size-limited here and never stored except in the 30-day
 * per-user AI cache.
 */
const Body = z.object({
  mode: z.enum(['ask', 'narrate']),
  lang: z.enum(['en', 'de']).default('en'),
  question: z.string().trim().min(1).max(1000).optional(),
  context: z.record(z.string(), z.unknown()),
  history: z.array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(2000) })).max(6).default([]),
});

const Action = z.object({
  type: z.enum(['task', 'event', 'expense', 'income']),
  title: z.string().min(1).max(200),
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().default(null),
  time: z.string().regex(/^\d{2}:\d{2}$/).nullable().default(null),
  amount: z.number().positive().max(10_000_000).nullable().default(null),
  counterparty: z.string().max(120).nullable().default(null),
  workspace_id: z.string().nullable().default(null),
});
const AskSchema = z.object({
  answer: z.string().min(1).max(4000),
  sources: z.array(z.string()).max(30).default([]),
  actions: z.array(Action).max(8).default([]),
  confidence: z.number().min(0).max(1).default(0.5),
});
const NarrateSchema = z.object({ summary: z.string().min(1).max(1500) });

const MAX_CONTEXT = 60_000;

/** Every id that appears in the context — answers may only cite these. */
function contextIds(v: unknown, out = new Set<string>()): Set<string> {
  if (Array.isArray(v)) v.forEach((x) => contextIds(x, out));
  else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) { if (k === 'id' && typeof x === 'string') out.add(x); else contextIds(x, out); }
  return out;
}

export async function POST(req: NextRequest) {
  const db = await supabaseServer();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  const { mode, lang, question, context, history } = parsed.data;

  const { data: profile } = await db.from('profiles').select('ai_consent, ai_assistant_consent_at').eq('id', user.id).single();
  if (!profile?.ai_consent || !profile?.ai_assistant_consent_at) return NextResponse.json({ error: 'The assistant needs your consent to use AI (Settings → Privacy & AI).', code: 'consent' }, { status: 403 });
  if (!aiConfigured()) return NextResponse.json({ error: 'No AI provider is configured on the server.', code: 'not_configured' }, { status: 503 });

  const ctx = JSON.stringify(context);
  if (ctx.length > MAX_CONTEXT) return NextResponse.json({ error: 'Too much data for one question — narrow the workspace selection.', code: 'too_large' }, { status: 413 });
  const language = lang === 'de' ? 'German (informal "du")' : 'English';

  try {
    if (mode === 'narrate') {
      const { data, provider, cached } = await aiJson(user.id, 'briefing',
        `Write a short, friendly ${language} summary (2–4 sentences) of this briefing for the user. Mention only facts from the data; prioritise overdue items, money risks and deadlines. No greeting, no lists, no advice beyond the data.
Return JSON {"summary": string}.
BRIEFING DATA:
${ctx}`,
        NarrateSchema, { cacheTtlSeconds: 6 * 3600, maxTokens: 600, timeoutMs: 20000 });
      return NextResponse.json({ summary: data.summary, provider, cached });
    }

    if (!question) return NextResponse.json({ error: 'Ask a question' }, { status: 400 });
    const ids = contextIds(context);
    const { data, provider, cached } = await aiJson(user.id, 'assistant',
      `You are the personal assistant inside "Life OS", a private organiser for tasks, calendar, finances and contracts.
Answer the user's question in ${language} using ONLY the JSON data below (their own records). If the data does not contain the answer, say so plainly — never invent records, amounts or dates. Amounts are EUR. Keep answers short (max ~120 words); use plain sentences, simple "- " lists allowed.
"sources": ids of the records your answer is based on (only ids that appear in the data).
"actions": only if the user explicitly asks you to create/add/remind/schedule something, propose records (type task|event|expense|income, title, date YYYY-MM-DD, time HH:MM, amount, counterparty, workspace_id from the data). They are shown to the user for confirmation and are never saved automatically. Otherwise return [].
"confidence": 0..1, how sure you are that the data answers the question.
Return JSON {"answer": string, "sources": string[], "actions": [], "confidence": number}.

DATA:
${ctx}

${history.length ? `EARLIER IN THIS CONVERSATION:\n${history.map((h) => `${h.role}: ${h.text}`).join('\n')}\n\n` : ''}QUESTION: ${question}`,
      AskSchema, { cacheTtlSeconds: 1800, maxTokens: 1200, timeoutMs: 30000 });

    // grounding: drop cited ids that are not in the user's data, and workspaces the user doesn't have
    const wsIds = new Set(((context.workspaces as { id?: string }[] | undefined) ?? []).map((w) => w.id).filter(Boolean) as string[]);
    return NextResponse.json({
      answer: data.answer,
      sources: data.sources.filter((s) => ids.has(s)),
      actions: data.actions.map((a) => ({ ...a, workspace_id: a.workspace_id && wsIds.has(a.workspace_id) ? a.workspace_id : null })),
      confidence: data.confidence, provider, cached,
    });
  } catch (e) {
    const err = e instanceof AiError ? e : null;
    return NextResponse.json({ error: err?.message ?? 'AI request failed', code: err?.code ?? 'upstream' }, { status: err?.code === 'limit' || err?.code === 'quota' ? 429 : 502 });
  }
}
