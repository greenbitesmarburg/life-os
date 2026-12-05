// Document intelligence without AI: search terms & excerpts, line diff, key contract facts, plain-language explanations.
// Everything here is pure and runs in the browser or on the server; AI only ever improves on these results.
import type { DocumentType } from '../types';
import { analyzeDocumentRules } from './document-rules';
import { findDates } from './invoice-parser';
import { parseAmount } from './money';

// ───────────────────────── search ─────────────────────────
/** One passage returned by the database function match_document_chunks (migration 008). */
export interface ChunkHit {
  chunk_id: number; document_id: string; workspace_id: string; title: string; doc_type: DocumentType; document_date: string | null;
  chunk_index: number; content: string; score: number; keyword_rank: number | null; meaning_rank: number | null;
}

/** Group passages by document, keeping the best-ranked document first and at most `perDoc` passages each. */
export function groupHits(hits: ChunkHit[], perDoc = 3): { document_id: string; title: string; doc_type: DocumentType; document_date: string | null; hits: ChunkHit[] }[] {
  const out = new Map<string, { document_id: string; title: string; doc_type: DocumentType; document_date: string | null; hits: ChunkHit[] }>();
  for (const h of hits) {
    const g = out.get(h.document_id) ?? { document_id: h.document_id, title: h.title, doc_type: h.doc_type, document_date: h.document_date, hits: [] };
    if (g.hits.length < perDoc) g.hits.push(h);
    out.set(h.document_id, g);
  }
  return [...out.values()];
}

/** Rough language guess for a short question, so answers come back in the same language. */
export const questionLang = (q: string): 'de' | 'en' => (/[äöüß]|\b(wie|was|wann|wo|warum|welche[rs]?|ich|mein|meine|ist|und|der|die|das|kündigung|vertrag|rechnung)\b/i.test(q) ? 'de' : 'en');
const STOP = new Set((
  'der die das den dem des ein eine einer eines einem einen und oder aber nicht ist sind war wird werden wurde hat haben ' +
  'ich du er sie es wir ihr mein meine dein ihre ihr sein seine mit für von bei aus auf an in im am zum zur zu über unter ' +
  'wie was wer wann wo warum welche welcher welches wieviel viel lange kann muss soll darf bis als auch noch schon nur ' +
  'the a an and or but not is are was were be been has have had do does did i you he she it we they my your our their ' +
  'with for from at on in to of by about how what who when where why which much long can must should may until as also'
).split(' '));

/** Meaningful words of a query or question (lower-case, no stop-words, no duplicates). */
export function searchTerms(q: string): string[] {
  const words = q.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2 && !STOP.has(w));
  return [...new Set(words)].slice(0, 12);
}

/** True when the text reads like a question rather than keywords. */
export function looksLikeQuestion(q: string): boolean {
  const t = q.trim().toLowerCase();
  return t.endsWith('?') || /^(wie|was|wer|wann|wo|warum|welche[rs]?|wieviel|kann|muss|gibt|ist|hab|how|what|who|when|where|why|which|is|are|do|does|can|did|should)\b/.test(t) || t.split(/\s+/).length >= 6;
}

/** The part of a chunk around the first matching term, trimmed to word boundaries. */
export function excerpt(content: string, terms: string[], max = 260): string {
  const text = content.replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const lower = text.toLowerCase();
  let at = -1;
  for (const t of terms) {
    const i = lower.indexOf(t.toLowerCase());
    if (i >= 0 && (at < 0 || i < at)) at = i;
  }
  let start = at < 0 ? 0 : Math.max(0, at - Math.round(max * 0.3));
  if (start > 0) { const sp = text.indexOf(' ', start); start = sp > 0 && sp < start + 30 ? sp + 1 : start; }
  let end = Math.min(text.length, start + max);
  if (end < text.length) { const sp = text.lastIndexOf(' ', end); end = sp > start + max * 0.6 ? sp : end; }
  return (start > 0 ? '… ' : '') + text.slice(start, end) + (end < text.length ? ' …' : '');
}

