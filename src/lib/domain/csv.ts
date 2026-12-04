import Papa from 'papaparse';
import { findDates } from './invoice-parser';
import { parseAmount } from './money';
import type { Transaction } from '../types';

export interface CsvMapping {
  date: string | null;
  amount: string | null;
  /** optional split debit/credit columns (some banks) */
  debit: string | null;
  credit: string | null;
  counterparty: string | null;
  description: string | null;
  invoice_number: string | null;
  category: string | null;
}

export interface ParsedRow {
  booking_date: string;
  amount: number;            // positive
  kind: 'income' | 'expense';
  counterparty: string | null;
  description: string | null;
  invoice_number: string | null;
  category: string | null;
  import_hash: string;
  raw: Record<string, string>;
}

const GUESS: Record<keyof CsvMapping, RegExp> = {
  date: /^(date|datum|buchungstag|buchungsdatum|booking date|valuta|wertstellung|transaction date)$/i,
  amount: /^(amount|betrag|betrag \(eur\)|umsatz|value|summe|betrag in eur)$/i,
  debit: /^(debit|soll|ausgang|withdrawal)$/i,
  credit: /^(credit|haben|eingang|deposit)$/i,
  counterparty: /^(payee|counterparty|empfänger|zahlungsempfänger|auftraggeber|beguenstigter\/zahlungspflichtiger|name|begünstigter|auftraggeber \/ begünstigter|zahlungspflichtige|partner)$/i,
  description: /^(description|verwendungszweck|memo|buchungstext|reference|details|text|purpose)$/i,
  invoice_number: /^(invoice|invoice number|rechnungsnummer|reference number|referenz)$/i,
  category: /^(category|kategorie)$/i,
};

export function readCsv(text: string): { headers: string[]; rows: Record<string, string>[] } {
  // Some German bank exports start with metadata lines; find the header line with the most separators.
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  const delimiter = (lines.slice(0, 20).join('\n').match(/;/g)?.length ?? 0) > (lines.slice(0, 20).join('\n').match(/,/g)?.length ?? 0) ? ';' : ',';
  let start = 0;
  let best = 0;
  lines.slice(0, 30).forEach((l, i) => {
    const n = l.split(delimiter).length;
    if (n > best + 1) { best = n; start = i; }
  });
  const res = Papa.parse<Record<string, string>>(lines.slice(start).join('\n'), { header: true, delimiter, skipEmptyLines: 'greedy', transformHeader: (h) => h.trim() });
  return { headers: (res.meta.fields ?? []).filter(Boolean), rows: res.data };
}

export function guessMapping(headers: string[]): CsvMapping {
  const m = {} as CsvMapping;
  for (const key of Object.keys(GUESS) as (keyof CsvMapping)[]) m[key] = headers.find((h) => GUESS[key].test(h.trim())) ?? null;
  return m;
}

/** Stable fingerprint of a bank row, so importing the same file twice does not create duplicates. */
export function rowHash(parts: (string | number | null)[]): string {
  const s = parts.map((p) => String(p ?? '').trim().toLowerCase().replace(/\s+/g, ' ')).join('|');
  // FNV-1a 64-bit (as two 32-bit halves) — deterministic, no crypto needed for a dedupe key
  let h1 = 0x811c9dc5, h2 = 0x01000193;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = Math.imul(h2 ^ c, 0x811c9dc5) >>> 0;
  }
  return h1.toString(16).padStart(8, '0') + h2.toString(16).padStart(8, '0') + s.length.toString(16);
}

export function mapRows(rows: Record<string, string>[], m: CsvMapping): { ok: ParsedRow[]; errors: { line: number; reason: string }[] } {
  const ok: ParsedRow[] = [];
  const errors: { line: number; reason: string }[] = [];
  const seen = new Map<string, number>();
  rows.forEach((r, i) => {
    const dateRaw = m.date ? r[m.date] : '';
    const date = findDates(dateRaw ?? '')[0]?.value;
    let amt: number | null = null;
    if (m.amount) amt = parseAmount(r[m.amount]);
    else if (m.debit || m.credit) {
      const deb = m.debit ? parseAmount(r[m.debit]) : null;
      const cre = m.credit ? parseAmount(r[m.credit]) : null;
      amt = cre ? Math.abs(cre) : deb ? -Math.abs(deb) : null;
    }
    if (!date) return errors.push({ line: i + 2, reason: `no valid date (“${dateRaw ?? ''}”)` });
    if (amt == null || amt === 0) return errors.push({ line: i + 2, reason: 'no amount' });
    const counterparty = m.counterparty ? r[m.counterparty]?.trim() || null : null;
    const description = m.description ? r[m.description]?.trim() || null : null;
    // identical rows in the same file (e.g. two equal coffees) get a sequence number so both are kept
    const base = rowHash([date, amt, counterparty, description]);
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    ok.push({
      booking_date: date,
      amount: Math.abs(amt),
      kind: amt < 0 ? 'expense' : 'income',
      counterparty,
      description,
      invoice_number: m.invoice_number ? r[m.invoice_number]?.trim() || null : null,
      category: m.category ? r[m.category]?.trim() || null : null,
      import_hash: n === 1 ? base : `${base}-${n}`,
      raw: r,
    });
  });
  return { ok, errors };
}

export function transactionsToCsv(txs: Transaction[], lookup: { category: (id: string | null) => string; account: (id: string | null) => string; workspace: (id: string) => string }): string {
  return Papa.unparse(
    txs.map((t) => ({
      date: t.booking_date,
      workspace: lookup.workspace(t.workspace_id),
      type: t.kind,
      status: t.status,
      counterparty: t.counterparty ?? '',
      description: t.description ?? '',
      invoice_number: t.invoice_number ?? '',
      category: lookup.category(t.category_id),
      account: lookup.account(t.account_id),
      net: t.net_amount ?? '',
      vat: t.vat_amount ?? '',
      vat_rate: t.vat_rate ?? '',
      amount: t.kind === 'expense' ? -t.amount : t.amount,
      currency: t.currency,
      due_date: t.due_date ?? '',
      paid_at: t.paid_at ?? '',
      payment_method: t.payment_method ?? '',
    })),
    { delimiter: ';' },
  );
}
