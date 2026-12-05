import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase/server';
import { AiError, aiConfigured, aiJson, aiProviderNames, aiSummary, userDailyLimit } from '@/lib/ai';
import { CompareSchema, DocumentSchema, ExplanationSchema, InboxSchema, InvoiceSchema, TranslationSchema } from '@/lib/ai/schemas';
import { compareFacts, explainRules, keyFacts } from '@/lib/domain/doc-intel';
import { parseInvoiceText } from '@/lib/domain/invoice-parser';
import { analyzeDocumentRules } from '@/lib/domain/document-rules';
import { classifyText } from '@/lib/domain/classify';
import { iso } from '@/lib/domain/dates';

export const runtime = 'nodejs';

const Body = z.object({
  mode: z.enum(['invoice', 'document', 'translate', 'inbox', 'explain', 'compare']),
  text: z.string().min(1).max(60000),
  /** compare: the newer version's text (`text` is the older one) */
  textB: z.string().min(1).max(60000).optional(),
  /** explain / compare: language of the answer */
  lang: z.enum(['en', 'de']).default('en'),
  /** the client confirms the user agreed to send this content to the external AI */
  useAi: z.boolean().default(false),
  target: z.enum(['en', 'de']).optional(),
  workspaceId: z.string().uuid().nullable().optional(),
});

export async function GET() {
  const db = await supabaseServer();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const [{ data: profile }, { data: usage }] = await Promise.all([
    db.from('profiles').select('ai_consent').eq('id', user.id).single(),
    db.from('ai_usage').select('provider, feature, requests, failures, cached, input_tokens, output_tokens').eq('day', new Date().toISOString().slice(0, 10)),
  ]);
  return NextResponse.json({
    configured: aiConfigured(), model: aiConfigured() ? aiProviderNames() : null, consent: Boolean(profile?.ai_consent),
    providers: aiSummary(), userDailyLimit: userDailyLimit(), usageToday: usage ?? [],
  });
}

