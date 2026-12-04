/**
 * Financial intelligence (Phase 2, increment 1). Pure functions over the user's own records — no AI, no external
 * calls, so results are reproducible and testable. Everything here is a heuristic and is labelled as such in the UI.
 */
import { addDays, differenceInCalendarDays, endOfMonth, startOfMonth, subMonths } from 'date-fns';
import type { Category, RecurringTransaction, Transaction } from '../types';
import { d, iso, today } from './dates';
import { round2 } from './money';
import { billingDates, type RepeatFrequency } from './recurrence';
import { monthlyCost } from './contracts';

const signed = (t: Pick<Transaction, 'kind' | 'amount'>) => (t.kind === 'income' ? Number(t.amount) : t.kind === 'expense' ? -Number(t.amount) : 0);
const median = (xs: number[]) => { const s = [...xs].sort((a, b) => a - b); const m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2) : 0; };
export const normName = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/\b(gmbh|ag|ug|kg|e\.?v\.?|ltd|inc|sepa|lastschrift|dauerauftrag|gutschrift)\b/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// ───────────────────────── cash-flow forecast ─────────────────────────

export interface ForecastEvent { date: string; amount: number; label: string; source: 'open' | 'recurring' | 'overdue' }
export interface Forecast {
  start: number; end: number; inflow: number; outflow: number;
  lowest: { date: string; balance: number };
  points: { date: string; balance: number }[];
  events: ForecastEvent[];
}

/**
 * Projects the balance from today: known open bills/receivables (overdue ones counted today) plus future
 * instances of active recurring payments that are not booked yet. Unknown spending is not invented.
 */
export function forecast(startBalance: number, txs: Transaction[], recurring: RecurringTransaction[], days: number, now: Date = today()): Forecast {
  const t0 = iso(now);
  const until = addDays(now, days);
  const stop = iso(until);
  const events: ForecastEvent[] = [];
  for (const t of txs) {
    if (t.status !== 'open' || t.kind === 'transfer') continue;
    const due = t.due_date ?? t.booking_date;
    if (due > stop) continue;
    events.push({ date: due < t0 ? t0 : due, amount: signed(t), label: t.counterparty || t.description || 'Open item', source: due < t0 ? 'overdue' : 'open' });
  }
  for (const r of recurring) {
    if (!r.active) continue;
    const after = r.generated_until && r.generated_until > t0 ? r.generated_until : iso(addDays(now, -1));
    for (const day of billingDates(r.frequency, r.start_date, until, r.end_date, after)) {
      if (day < t0) continue;
      events.push({ date: day, amount: r.kind === 'income' ? Number(r.amount) : -Number(r.amount), label: r.counterparty, source: 'recurring' });
    }
  }
  events.sort((a, b) => a.date.localeCompare(b.date));
  let bal = startBalance;
  let lowest = { date: t0, balance: round2(bal) };
  const byDay = new Map<string, number>();
  for (const e of events) byDay.set(e.date, (byDay.get(e.date) ?? 0) + e.amount);
  const points: { date: string; balance: number }[] = [];
  for (let i = 0; i <= days; i++) {
    const day = iso(addDays(now, i));
    bal += byDay.get(day) ?? 0;
    const b = round2(bal);
    points.push({ date: day, balance: b });
    if (b < lowest.balance) lowest = { date: day, balance: b };
  }
  const inflow = round2(events.filter((e) => e.amount > 0).reduce((s, e) => s + e.amount, 0));
  const outflow = round2(-events.filter((e) => e.amount < 0).reduce((s, e) => s + e.amount, 0));
  return { start: round2(startBalance), end: round2(bal), inflow, outflow, lowest, points, events };
}

/** Balance of all accounts from opening balances and every paid transaction. */
export function totalBalance(openingBalances: number[], paid: Pick<Transaction, 'kind' | 'amount' | 'status'>[]): number {
  return round2(openingBalances.reduce((s, n) => s + Number(n), 0) + paid.filter((t) => t.status === 'paid').reduce((s, t) => s + signed(t), 0));
}

// ───────────────────────── recurring / subscription detection ─────────────────────────

export interface DetectedRecurring {
  key: string; counterparty: string; kind: 'income' | 'expense'; frequency: RepeatFrequency; amount: number; count: number;
  lastDate: string; nextExpected: string; monthly: number; category_id: string | null; account_id: string | null; workspace_id: string;
  priceChange: number | null; // latest vs earlier median, e.g. 0.12 = +12 %
  stale: boolean;             // no payment for > 2 intervals → probably ended
}