/** Split text into plain and highlighted parts (matching starts of words, like the database prefix search). */
export function highlight(text: string, terms: string[]): { text: string; hit: boolean }[] {
  const ts = terms.filter((t) => t.length > 1).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  if (!ts.length) return [{ text, hit: false }];
  const re = new RegExp(`(?<![\\p{L}\\p{N}])(${ts.join('|')})[\\p{L}\\p{N}]*`, 'giu');
  const out: { text: string; hit: boolean }[] = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push({ text: text.slice(last, m.index), hit: false });
    out.push({ text: m[0], hit: true });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), hit: false });
  return out;
}

// ───────────────────────── comparison ─────────────────────────
export type DiffOp = { type: 'same' | 'add' | 'del'; text: string };
const MAX_DIFF_LINES = 1500;

/** Line diff (longest common subsequence) of two texts. Whitespace differences are ignored. */
export function diffLines(a: string, b: string): DiffOp[] {
  const norm = (t: string) => t.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, MAX_DIFF_LINES);
  const A = norm(a), B = norm(b);
  // common head and tail first: cheap and keeps the table small
  let head = 0;
  while (head < A.length && head < B.length && A[head] === B[head]) head++;
  let tail = 0;
  while (tail < A.length - head && tail < B.length - head && A[A.length - 1 - tail] === B[B.length - 1 - tail]) tail++;
  const a2 = A.slice(head, A.length - tail), b2 = B.slice(head, B.length - tail);
  const n = a2.length, m = b2.length;
  const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a2[i] === b2[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  const mid: DiffOp[] = [];
  let i = 0, j = 0;
  while (i < n && j < m) {
    if (a2[i] === b2[j]) { mid.push({ type: 'same', text: a2[i] }); i++; j++; }
    else if (L[i + 1][j] >= L[i][j + 1]) mid.push({ type: 'del', text: a2[i++] });
    else mid.push({ type: 'add', text: b2[j++] });
  }
  while (i < n) mid.push({ type: 'del', text: a2[i++] });
  while (j < m) mid.push({ type: 'add', text: b2[j++] });
  return [...A.slice(0, head).map((text) => ({ type: 'same' as const, text })), ...mid, ...A.slice(A.length - tail).map((text) => ({ type: 'same' as const, text }))];
}

export function diffStats(ops: DiffOp[]) {
  return { added: ops.filter((o) => o.type === 'add').length, removed: ops.filter((o) => o.type === 'del').length, same: ops.filter((o) => o.type === 'same').length };
}

/** Collapse long unchanged runs, keeping `context` lines around each change. */
export function collapseDiff(ops: DiffOp[], context = 2): (DiffOp | { type: 'skip'; count: number })[] {
  const keep = ops.map((o) => o.type !== 'same');
  const show = ops.map((_, i) => ops.slice(Math.max(0, i - context), i + context + 1).some((_, k) => keep[Math.max(0, i - context) + k]));
  const out: (DiffOp | { type: 'skip'; count: number })[] = [];
  let skipped = 0;
  ops.forEach((o, i) => {
    if (show[i]) { if (skipped) { out.push({ type: 'skip', count: skipped }); skipped = 0; } out.push(o); }
    else skipped++;
  });
  if (skipped) out.push({ type: 'skip', count: skipped });
  return out;
}

// ───────────────────────── key facts ─────────────────────────
export type Unit = 'day' | 'week' | 'month' | 'year';
export interface Period { n: number; unit: Unit }
export interface KeyFacts {
  monthly: number | null;           // monthly price / contribution
  yearly: number | null;
  total: number | null;             // the largest amount mentioned (often the invoice total or yearly premium)
  notice: Period | null;            // Kündigungsfrist
  term: Period | null;              // Mindestlaufzeit / Laufzeit
  renewal: Period | null;           // automatic extension
  dates: string[];                  // ISO dates mentioned, in order
}

