import type { DocumentType } from '../types';
import { findDates } from './invoice-parser';
import { parseAmount } from './money';

export interface DocumentAnalysis {
  doc_type: DocumentType;
  title: string | null;
  language: 'de' | 'en' | 'other' | null;
  document_date: string | null;
  summary: string | null;
  deadlines: { date: string; description: string }[];
  payments: { amount: number; due_date: string | null; description: string }[];
  actions: string[];
  tags: string[];
  confidence: number;
  provider: string;          // 'rules' or the AI provider id (gemini, groq, openrouter, ollama)
}

const TYPE_RULES: [DocumentType, RegExp][] = [
  ['invoice', /\b(rechnung|invoice|rechnungsnummer|invoice number|zahlbar|amount due)\b/i],
  ['receipt', /\b(quittung|kassenbon|receipt|bon-nr|beleg|tse)\b/i],
  ['contract', /\b(vertrag|contract|vereinbarung|agreement|laufzeit|kündigungsfrist|terms and conditions)\b/i],
  ['insurance', /\b(versicherung|insurance|police|versicherungsschein|policy number|beitrag)\b/i],
  ['tax', /\b(finanzamt|steuerbescheid|einkommensteuer|umsatzsteuer|steuernummer|tax office|tax return)\b/i],
  ['medical', /\b(arzt|praxis|befund|diagnose|krankenkasse|rezept|patient)\b/i],
  ['id', /\b(personalausweis|reisepass|passport|identity card|aufenthaltstitel)\b/i],
  ['letter', /\b(sehr geehrte|dear (sir|madam|mr|ms)|mit freundlichen grüßen|kind regards|betreff)\b/i],
];

type Payment = { amount: number; due_date: string | null; description: string; total?: boolean; partial?: boolean };
const TOTAL = /(gesamt|total|endbetrag|rechnungsbetrag|zu zahlen|amount due|zahlbetrag)/i;
const PARTIAL = /(netto|net\b|mwst|ust|vat|steuer|zwischensumme|subtotal)/i;

const DEADLINE_CUE = /(frist|bis zum|bis spätestens|spätestens|fällig|deadline|due|until|by|einspruch|widerspruch|termin|vorzulegen|einzureichen|zahlbar bis)/i;

/** Offline analysis without AI: type, language, date, deadlines and payments found by patterns. No summary is invented. */
export function analyzeDocumentRules(text: string): DocumentAnalysis {
  const t = text.slice(0, 50000);
  let doc_type: DocumentType = 'other';
  let best = 0;
  for (const [type, re] of TYPE_RULES) {
    const n = t.match(new RegExp(re.source, 'gi'))?.length ?? 0;
    if (n > best) { best = n; doc_type = type; }
  }
  const de = (t.match(/\b(und|der|die|das|nicht|mit|für|ist|bitte|ihre)\b/gi) ?? []).length;
  const en = (t.match(/\b(and|the|not|with|for|is|please|your|you)\b/gi) ?? []).length;
  const language = de + en < 5 ? null : de > en ? 'de' : 'en';

  const lines = t.split('\n').map((l) => l.trim()).filter(Boolean);
  const deadlines: { date: string; description: string }[] = [];
  lines.forEach((l, i) => {
    if (!DEADLINE_CUE.test(l)) return;
    const ctx = l + ' ' + (lines[i + 1] ?? '');
    for (const dt of findDates(ctx)) {
      if (!deadlines.some((x) => x.date === dt.value)) deadlines.push({ date: dt.value, description: l.slice(0, 140) });
    }
  });
  const payments: { amount: number; due_date: string | null; description: string }[] = [];
  for (const l of lines) {
    if (!/(zahlen|betrag|amount|summe|total|gesamt|überweisen|nachzahlung|beitrag)/i.test(l)) continue;
    const m = l.match(/(\d{1,3}(?:[.\s]\d{3})*,\d{2}|\d+[.,]\d{2})\s*(€|eur)/i) ?? l.match(/(€|eur)\s*(\d{1,3}(?:[.\s]\d{3})*,\d{2}|\d+[.,]\d{2})/i);
    const amt = m ? parseAmount(m[1].match(/\d/) ? m[1] : m[2]) : null;
    if (amt && amt > 0 && !payments.some((p) => p.amount === amt)) payments.push({ amount: amt, due_date: deadlines[0]?.date ?? null, description: l.slice(0, 140), total: TOTAL.test(l), partial: PARTIAL.test(l) } as Payment);
  }
  // an invoice's net / VAT lines are parts of the total, not separate obligations
  const hasTotal = (payments as Payment[]).some((p) => p.total);
  const kept = (payments as Payment[]).filter((p) => !(hasTotal && p.partial && !p.total)).map(({ total: _t, partial: _p, ...rest }) => rest);
  payments.splice(0, payments.length, ...kept);
  const actions = [
    ...deadlines.slice(0, 3).map((d) => `Deadline ${d.date}: ${d.description.slice(0, 80)}`),
    ...payments.slice(0, 2).map((p) => `Pay ${p.amount.toFixed(2)} €${p.due_date ? ' by ' + p.due_date : ''}`),
  ];
  const firstLine = lines.find((l) => l.length > 4 && l.length < 80 && /[a-zA-ZäöüÄÖÜ]{4}/.test(l)) ?? null;
  return {
    doc_type, title: firstLine, language, document_date: findDates(t.slice(0, 1500))[0]?.value ?? null,
    summary: null, deadlines: deadlines.slice(0, 8), payments: payments.slice(0, 5), actions, tags: doc_type === 'other' ? [] : [doc_type],
    confidence: Math.min(0.7, 0.3 + best * 0.1), provider: 'rules',
  };
}
