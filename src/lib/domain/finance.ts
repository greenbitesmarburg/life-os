import { endOfMonth, format, startOfMonth, subMonths } from 'date-fns';
import type { Account, Budget, Category, Transaction } from '../types';
import { d, iso, today } from './dates';
import { round2 } from './money';

export interface MonthTotals { month: string; label: string; income: number; expense: number; net: number }

/** Paid income/expense per month for the last `months` months (transfers excluded). */
export function monthlySeries(txs: Transaction[], months = 12, now: Date = today()): MonthTotals[] {
  const out: MonthTotals[] = [];
  for (let i = months - 1; i >= 0; i--) {
    const m = subMonths(startOfMonth(now), i);
    out.push({ month: format(m, 'yyyy-MM'), label: format(m, 'MMM yy'), income: 0, expense: 0, net: 0 });
  }
  const idx = new Map(out.map((o, i) => [o.month, i]));
  for (const t of txs) {
    if (t.kind === 'transfer' || t.status !== 'paid') continue;
    const i = idx.get((t.paid_at ?? t.booking_date).slice(0, 7));
    if (i == null) continue;
    if (t.kind === 'income') out[i].income += Number(t.amount);
    else out[i].expense += Number(t.amount);
  }
  for (const o of out) { o.income = round2(o.income); o.expense = round2(o.expense); o.net = round2(o.income - o.expense); }
  return out;
}

export function inRange(t: Transaction, from: string, to: string): boolean {
  const day = t.status === 'paid' ? t.paid_at ?? t.booking_date : t.booking_date;
  return day >= from && day <= to;
}

export function monthRange(month: Date = today()): { from: string; to: string } {
  return { from: iso(startOfMonth(month)), to: iso(endOfMonth(month)) };
}

export interface Totals { income: number; expense: number; net: number; payables: number; receivables: number; overduePayables: number; overdueReceivables: number }

export function totals(txs: Transaction[], from: string, to: string, now: Date = today()): Totals {
  let income = 0, expense = 0, payables = 0, receivables = 0, overduePayables = 0, overdueReceivables = 0;
  const t0 = iso(now);
  for (const t of txs) {
    if (t.kind === 'transfer') continue;
    const amt = Number(t.amount);
    if (t.status === 'paid') {
      if (!inRange(t, from, to)) continue;
      if (t.kind === 'income') income += amt; else expense += amt;
    } else {
      const due = t.due_date ?? t.booking_date;
      if (t.kind === 'income') { receivables += amt; if (due < t0) overdueReceivables += amt; }
      else { payables += amt; if (due < t0) overduePayables += amt; }
    }
  }
  return { income: round2(income), expense: round2(expense), net: round2(income - expense), payables: round2(payables), receivables: round2(receivables), overduePayables: round2(overduePayables), overdueReceivables: round2(overdueReceivables) };
}

export function byCategory(txs: Transaction[], categories: Category[], kind: 'income' | 'expense', from: string, to: string): { id: string | null; name: string; value: number; color: string }[] {
  const map = new Map<string | null, number>();
  for (const t of txs) {
    if (t.kind !== kind || t.status !== 'paid' || !inRange(t, from, to)) continue;
    map.set(t.category_id, (map.get(t.category_id) ?? 0) + Number(t.amount));
  }
  const cat = new Map(categories.map((c) => [c.id, c]));
  return [...map.entries()]
    .map(([id, value]) => ({ id, name: id ? cat.get(id)?.name ?? 'Other' : 'Uncategorised', value: round2(value), color: id ? cat.get(id)?.color ?? 'slate' : 'slate' }))
    .sort((a, b) => b.value - a.value);
}

export interface BudgetLine { budget: Budget; name: string; limit: number; spent: number; pct: number; state: 'ok' | 'warn' | 'over' }

export function budgetVsActual(budgets: Budget[], txs: Transaction[], categories: Category[], now: Date = today()): BudgetLine[] {
  const cat = new Map(categories.map((c) => [c.id, c]));
  return budgets.map((b) => {
    const from = b.period === 'monthly' ? iso(startOfMonth(now)) : `${now.getFullYear()}-01-01`;
    const to = b.period === 'monthly' ? iso(endOfMonth(now)) : `${now.getFullYear()}-12-31`;
    const spent = round2(
      txs
        .filter((t) => t.workspace_id === b.workspace_id && t.kind === 'expense' && t.status === 'paid' && inRange(t, from, to) && (b.category_id == null || t.category_id === b.category_id))
        .reduce((s, t) => s + Number(t.amount), 0),
    );
    const pct = b.amount > 0 ? spent / Number(b.amount) : 0;
    return { budget: b, name: b.category_id ? cat.get(b.category_id)?.name ?? 'Category' : 'Total spending', limit: Number(b.amount), spent, pct, state: pct > 1 ? 'over' : pct > 0.8 ? 'warn' : 'ok' };
  });
}

export function accountBalances(accounts: Account[], txs: Transaction[]): { account: Account; balance: number }[] {
  return accounts.map((a) => {
    let bal = Number(a.opening_balance);
    for (const t of txs) {
      if (t.status !== 'paid') continue;
      const amt = Number(t.amount);
      if (t.kind === 'income' && t.account_id === a.id) bal += amt;
      if (t.kind === 'expense' && t.account_id === a.id) bal -= amt;
      if (t.kind === 'transfer') { if (t.account_id === a.id) bal -= amt; if (t.to_account_id === a.id) bal += amt; }
    }
    return { account: a, balance: round2(bal) };
  });
}

/** Possible duplicates of a new transaction among existing ones (same counterparty+amount within 3 days, or same invoice number). */
export function findDuplicates(
  draft: { amount: number; booking_date: string; counterparty: string | null; invoice_number: string | null; kind: string; workspace_id: string },
  existing: Transaction[],
): Transaction[] {
  const cp = (draft.counterparty ?? '').trim().toLowerCase();
  const inv = (draft.invoice_number ?? '').trim().toLowerCase();
  const day = d(draft.booking_date).getTime();
  return existing.filter((t) => {
    if (t.workspace_id !== draft.workspace_id || t.kind !== draft.kind) return false;
    if (inv && (t.invoice_number ?? '').trim().toLowerCase() === inv && (t.counterparty ?? '').trim().toLowerCase() === cp) return true;
    const near = Math.abs(d(t.booking_date).getTime() - day) <= 3 * 86400000;
    return near && Math.abs(Number(t.amount) - draft.amount) < 0.005 && (t.counterparty ?? '').trim().toLowerCase() === cp && cp !== '';
  });
}

const words = (s: string | null | undefined) => new Set((s ?? '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 2));

/**
 * Open bills/receivables that a payment or receipt most likely settles: same workspace and kind, still open,
 * same amount (±1 cent). Ranked by name overlap with the counterparty/description, then by earliest due date.
 */
export function findOpenMatches(
  payment: { amount: number; kind: string; workspace_id: string; counterparty?: string | null; text?: string | null },
  open: Transaction[],
): Transaction[] {
  const mine = words(`${payment.counterparty ?? ''} ${payment.text ?? ''}`);
  const score = (t: Transaction) => [...words(`${t.counterparty ?? ''} ${t.description ?? ''}`)].filter((w) => mine.has(w)).length;
  return open
    .filter((t) => t.status === 'open' && t.workspace_id === payment.workspace_id && t.kind === payment.kind && Math.abs(Number(t.amount) - payment.amount) < 0.011)
    .sort((a, b) => score(b) - score(a) || (a.due_date ?? a.booking_date).localeCompare(b.due_date ?? b.booking_date));
}