const PERIODS: { f: RepeatFrequency; days: number; tol: number }[] = [
  { f: 'weekly', days: 7, tol: 2 }, { f: 'monthly', days: 30.4, tol: 5 }, { f: 'quarterly', days: 91, tol: 12 },
  { f: 'half_yearly', days: 182, tol: 20 }, { f: 'yearly', days: 365, tol: 25 },
];

/**
 * Finds payments that repeat at a regular interval with a stable amount (±15 %) but are not set up as recurring.
 * Needs at least 3 payments (2 for yearly), so one-off purchases at the same shop don't count.
 */
export function detectRecurring(txs: Transaction[], templates: RecurringTransaction[], now: Date = today()): DetectedRecurring[] {
  const known = new Set(templates.filter((r) => r.active).map((r) => `${r.workspace_id}|${r.kind}|${normName(r.counterparty)}`));
  const groups = new Map<string, Transaction[]>();
  for (const t of txs) {
    if (t.status !== 'paid' || t.kind === 'transfer' || t.recurring_id) continue;
    const name = normName(t.counterparty);
    if (name.length < 2) continue;
    const k = `${t.workspace_id}|${t.kind}|${name}`;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  const out: DetectedRecurring[] = [];
  for (const [key, list] of groups) {
    if (known.has(key) || list.length < 2) continue;
    const sorted = [...list].sort((a, b) => a.booking_date.localeCompare(b.booking_date));
    const amounts = sorted.map((t) => Number(t.amount));
    const med = median(amounts);
    if (amounts.some((a) => Math.abs(a - med) > med * 0.15 + 0.5)) {
      // allow one price change: the older and newer halves are each stable
      const last = amounts[amounts.length - 1];
      const stableTail = amounts.slice(-2).every((a) => Math.abs(a - last) <= last * 0.02 + 0.01);
      if (!stableTail || amounts.some((a) => Math.abs(a - med) > med * 0.35)) continue;
    }
    const gaps = sorted.slice(1).map((t, i) => differenceInCalendarDays(d(t.booking_date), d(sorted[i].booking_date)));
    const g = median(gaps);
    const p = PERIODS.find((x) => Math.abs(g - x.days) <= x.tol);
    if (!p) continue;
    if (sorted.length < (p.f === 'yearly' || p.f === 'half_yearly' ? 2 : 3)) continue;
    if (gaps.filter((x) => Math.abs(x - p.days) <= p.tol * 1.5).length < Math.ceil(gaps.length * 0.7)) continue;
    const lastT = sorted[sorted.length - 1];
    const lastAmt = Number(lastT.amount);
    const earlier = amounts.slice(0, -1);
    const prev = median(earlier);
    const change = prev > 0 && Math.abs(lastAmt - prev) / prev >= 0.03 ? round2((lastAmt - prev) / prev) : null;
    const next = iso(addDays(d(lastT.booking_date), Math.round(p.days)));
    out.push({
      key, counterparty: lastT.counterparty ?? key, kind: lastT.kind as 'income' | 'expense', frequency: p.f, amount: lastAmt, count: sorted.length,
      lastDate: lastT.booking_date, nextExpected: next, monthly: round2(monthlyCost(lastAmt, p.f)), category_id: lastT.category_id,
      account_id: lastT.account_id, workspace_id: lastT.workspace_id, priceChange: change,
      stale: differenceInCalendarDays(now, d(lastT.booking_date)) > p.days * 2 + p.tol,
    });
  }
  return out.sort((a, b) => Number(a.stale) - Number(b.stale) || b.monthly - a.monthly);
}

export interface SubscriptionFlag { key: string; label: string; monthly: number; reason: string; tone: 'warn' | 'info' }

/**
 * Review hints for subscriptions (active recurring expenses + detected ones): price increases and several
 * subscriptions in the same category. These are prompts to review, never a verdict that something is unnecessary.
 */
export function subscriptionFlags(templates: RecurringTransaction[], detected: DetectedRecurring[], categories: Category[]): SubscriptionFlag[] {
  const subs = [
    ...templates.filter((r) => r.active && r.kind === 'expense').map((r) => ({ key: `t:${r.id}`, label: r.counterparty, monthly: monthlyCost(Number(r.amount), r.frequency), category_id: r.category_id, change: null as number | null })),
    ...detected.filter((x) => x.kind === 'expense' && !x.stale).map((x) => ({ key: `d:${x.key}`, label: x.counterparty, monthly: x.monthly, category_id: x.category_id, change: x.priceChange })),
  ];
  const flags: SubscriptionFlag[] = [];
  for (const s of subs) if (s.change && s.change > 0) flags.push({ key: s.key, label: s.label, monthly: round2(s.monthly), reason: `Price went up ${Math.round(s.change * 100)} % on the last payment.`, tone: 'warn' });
  const byCat = new Map<string, typeof subs>();
  for (const s of subs) if (s.category_id) byCat.set(s.category_id, [...(byCat.get(s.category_id) ?? []), s]);
  for (const [cat, list] of byCat) {
    if (list.length < 2) continue;
    const name = categories.find((c) => c.id === cat)?.name ?? 'the same category';
    const total = round2(list.reduce((s, x) => s + x.monthly, 0));
    for (const s of list) flags.push({ key: `${s.key}:cat`, label: s.label, monthly: round2(s.monthly), reason: `${list.length} subscriptions in “${name}” (${total.toFixed(2).replace('.', ',')} € / month together) — do you use all of them?`, tone: 'info' });
  }
  return flags;
}

// ───────────────────────── anomalies ─────────────────────────

export interface Anomaly { id: string; kind: 'category_spike' | 'large_payment' | 'double_payment'; title: string; detail: string; amount: number; tx_id?: string }

/** Unusual spending in the current month compared with the user's own history. */
export function anomalies(txs: Transaction[], categories: Category[], now: Date = today()): Anomaly[] {
  const out: Anomaly[] = [];
  const paidExp = txs.filter((t) => t.kind === 'expense' && t.status === 'paid');
  const mFrom = iso(startOfMonth(now)), mTo = iso(endOfMonth(now));
  const inMonth = (t: Transaction, from: string, to: string) => (t.paid_at ?? t.booking_date) >= from && (t.paid_at ?? t.booking_date) <= to;
  const current = paidExp.filter((t) => inMonth(t, mFrom, mTo));
  // 1) category spikes: this month (so far) vs the average of the previous 6 months
  const cats = new Set(current.map((t) => t.category_id ?? 'none'));
  for (const c of cats) {
    const spent = current.filter((t) => (t.category_id ?? 'none') === c).reduce((s, t) => s + Number(t.amount), 0);
    const hist: number[] = [];
    for (let i = 1; i <= 6; i++) {
      const m = subMonths(now, i);
      hist.push(paidExp.filter((t) => (t.category_id ?? 'none') === c && inMonth(t, iso(startOfMonth(m)), iso(endOfMonth(m)))).reduce((s, t) => s + Number(t.amount), 0));
    }
    const active = hist.filter((x) => x > 0);
    if (active.length < 3) continue;
    const avg = hist.reduce((s, x) => s + x, 0) / hist.length;
    if (spent > avg * 1.5 && spent - avg > 50) {
      const name = c === 'none' ? 'Uncategorised' : categories.find((x) => x.id === c)?.name ?? 'Category';
      out.push({ id: `cat:${c}`, kind: 'category_spike', title: `${name} is ${Math.round((spent / avg - 1) * 100)} % above normal`, detail: `${round2(spent)} € this month vs. ${round2(avg)} € on average (last 6 months).`, amount: round2(spent - avg) });
    }
  }
  // 2) single large payments vs. the same payee's usual amount
  const byPayee = new Map<string, number[]>();
  for (const t of paidExp) { const n = normName(t.counterparty); if (n) byPayee.set(n, [...(byPayee.get(n) ?? []), Number(t.amount)]); }
  for (const t of current) {
    const hist = byPayee.get(normName(t.counterparty)) ?? [];
    if (hist.length < 4) continue;
    const med = median(hist);
    if (Number(t.amount) > med * 2.5 && Number(t.amount) - med > 50) {
      out.push({ id: `big:${t.id}`, kind: 'large_payment', title: `Unusually high payment to ${t.counterparty}`, detail: `${Number(t.amount)} € — usually about ${round2(med)} €.`, amount: Number(t.amount), tx_id: t.id });
    }
  }
  // 3) possible double payments: same payee and amount within 3 days, both paid, not part of a series
  const recent = paidExp.filter((t) => differenceInCalendarDays(now, d(t.paid_at ?? t.booking_date)) <= 45).sort((a, b) => (a.paid_at ?? a.booking_date).localeCompare(b.paid_at ?? b.booking_date));
  for (let i = 0; i < recent.length; i++) for (let j = i + 1; j < recent.length; j++) {
    const a = recent[i], b = recent[j];
    if (differenceInCalendarDays(d(b.paid_at ?? b.booking_date), d(a.paid_at ?? a.booking_date)) > 3) break;
    if (a.recurring_id || b.recurring_id || !normName(a.counterparty) || normName(a.counterparty) !== normName(b.counterparty) || Math.abs(Number(a.amount) - Number(b.amount)) > 0.005) continue;
    if (a.invoice_number && b.invoice_number && a.invoice_number !== b.invoice_number) continue;
    out.push({ id: `dup:${a.id}:${b.id}`, kind: 'double_payment', title: `Paid ${a.counterparty} twice?`, detail: `${Number(a.amount)} € on ${a.paid_at ?? a.booking_date} and ${b.paid_at ?? b.booking_date}.`, amount: Number(a.amount), tx_id: b.id });
  }
  return out;
}

// ───────────────────────── VAT overview (Germany) ─────────────────────────

export interface VatRateLine { rate: number; net: number; vat: number }
export interface VatSummary {
  from: string; to: string;
  output: { net: number; vat: number; byRate: VatRateLine[] };  // Umsatzsteuer on income
  input: { net: number; vat: number; byRate: VatRateLine[] };   // Vorsteuer on expenses
  balance: number;                                              // > 0: to pay to the Finanzamt, < 0: refund
  missingVat: number;                                           // business expenses without VAT data
}

/**
 * Sums recorded VAT by invoice date. This is an overview of what the user entered, not a VAT return:
 * it ignores reverse charge, Kleinunternehmer status, Ist-/Soll-Versteuerung differences and non-deductible VAT.
 */
export function vatSummary(txs: Transaction[], from: string, to: string): VatSummary {
  const sum = (kind: 'income' | 'expense') => {
    const lines = new Map<number, VatRateLine>();
    let net = 0, vat = 0;
    for (const t of txs) {
      if (t.kind !== kind || t.booking_date < from || t.booking_date > to || t.vat_amount == null) continue;
      const v = Number(t.vat_amount); const n = t.net_amount != null ? Number(t.net_amount) : Number(t.amount) - v;
      const r = t.vat_rate != null ? Number(t.vat_rate) : n ? Math.round((v / n) * 100) : 0;
      const l = lines.get(r) ?? { rate: r, net: 0, vat: 0 };
      l.net = round2(l.net + n); l.vat = round2(l.vat + v); lines.set(r, l);
      net += n; vat += v;
    }
    return { net: round2(net), vat: round2(vat), byRate: [...lines.values()].sort((a, b) => b.rate - a.rate) };
  };
  const output = sum('income'), input = sum('expense');
  const missingVat = txs.filter((t) => t.kind === 'expense' && t.booking_date >= from && t.booking_date <= to && t.vat_amount == null).length;
  return { from, to, output, input, balance: round2(output.vat - input.vat), missingVat };
}

/** Periods for the VAT overview: months or quarters of a year (Voranmeldungszeitraum). */
export function vatPeriods(year: number, mode: 'month' | 'quarter'): { label: string; from: string; to: string }[] {
  const n = mode === 'month' ? 12 : 4;
  return Array.from({ length: n }, (_, i) => {
    const m0 = mode === 'month' ? i : i * 3;
    const from = new Date(year, m0, 1), to = endOfMonth(new Date(year, m0 + (mode === 'month' ? 0 : 2), 1));
    return { label: mode === 'month' ? from.toLocaleString('en-GB', { month: 'short' }) : `Q${i + 1}`, from: iso(from), to: iso(to) };
  });
}

// ───────────────────────── financial health ─────────────────────────

export interface HealthMetric { key: string; label: string; value: string; score: number; hint: string }
export interface Health { score: number; metrics: HealthMetric[] }

/**
 * A simple, explainable health score (0–100) from four signals over the last 3 full months:
 * savings rate / profit margin, cash runway, overdue items and budget adherence.
 */
export function financialHealth(p: { txs: Transaction[]; balance: number; business: boolean; budgetsOver: number; budgetsTotal: number }, now: Date = today()): Health {
  const from = iso(startOfMonth(subMonths(now, 3))), to = iso(endOfMonth(subMonths(now, 1)));
  const paid = p.txs.filter((t) => t.status === 'paid' && (t.paid_at ?? t.booking_date) >= from && (t.paid_at ?? t.booking_date) <= to);
  const income = paid.filter((t) => t.kind === 'income').reduce((s, t) => s + Number(t.amount), 0);
  const expense = paid.filter((t) => t.kind === 'expense').reduce((s, t) => s + Number(t.amount), 0);
  const rate = income > 0 ? (income - expense) / income : expense > 0 ? -1 : 0;
  const monthlyExp = expense / 3;
  const runway = monthlyExp > 0 ? p.balance / monthlyExp : p.balance > 0 ? 12 : 0;
  const t0 = iso(now);
  const overdue = p.txs.filter((t) => t.status === 'open' && t.kind === 'expense' && (t.due_date ?? t.booking_date) < t0).length;
  const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
  const metrics: HealthMetric[] = [
    { key: 'rate', label: p.business ? 'Profit margin' : 'Savings rate', value: income || expense ? `${Math.round(rate * 100)} %` : '—', score: income || expense ? clamp((rate / 0.2) * 100) : 50, hint: p.business ? 'Share of revenue left after expenses (last 3 months). 20 %+ scores full.' : 'Share of income you kept (last 3 months). 20 %+ scores full.' },
    { key: 'runway', label: p.business ? 'Cash runway' : 'Emergency buffer', value: monthlyExp > 0 ? `${runway.toFixed(1).replace('.', ',')} months` : '—', score: monthlyExp > 0 ? clamp((runway / (p.business ? 3 : 6)) * 100) : 50, hint: `Balance divided by average monthly spending. ${p.business ? '3' : '6'} months scores full.` },
    { key: 'overdue', label: 'Overdue bills', value: String(overdue), score: clamp(100 - overdue * 25), hint: 'Each overdue payable costs 25 points.' },
    { key: 'budgets', label: 'Budgets kept', value: p.budgetsTotal ? `${p.budgetsTotal - p.budgetsOver} / ${p.budgetsTotal}` : '—', score: p.budgetsTotal ? clamp(((p.budgetsTotal - p.budgetsOver) / p.budgetsTotal) * 100) : 50, hint: 'Budgets not exceeded this period. No budgets = neutral.' },
  ];
  const weights = [0.35, 0.3, 0.2, 0.15];
  return { score: clamp(metrics.reduce((s, m, i) => s + m.score * weights[i], 0)), metrics };
}

// ───────────────────────── accountant export ─────────────────────────

/** Rows for the accountant (Steuerberater) export — one line per income/expense with net/VAT split. */
export function accountantRows(txs: Transaction[], lookup: { category: (id: string | null) => string; account: (id: string | null) => string; workspace: (id: string) => string; hasDocument: (id: string) => boolean }) {
  return txs
    .filter((t) => t.kind !== 'transfer')
    .sort((a, b) => a.booking_date.localeCompare(b.booking_date))
    .map((t) => {
      const v = t.vat_amount != null ? Number(t.vat_amount) : null;
      return {
        Belegdatum: t.booking_date, Bezahlt_am: t.paid_at ?? '', Art: t.kind === 'income' ? 'Einnahme' : 'Ausgabe', Status: t.status === 'paid' ? 'bezahlt' : 'offen',
        Geschaeftspartner: t.counterparty ?? '', Beschreibung: t.description ?? '', Rechnungsnummer: t.invoice_number ?? '', Kategorie: lookup.category(t.category_id),
        Netto: t.net_amount != null ? Number(t.net_amount) : v != null ? round2(Number(t.amount) - v) : '', USt_Satz: t.vat_rate ?? '', USt_Betrag: v ?? '', Brutto: Number(t.amount),
        Waehrung: t.currency, Konto: lookup.account(t.account_id), Bereich: lookup.workspace(t.workspace_id), Beleg_vorhanden: lookup.hasDocument(t.id) ? 'ja' : 'nein',
      };
    });
}
