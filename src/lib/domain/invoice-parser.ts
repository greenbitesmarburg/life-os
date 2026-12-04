import { addDays } from 'date-fns';
import { d, iso } from './dates';
import { parseAmount, round2 } from './money';

/** Fields we extract from an invoice or receipt. Every field is optional; the user reviews before saving. */
export interface InvoiceFields {
  supplier: string | null;
  invoice_number: string | null;
  invoice_date: string | null; // YYYY-MM-DD
  due_date: string | null;
  net_amount: number | null;
  vat_amount: number | null;
  vat_rate: number | null;
  gross_amount: number | null;
  currency: string;
  iban: string | null;
}

export interface Extraction<T> {
  fields: T;
  /** 0..1 per field */
  fieldConfidence: Partial<Record<keyof T, number>>;
  /** 0..1 overall */
  confidence: number;
  provider: string;          // 'rules' or the AI provider id (gemini, groq, openrouter, ollama)
  warnings: string[];
}

const MONTHS: Record<string, number> = {
  jan: 1, januar: 1, january: 1, feb: 2, februar: 2, february: 2, mär: 3, mar: 3, märz: 3, maerz: 3, march: 3,
  apr: 4, april: 4, mai: 5, may: 5, jun: 6, juni: 6, june: 6, jul: 7, juli: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, okt: 10, oct: 10, oktober: 10, october: 10, nov: 11, november: 11, dez: 12, dec: 12, dezember: 12, december: 12,
};

function validDate(y: number, m: number, day: number): string | null {
  if (y < 100) y += 2000;
  if (m < 1 || m > 12 || day < 1 || day > 31 || y < 1990 || y > 2100) return null;
  const dt = new Date(y, m - 1, day);
  if (dt.getMonth() !== m - 1) return null;
  return iso(dt);
}

/** Finds all dates in a string (DD.MM.YYYY, YYYY-MM-DD, DD/MM/YYYY, 12. März 2026, March 12, 2026). */
export function findDates(text: string): { value: string; index: number }[] {
  const out: { value: string; index: number }[] = [];
  const push = (v: string | null, index: number) => { if (v) out.push({ value: v, index }); };
  for (const m of text.matchAll(/\b(\d{1,2})[./](\d{1,2})[./](\d{2,4})\b/g)) push(validDate(+m[3], +m[2], +m[1]), m.index!);
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) push(validDate(+m[1], +m[2], +m[3]), m.index!);
  for (const m of text.matchAll(/\b(\d{1,2})\.?\s+([A-Za-zäÄ]{3,9})\.?\s+(\d{4})\b/g)) {
    const mo = MONTHS[m[2].toLowerCase()];
    if (mo) push(validDate(+m[3], mo, +m[1]), m.index!);
  }
  for (const m of text.matchAll(/\b([A-Za-z]{3,9})\.?\s+(\d{1,2}),?\s+(\d{4})\b/g)) {
    const mo = MONTHS[m[1].toLowerCase()];
    if (mo) push(validDate(+m[3], mo, +m[2]), m.index!);
  }
  return out.sort((a, b) => a.index - b.index);
}

const AMOUNT = String.raw`(-?\d{1,3}(?:[.,\s]\d{3})*(?:[.,]\d{2})|-?\d+(?:[.,]\d{2}))`;

function amountAfter(lines: string[], labels: RegExp): { value: number; line: number } | null {
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i];
    if (!labels.test(line)) continue;
    const after = line.slice(line.search(labels));
    const nums = [...after.matchAll(new RegExp(AMOUNT, 'g'))].map((m) => parseAmount(m[1])).filter((n): n is number => n != null);
    // ignore percentages like "19,00 %"
    const noPct = [...after.matchAll(new RegExp(AMOUNT + String.raw`(?!\s*%)`, 'g'))].map((m) => parseAmount(m[1])).filter((n): n is number => n != null);
    const pick = (noPct.length ? noPct : nums).at(-1);
    if (pick != null) return { value: Math.abs(pick), line: i };
    // amount on the following line
    const next = lines[i + 1]?.match(new RegExp(AMOUNT));
    if (next) { const v = parseAmount(next[1]); if (v != null) return { value: Math.abs(v), line: i + 1 }; }
  }
  return null;
}