const UNIT: [RegExp, Unit][] = [[/^(tag|tage|tagen|day|days)$/i, 'day'], [/^(woche|wochen|week|weeks)$/i, 'week'], [/^(monat|monate|monaten|monats|month|months)$/i, 'month'], [/^(jahr|jahre|jahren|jahres|year|years)$/i, 'year']];
const NUM_WORDS: Record<string, number> = { ein: 1, einen: 1, einem: 1, eine: 1, one: 1, zwei: 2, two: 2, drei: 3, three: 3, vier: 4, four: 4, sechs: 6, six: 6, zwölf: 12, twelve: 12, vierundzwanzig: 24 };
const PERIOD = String.raw`(\d{1,3}|ein(?:en|em|e)?|zwei|drei|vier|sechs|zwölf|vierundzwanzig|one|two|three|four|six|twelve)\s*-?\s*(tag(?:e|en)?|woche(?:n)?|monat(?:e|en|s)?|jahr(?:e|en|es)?|days?|weeks?|months?|years?)\b`;

function period(text: string, cue: RegExp): Period | null {
  const re = new RegExp(`(?:${cue.source})[^.\\n]{0,70}?${PERIOD}`, 'iu');
  const m = text.match(re);
  if (!m) return null;
  const raw = m[m.length - 2].toLowerCase();
  const n = /^\d+$/.test(raw) ? +raw : NUM_WORDS[raw] ?? null;
  const unit = UNIT.find(([r]) => r.test(m[m.length - 1]))?.[1];
  return n && unit ? { n, unit } : null;
}

const AMOUNT = /(\d{1,3}(?:[.\s]\d{3})*,\d{2}|\d+[.,]\d{2})\s*(?:€|eur\b|euro)|(?:€|eur)\s*(\d{1,3}(?:[.\s]\d{3})*,\d{2}|\d+[.,]\d{2})/gi;
function amountNear(text: string, cue: RegExp): number | null {
  for (const line of text.split('\n')) {
    if (!cue.test(line)) continue;
    for (const m of line.matchAll(AMOUNT)) { const v = parseAmount(m[1] ?? m[2]); if (v && v > 0) return v; }
  }
  return null;
}

export function keyFacts(text: string): KeyFacts {
  const t = text.slice(0, 80000);
  const amounts = [...t.matchAll(AMOUNT)].map((m) => parseAmount(m[1] ?? m[2])).filter((v): v is number => v != null && v > 0);
  return {
    monthly: amountNear(t, /(monatlich|mtl\.?|pro monat|je monat|\/\s*monat|per month|monthly|a month)/i),
    yearly: amountNear(t, /(jährlich|pro jahr|je jahr|jahresbeitrag|\/\s*jahr|per year|yearly|annual)/i),
    total: amounts.length ? Math.max(...amounts) : null,
    notice: period(t, /kündigungsfrist|kündigen[^.\n]{0,30}(?:mit einer frist von|frist)|notice period|notice of/),
    term: period(t, /mindestlaufzeit|mindestvertragslaufzeit|vertragslaufzeit|laufzeit|minimum term|initial term|contract term/),
    renewal: period(t, /verlängert sich[^.\n]{0,40}?(?:um|jeweils um)?|automatisch[^.\n]{0,20}verlängert[^.\n]{0,20}?(?:um)?|renews? (?:automatically )?(?:for|by)/),
    dates: [...new Set(findDates(t).sort((a, b) => a.index - b.index).map((d) => d.value))].slice(0, 12),
  };
}

