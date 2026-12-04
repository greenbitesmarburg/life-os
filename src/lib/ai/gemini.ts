import 'server-only';
import { z } from 'zod';

/**
 * Minimal Gemini client (Google AI Studio free tier). The key never reaches the browser.
 * Every response is JSON-validated with zod; anything invalid is rejected and the caller falls back to rules.
 */
export function aiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY);
}
export function aiModel(): string {
  return process.env.GEMINI_MODEL || 'gemini-2.5-flash';
}

export class AiError extends Error {
  constructor(message: string, public code: 'not_configured' | 'quota' | 'invalid' | 'upstream') { super(message); }
}

export async function geminiJson<T>(prompt: string, schema: z.ZodType<T>, opts: { timeoutMs?: number } = {}): Promise<T> {
  const key = process.env.GEMINI_API_KEY;
  if (!key) throw new AiError('AI is not configured', 'not_configured');
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 30000);
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(aiModel())}:generateContent`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: 'application/json', temperature: 0.1, maxOutputTokens: 4096 },
      }),
    });
    if (res.status === 429) throw new AiError('The free AI quota is used up for now. Built-in rules were used instead.', 'quota');
    if (!res.ok) throw new AiError(`AI request failed (${res.status})`, 'upstream');
    const body = (await res.json()) as { candidates?: { content?: { parts?: { text?: string }[] } }[] };
    const raw = body.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
    let parsed: unknown;
    try { parsed = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { throw new AiError('AI returned malformed JSON', 'invalid'); }
    const out = schema.safeParse(parsed);
    if (!out.success) throw new AiError('AI output did not pass validation', 'invalid');
    return out.data;
  } catch (e) {
    if (e instanceof AiError) throw e;
    throw new AiError(e instanceof Error && e.name === 'AbortError' ? 'AI request timed out' : 'AI request failed', 'upstream');
  } finally {
    clearTimeout(timer);
  }
}

// ── schemas (strict: unknown values are coerced to null rather than trusted) ──

const dateStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable().catch(null);
const money = z.number().finite().min(0).max(100_000_000).nullable().catch(null);
const conf = z.number().min(0).max(1).catch(0.5);

export const InvoiceSchema = z.object({
  supplier: z.string().max(200).nullable().catch(null),
  invoice_number: z.string().max(60).nullable().catch(null),
  invoice_date: dateStr,
  due_date: dateStr,
  net_amount: money,
  vat_amount: money,
  vat_rate: z.number().min(0).max(30).nullable().catch(null),
  gross_amount: money,
  currency: z.string().length(3).catch('EUR'),
  iban: z.string().max(40).nullable().catch(null),
  field_confidence: z.record(z.string(), conf).catch({}),
  confidence: conf,
});

export const DocumentSchema = z.object({
  doc_type: z.enum(['invoice', 'receipt', 'contract', 'letter', 'insurance', 'tax', 'id', 'medical', 'personal', 'other']).catch('other'),
  title: z.string().max(140).nullable().catch(null),
  language: z.enum(['de', 'en', 'other']).nullable().catch(null),
  document_date: dateStr,
  summary: z.string().max(2000).nullable().catch(null),
  deadlines: z.array(z.object({ date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), description: z.string().max(200) })).max(10).catch([]),
  payments: z.array(z.object({ amount: z.number().positive().max(100_000_000), due_date: dateStr, description: z.string().max(200) })).max(10).catch([]),
  actions: z.array(z.string().max(200)).max(10).catch([]),
  tags: z.array(z.string().max(30)).max(8).catch([]),
  confidence: conf,
});

export const TranslationSchema = z.object({ translation: z.string().max(60000), source_language: z.string().max(10).catch('de') });

export const InboxSchema = z.object({
  record_type: z.enum(['task', 'event', 'expense', 'income', 'contract']).catch('task'),
  workspace_id: z.string().uuid().nullable().catch(null),
  category_name: z.string().max(60).nullable().catch(null),
  title: z.string().min(1).max(200),
  date: dateStr,
  time: z.string().regex(/^\d{2}:\d{2}$/).nullable().catch(null),
  amount: money,
  counterparty: z.string().max(200).nullable().catch(null),
  priority: z.enum(['low', 'medium', 'high', 'urgent']).catch('medium'),
  notes: z.string().max(2000).nullable().catch(null),
  actions: z.array(z.string().max(200)).max(6).catch([]),
  confidence: conf,
});