const GROSS = /(gesamtbetrag|rechnungsbetrag|endbetrag|zu zahlen|zahlbetrag|bruttobetrag|brutto|gesamtsumme|summe|gesamt|total amount|amount due|balance due|grand total|total)\b/i;
const NET = /(nettobetrag|netto|zwischensumme|subtotal|net amount|net total|net)\b/i;
const VAT = /(mwst|mehrwertsteuer|ust\.?|umsatzsteuer|vat|tax)\b/i;

const NOISE = /(rechnung|invoice|receipt|quittung|beleg|seite|page|datum|date|tel|fax|www\.|http|@|ust-?id|steuer-?nr|iban|bic|kunden|customer|lieferschein|^\d+$)/i;

export function parseInvoiceText(text: string, now: Date = new Date()): Extraction<InvoiceFields> {
  const clean = text.replace(/\r/g, '');
  const lines = clean.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
  const warnings: string[] = [];
  const conf: Partial<Record<keyof InvoiceFields, number>> = {};

  // supplier: first line that looks like a name (letters, not boilerplate) within the top 6 lines
  let supplier: string | null = null;
  for (const l of lines.slice(0, 8)) {
    if (l.length < 3 || l.length > 60 || NOISE.test(l) || !/[A-Za-zÄÖÜäöüß]{3}/.test(l)) continue;
    supplier = l.replace(/[|•·]+/g, ' ').trim();
    conf.supplier = /\b(gmbh|ag|kg|ug|ohg|e\.k\.|ltd|inc|llc|gbr|se)\b/i.test(l) ? 0.85 : 0.55;
    break;
  }
  const legal = clean.match(/^.*\b(GmbH|AG|KG|UG|OHG|e\.K\.|Ltd\.?|Inc\.?|LLC|GbR|SE)\b.*$/m);
  if (legal && (!supplier || (conf.supplier ?? 0) < 0.8) && legal[0].length < 70) {
    supplier = legal[0].trim();
    conf.supplier = 0.8;
  }

  // invoice number
  let invoice_number: string | null = null;
  const inv = clean.match(/(?:rechnungs?[-\s]?(?:nr|nummer|no)\.?|rechnung\s+nr\.?|invoice\s*(?:no\.?|number|#|nr\.?)|beleg[-\s]?nr\.?|receipt\s*(?:no\.?|#))\s*[:#]?\s*([A-Z0-9][A-Z0-9\-/_.]{2,30})/i);
  if (inv) { invoice_number = inv[1].replace(/[.,]$/, ''); conf.invoice_number = 0.85; }

  // dates
  const all = findDates(clean);
  let invoice_date: string | null = null;
  const labelled = clean.match(/(?:rechnungsdatum|belegdatum|invoice date|date of issue|datum|date)\s*[:]?\s*([^\n]{0,30})/i);
  if (labelled) {
    const found = findDates(labelled[1])[0];
    if (found) { invoice_date = found.value; conf.invoice_date = 0.85; }
  }
  if (!invoice_date && all.length) { invoice_date = all[0].value; conf.invoice_date = 0.5; }

  let due_date: string | null = null;
  const dueLabel = clean.match(/(?:fällig(?:keit)?(?:sdatum)?(?:\s+am)?|zahlbar bis|zahlungsziel|due date|payment due|payable by|due)\s*[:]?\s*([^\n]{0,40})/i);
  if (dueLabel) {
    const found = findDates(dueLabel[1])[0];
    if (found) { due_date = found.value; conf.due_date = 0.85; }
  }
  if (!due_date) {
    const days = clean.match(/(?:innerhalb\s+(?:von\s+)?|within\s+)(\d{1,3})\s*(?:tagen|days)/i) ?? clean.match(/(\d{1,3})\s*(?:tage|days)\s*(?:netto|net)/i);
    if (days && invoice_date) { due_date = iso(addDays(d(invoice_date), +days[1])); conf.due_date = 0.7; }
  }

  // amounts
  const gross = amountAfter(lines, GROSS);
  const net = amountAfter(lines, NET);
  const vat = amountAfter(lines.filter((l) => !/ust-?id|vat\s*(id|reg|no)|steuer-?nr/i.test(l)), VAT);
  const rateMatch = clean.match(/(\d{1,2}(?:[.,]\d{1,2})?)\s*%\s*(?:mwst|ust|vat|mehrwertsteuer|umsatzsteuer)?/i);
  let vat_rate = rateMatch ? parseAmount(rateMatch[1]) : null;
  if (vat_rate != null && ![0, 5, 7, 10, 13, 16, 19, 20, 21].includes(vat_rate)) vat_rate = null;

  let gross_amount = gross?.value ?? null;
  let net_amount = net?.value ?? null;
  let vat_amount = vat?.value ?? null;
  if (vat_amount != null && vat_rate != null && vat_amount === vat_rate) vat_amount = null; // picked the percentage

  // fill gaps arithmetically
  if (gross_amount == null && net_amount != null && vat_amount != null) gross_amount = round2(net_amount + vat_amount);
  if (net_amount == null && gross_amount != null && vat_amount != null) net_amount = round2(gross_amount - vat_amount);
  if (vat_amount == null && gross_amount != null && net_amount != null && gross_amount >= net_amount) vat_amount = round2(gross_amount - net_amount);
  if (net_amount == null && gross_amount != null && vat_rate != null && vat_amount == null) {
    net_amount = round2(gross_amount / (1 + vat_rate / 100));
    vat_amount = round2(gross_amount - net_amount);
    warnings.push('Net and VAT were calculated from the gross amount and VAT rate.');
  }
  if (gross_amount == null) {
    // fall back to the largest amount on the page
    const amounts = [...clean.matchAll(new RegExp(AMOUNT + String.raw`\s*(?:€|EUR)`, 'gi'))].map((m) => parseAmount(m[1])).filter((n): n is number => n != null && n > 0);
    if (amounts.length) { gross_amount = Math.max(...amounts); conf.gross_amount = 0.4; warnings.push('Total was guessed as the largest amount on the document.'); }
  } else conf.gross_amount = gross ? 0.8 : 0.6;

  if (net_amount != null) conf.net_amount = net ? 0.8 : 0.6;
  if (vat_amount != null) conf.vat_amount = vat ? 0.75 : 0.6;
  if (vat_rate == null && net_amount && vat_amount) {
    const r = Math.round((vat_amount / net_amount) * 100);
    if ([0, 7, 19, 20, 21].includes(r)) vat_rate = r;
  }
  if (vat_rate != null) conf.vat_rate = 0.7;

  if (gross_amount != null && net_amount != null && vat_amount != null) {
    if (Math.abs(net_amount + vat_amount - gross_amount) > 0.05) {
      warnings.push('Net + VAT does not add up to the total — please check the amounts.');
      conf.gross_amount = Math.min(conf.gross_amount ?? 0.5, 0.5);
    } else {
      conf.gross_amount = Math.max(conf.gross_amount ?? 0, 0.9);
      conf.net_amount = Math.max(conf.net_amount ?? 0, 0.85);
      conf.vat_amount = Math.max(conf.vat_amount ?? 0, 0.85);
    }
  }

  const iban = clean.match(/\b([A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?)\b/)?.[1]?.replace(/\s/g, '') ?? null;
  if (iban) conf.iban = 0.8;

  if (invoice_date && d(invoice_date) > addDays(now, 60)) warnings.push('Invoice date lies far in the future — please check it.');

  const currency = /\$|USD/.test(clean) && !/€|EUR/.test(clean) ? 'USD' : /£|GBP/.test(clean) && !/€|EUR/.test(clean) ? 'GBP' : 'EUR';

  const fields: InvoiceFields = { supplier, invoice_number, invoice_date, due_date, net_amount, vat_amount, vat_rate, gross_amount, currency, iban };
  const weights: [keyof InvoiceFields, number][] = [['gross_amount', 3], ['supplier', 2], ['invoice_date', 2], ['invoice_number', 1], ['net_amount', 1], ['vat_amount', 1]];
  const total = weights.reduce((s, [, w]) => s + w, 0);
  const confidence = round2(weights.reduce((s, [k, w]) => s + (conf[k] ?? 0) * w, 0) / total);

  return { fields, fieldConfidence: conf, confidence, provider: 'rules', warnings };
}