export async function POST(req: NextRequest) {
  const db = await supabaseServer();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  const { mode, text, textB, useAi, target, lang } = parsed.data;
  if (mode === 'compare' && !textB) return NextResponse.json({ error: 'Two texts are needed to compare' }, { status: 400 });

  const { data: profile } = await db.from('profiles').select('ai_consent').eq('id', user.id).single();
  const consent = Boolean(profile?.ai_consent);
  const canUseAi = useAi && consent && aiConfigured();
  const today = iso(new Date());
  let warning: string | null = null;
  if (useAi && !consent) warning = 'AI consent is off (Settings → Privacy & AI). Built-in rules were used.';
  else if (useAi && !aiConfigured()) warning = 'No AI provider is configured on the server. Built-in rules were used.';

  const fallback = async () => {
    switch (mode) {
      case 'invoice': return parseInvoiceText(text);
      case 'document': return analyzeDocumentRules(text);
      case 'translate': return null;
      case 'explain': return explainRules(text, lang);
      case 'compare': return { summary: null, changes: compareFacts(keyFacts(text), keyFacts(textB!)).filter((c) => c.changed).map((c) => ({ topic: c.label, before: c.before, after: c.after, impact: 'unclear' as const })) };
      case 'inbox': {
        const [ws, cats] = await Promise.all([db.from('workspaces').select('id, name').eq('archived', false), db.from('categories').select('name, scope, workspace_id')]);
        return classifyText(text, { workspaces: ws.data ?? [], currentWorkspaceId: parsed.data.workspaceId ?? null, categories: cats.data ?? [] });
      }
    }
  };

  if (!canUseAi) {
    if (mode === 'translate') return NextResponse.json({ result: null, provider: 'none', warning: warning ?? 'Translation needs the AI assistant (an AI provider key + your consent in Settings).' });
    return NextResponse.json({ result: await fallback(), provider: 'rules', warning });
  }

  const clipped = text.slice(0, 30000);
  try {
    if (mode === 'invoice') {
      const { data: r, provider } = await aiJson(user.id, 'invoice',
        `You extract data from invoices and receipts (German or English). Today is ${today}.
Return JSON with keys: supplier, invoice_number, invoice_date (YYYY-MM-DD), due_date (YYYY-MM-DD; if only "payable within N days" is given, compute it from invoice_date), net_amount, vat_amount, vat_rate (percent number), gross_amount, currency (ISO code), iban, field_confidence (object: field name → 0..1), confidence (0..1 overall).
Amounts are numbers with a dot as decimal separator. Use null for anything not present — never guess.
OCR TEXT:
"""${clipped}"""`,
        InvoiceSchema, { cacheTtlSeconds: 7 * 86400 },
      );
      const { field_confidence, confidence, ...fields } = r;
      // cross-check the AI against arithmetic; disagreement lowers confidence
      const warnings: string[] = [];
      if (fields.net_amount != null && fields.vat_amount != null && fields.gross_amount != null && Math.abs(fields.net_amount + fields.vat_amount - fields.gross_amount) > 0.05) {
        warnings.push('Net + VAT does not add up to the total — please check the amounts.');
      }
      return NextResponse.json({ result: { fields, fieldConfidence: field_confidence, confidence: warnings.length ? Math.min(confidence, 0.5) : confidence, provider, warnings }, provider });
    }
    if (mode === 'document') {
      const { data: r, provider } = await aiJson(user.id, 'document',
        `You help a person in Germany manage their paperwork. Analyse this document (German or English). Today is ${today}.
Return JSON: doc_type (invoice|receipt|contract|letter|insurance|tax|id|medical|personal|other), title (short, max 8 words, in English), language (de|en|other), document_date (YYYY-MM-DD or null),
summary (3-5 plain English sentences: who sent it, what it is about, what the reader must do),
deadlines (array of {date: YYYY-MM-DD, description}), payments (array of {amount, due_date, description}) for obligations the reader must pay,
actions (array of short imperative to-dos), tags (max 5 lowercase words), confidence (0..1).
Only include deadlines and payments explicitly stated in the text.
DOCUMENT TEXT:
"""${clipped}"""`,
        DocumentSchema, { cacheTtlSeconds: 7 * 86400 },
      );
      return NextResponse.json({ result: { ...r, provider }, provider });
    }
    if (mode === 'explain') {
      const language = lang === 'de' ? 'German (simple words, informal "du")' : 'simple English';
      const { data: r, provider } = await aiJson(user.id, 'explain',
        `Explain this letter or contract to a person in Germany in ${language}, as a helpful friend would — no legal jargon. Today is ${today}.
Return JSON: headline (one sentence: who sent it and what it is about), points (max 6 short sentences: what it says and means for the reader, including amounts, terms and notice periods exactly as written),
actions (what the reader must do: {text, due: YYYY-MM-DD or null}; only things the document asks for), watch_out (max 3 risks or things to check, e.g. automatic renewals, objection deadlines, fees).
Use only what the document says; don't invent facts. This is not legal advice.
DOCUMENT TEXT:
"""${clipped}"""`,
        ExplanationSchema, { cacheTtlSeconds: 30 * 86400, maxTokens: 1500, timeoutMs: 40000 });
      return NextResponse.json({ result: { ...r, lang, provider, created_at: new Date().toISOString() }, provider });
    }
    if (mode === 'compare') {
      const language = lang === 'de' ? 'German (simple words)' : 'simple English';
      const { data: r, provider } = await aiJson(user.id, 'compare',
        `Compare two versions of a document (OLD and NEW, e.g. a contract before and after a change) for a person in Germany. Answer in ${language}.
Return JSON: summary (2-4 sentences: what changed and what it means for the reader), changes (array of {topic, before, after, impact: better|worse|neutral|unclear} — only real changes in terms, prices, periods, dates, parties or obligations; ignore formatting).
Use only what the texts say.
OLD:
"""${text.slice(0, 15000)}"""
NEW:
"""${textB!.slice(0, 15000)}"""`,
        CompareSchema, { cacheTtlSeconds: 30 * 86400, maxTokens: 1500, timeoutMs: 40000 });
      return NextResponse.json({ result: { ...r, provider }, provider });
    }
    if (mode === 'translate') {
      const to = target === 'de' ? 'German' : 'English';
      const { data: r, provider } = await aiJson(user.id, 'translate', `Translate the following document into ${to}. Keep the layout (line breaks), names, numbers and dates unchanged. Return JSON {"translation": string, "source_language": string}.
TEXT:
"""${clipped}"""`, TranslationSchema, { timeoutMs: 60000, cacheTtlSeconds: 30 * 86400, maxTokens: 8192 });
      return NextResponse.json({ result: r, provider });
    }
    const [ws, cats] = await Promise.all([db.from('workspaces').select('id, name, kind').eq('archived', false), db.from('categories').select('name, scope, workspace_id')]);
    const { data: r, provider } = await aiJson(user.id, 'inbox',
      `You turn a quick note into one structured record for a personal & business organiser. Today is ${today} (${new Date().toLocaleDateString('en-GB', { weekday: 'long' })}).
Workspaces (id: name): ${(ws.data ?? []).map((w) => `${w.id}: ${w.name} (${w.kind})`).join('; ')}.
Default workspace id: ${parsed.data.workspaceId ?? 'none'}.
Categories per workspace: ${(cats.data ?? []).slice(0, 150).map((c) => `${c.workspace_id.slice(0, 8)}/${c.scope}/${c.name}`).join(', ')}.
Return JSON: record_type (task|event|expense|income|contract), workspace_id (one of the ids above), category_name (existing name or null), title, date (YYYY-MM-DD or null), time (HH:mm or null), amount (number or null), counterparty, priority (low|medium|high|urgent), notes, actions (short follow-ups), confidence (0..1).
NOTE:
"""${clipped.slice(0, 4000)}"""`,
      InboxSchema,
    );
    const valid = (ws.data ?? []).some((w) => w.id === r.workspace_id);
    return NextResponse.json({ result: { ...r, workspace_id: valid ? r.workspace_id : parsed.data.workspaceId ?? null, provider }, provider });
  } catch (e) {
    const msg = e instanceof AiError ? e.message : 'AI request failed';
    if (mode === 'translate') return NextResponse.json({ result: null, provider: 'none', warning: msg });
    return NextResponse.json({ result: await fallback(), provider: 'rules', warning: `${msg} Built-in rules were used.`.replace('. Built-in rules were used. Built-in rules were used.', '. Built-in rules were used.') });
  }
}