const UNIT_LABEL: Record<'de' | 'en', Record<Unit, [string, string]>> = {
  de: { day: ['Tag', 'Tage'], week: ['Woche', 'Wochen'], month: ['Monat', 'Monate'], year: ['Jahr', 'Jahre'] },
  en: { day: ['day', 'days'], week: ['week', 'weeks'], month: ['month', 'months'], year: ['year', 'years'] },
};
export function fmtPeriod(p: Period | null, lang: 'de' | 'en' = 'en'): string | null {
  return p ? `${p.n} ${UNIT_LABEL[lang][p.unit][p.n === 1 ? 0 : 1]}` : null;
}
const eur = (v: number | null) => (v == null ? null : `${v.toFixed(2).replace('.', ',')} €`);

export interface FactChange { key: keyof KeyFacts; label: string; before: string | null; after: string | null; changed: boolean }

/** Side-by-side key facts of two versions (e.g. old and new contract), marking what changed. */
export function compareFacts(a: KeyFacts, b: KeyFacts): FactChange[] {
  const rows: [keyof KeyFacts, string, (f: KeyFacts) => string | null][] = [
    ['monthly', 'Monthly price', (f) => eur(f.monthly)],
    ['yearly', 'Yearly price', (f) => eur(f.yearly)],
    ['total', 'Largest amount', (f) => eur(f.total)],
    ['notice', 'Notice period', (f) => fmtPeriod(f.notice)],
    ['term', 'Minimum term', (f) => fmtPeriod(f.term)],
    ['renewal', 'Automatic renewal', (f) => fmtPeriod(f.renewal)],
    ['dates', 'Dates', (f) => (f.dates.length ? f.dates.slice(0, 4).join(', ') : null)],
  ];
  return rows
    .map(([key, label, get]) => { const before = get(a), after = get(b); return { key, label, before, after, changed: before !== after }; })
    .filter((r) => r.before != null || r.after != null);
}

// ───────────────────────── plain-language explanation ─────────────────────────
export type ExplainLang = 'de' | 'en';
export interface Explanation {
  lang: ExplainLang;
  headline: string;                               // one sentence: what this is
  points: string[];                               // what it says, in plain words
  actions: { text: string; due: string | null }[]; // what you need to do
  watch_out: string[];                            // things to check / risks
  provider: string;                               // 'rules' or the AI provider
  created_at: string;
}

const TYPE_NAME: Record<ExplainLang, Record<DocumentType, string>> = {
  de: { invoice: 'eine Rechnung', receipt: 'ein Kassenbeleg', contract: 'ein Vertrag', letter: 'ein Brief', insurance: 'ein Versicherungsschreiben', tax: 'ein Schreiben vom Finanzamt / zur Steuer', id: 'ein Ausweisdokument', medical: 'ein medizinisches Dokument', personal: 'ein persönliches Dokument', other: 'ein Dokument' },
  en: { invoice: 'an invoice', receipt: 'a receipt', contract: 'a contract', letter: 'a letter', insurance: 'an insurance letter', tax: 'a tax letter', id: 'an identity document', medical: 'a medical document', personal: 'a personal document', other: 'a document' },
};

const fmtDate = (iso: string, lang: ExplainLang) => { const [y, m, d] = iso.split('-'); return lang === 'de' ? `${d}.${m}.${y}` : `${d}/${m}/${y}`; };

