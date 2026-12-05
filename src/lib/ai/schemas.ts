import { z } from 'zod';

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

// plain-language explanation of a letter or contract (see domain/doc-intel.ts → Explanation)
export const ExplanationSchema = z.object({
  headline: z.string().min(1).max(300),
  points: z.array(z.string().max(300)).max(8).catch([]),
  actions: z.array(z.object({ text: z.string().min(1).max(200), due: dateStr.default(null) })).max(6).catch([]),
  watch_out: z.array(z.string().max(300)).max(4).catch([]),
});

// what changed between two versions of a document
export const CompareSchema = z.object({
  summary: z.string().min(1).max(1200),
  changes: z.array(z.object({
    topic: z.string().min(1).max(80),
    before: z.string().max(200).nullable().catch(null),
    after: z.string().max(200).nullable().catch(null),
    impact: z.enum(['better', 'worse', 'neutral', 'unclear']).catch('unclear'),
  })).max(12).catch([]),
});