/** Explanation from patterns alone. It only states what it actually found; it never guesses meaning. */
export function explainRules(text: string, lang: ExplainLang, now = new Date()): Explanation {
  const a = analyzeDocumentRules(text);
  const f = keyFacts(text);
  const de = lang === 'de';
  const points: string[] = [];
  const actions: { text: string; due: string | null }[] = [];
  const watch: string[] = [];
  const P = (n: Period | null) => fmtPeriod(n, lang);

  if (f.monthly != null) points.push(de ? `Monatlicher Betrag: ${eur(f.monthly)}.` : `Monthly amount: ${eur(f.monthly)}.`);
  if (f.yearly != null) points.push(de ? `Jährlicher Betrag: ${eur(f.yearly)}.` : `Yearly amount: ${eur(f.yearly)}.`);
  if (f.term) points.push(de ? `Mindestlaufzeit: ${P(f.term)}.` : `Minimum term: ${P(f.term)}.`);
  if (f.notice) points.push(de ? `Kündigungsfrist: ${P(f.notice)} – so lange vorher müssen Sie kündigen.` : `Notice period: ${P(f.notice)} – you must cancel at least this long in advance.`);
  if (f.renewal) watch.push(de ? `Verlängert sich automatisch um ${P(f.renewal)}, wenn Sie nicht rechtzeitig kündigen.` : `Renews automatically for ${P(f.renewal)} unless you cancel in time.`);

  for (const p of a.payments.slice(0, 3)) {
    const due = p.due_date && p.due_date >= now.toISOString().slice(0, 10) ? p.due_date : null;
    points.push(de ? `Zu zahlen: ${eur(p.amount)}${p.due_date ? ` (fällig ${fmtDate(p.due_date, lang)})` : ''}.` : `Amount to pay: ${eur(p.amount)}${p.due_date ? ` (due ${fmtDate(p.due_date, lang)})` : ''}.`);
    if (a.doc_type === 'invoice' || a.doc_type === 'tax') actions.push({ text: de ? `${eur(p.amount)} bezahlen` : `Pay ${eur(p.amount)}`, due });
  }
  for (const d of a.deadlines.slice(0, 4)) {
    if (actions.some((x) => x.due === d.date)) continue;
    const future = d.date >= now.toISOString().slice(0, 10);
    const what = d.description.replace(/\s+/g, ' ').slice(0, 90);
    if (future) actions.push({ text: de ? `Frist beachten: ${what}` : `Deadline: ${what}`, due: d.date });
    else points.push(de ? `Genannte Frist (vorbei): ${fmtDate(d.date, lang)} – ${what}` : `Deadline mentioned (passed): ${fmtDate(d.date, lang)} – ${what}`);
  }
  if (/(einspruch|widerspruch|objection|appeal)/i.test(text)) watch.push(de ? 'Das Schreiben erwähnt Einspruch/Widerspruch – prüfen Sie die Frist dafür genau.' : 'The letter mentions an objection/appeal – check the deadline for it carefully.');
  if (/(mahnung|zahlungserinnerung|reminder|overdue|inkasso|säumnis)/i.test(text)) watch.push(de ? 'Das sieht nach einer Mahnung aus – bei Nichtzahlung können Gebühren entstehen.' : 'This looks like a payment reminder – fees may follow if it stays unpaid.');
  if (/(preiserhöhung|preisanpassung|price increase|price change|beitragsanpassung)/i.test(text)) watch.push(de ? 'Es geht um eine Preisänderung – oft haben Sie dann ein Sonderkündigungsrecht.' : 'This is about a price change – you may have a special right to cancel.');
  if (/(unterschrift|unterschreiben|signature|sign and return|zurücksenden)/i.test(text)) actions.push({ text: de ? 'Unterschreiben bzw. zurücksenden' : 'Sign and/or return it', due: null });

  const kind = TYPE_NAME[lang][a.doc_type];
  const from = a.title && a.title.length < 60 ? a.title : null;
  const headline = de
    ? `Das ist ${kind}${from ? ` („${from}“)` : ''}${a.document_date ? ` vom ${fmtDate(a.document_date, lang)}` : ''}.`
    : `This is ${kind}${from ? ` ("${from}")` : ''}${a.document_date ? ` dated ${fmtDate(a.document_date, lang)}` : ''}.`;
  if (!points.length && !actions.length) points.push(de ? 'Ohne KI konnten keine Beträge, Fristen oder Laufzeiten sicher erkannt werden.' : 'No amounts, deadlines or terms could be recognised reliably without AI.');

  return { lang, headline, points: points.slice(0, 8), actions: actions.slice(0, 6), watch_out: watch.slice(0, 4), provider: 'rules', created_at: now.toISOString() };
}
