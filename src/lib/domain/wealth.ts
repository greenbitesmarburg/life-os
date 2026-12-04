/** Net worth, debts and savings goals (Phase 2 · increment 2). Pure functions, unit-tested. */
import { addMonths, differenceInCalendarMonths, startOfMonth, subMonths } from 'date-fns';
import type { BalanceCategory, BalanceItem, GoalContribution, SavingsGoal, Transaction } from '../types';
import { d, iso, today } from './dates';
import { round2 } from './money';

export const CATEGORY_LABEL: Record<BalanceCategory, string> = {
  cash: 'Cash', savings: 'Savings', investment: 'Investments', pension: 'Pension', property: 'Property', vehicle: 'Vehicle',
  business_asset: 'Business equipment', receivable: 'Money owed to me', other: 'Other',
  loan: 'Loan', mortgage: 'Mortgage', credit_card: 'Credit card', tax: 'Tax owed', leasing: 'Leasing',
};
export const ASSET_CATEGORIES: BalanceCategory[] = ['savings', 'investment', 'pension', 'property', 'vehicle', 'business_asset', 'cash', 'receivable', 'other'];
export const LIABILITY_CATEGORIES: BalanceCategory[] = ['loan', 'mortgage', 'credit_card', 'leasing', 'tax', 'other'];

export interface NetWorth { assets: number; liabilities: number; net: number; accounts: number; byCategory: { side: 'asset' | 'liability'; category: string; value: number }[] }

/** Account balances count as assets when positive and as a liability when overdrawn. */
export function netWorth(items: BalanceItem[], accountBalances: number[]): NetWorth {
  const live = items.filter((i) => !i.archived);
  const acc = accountBalances.reduce((s, b) => s + b, 0);
  const accPos = accountBalances.filter((b) => b > 0).reduce((s, b) => s + b, 0);
  const accNeg = -accountBalances.filter((b) => b < 0).reduce((s, b) => s + b, 0);
  const assets = round2(accPos + live.filter((i) => i.side === 'asset').reduce((s, i) => s + Number(i.value), 0));
  const liabilities = round2(accNeg + live.filter((i) => i.side === 'liability').reduce((s, i) => s + Number(i.value), 0));
  const cats = new Map<string, { side: 'asset' | 'liability'; category: string; value: number }>();
  const add = (side: 'asset' | 'liability', category: string, v: number) => { const k = `${side}:${category}`; const c = cats.get(k) ?? { side, category, value: 0 }; c.value = round2(c.value + v); cats.set(k, c); };
  if (accPos) add('asset', 'Bank & cash accounts', accPos);
  if (accNeg) add('liability', 'Overdrawn accounts', accNeg);
  for (const i of live) add(i.side, CATEGORY_LABEL[i.category], Number(i.value));
  return { assets, liabilities, net: round2(assets - liabilities), accounts: round2(acc), byCategory: [...cats.values()].sort((a, b) => b.value - a.value) };
}

/**
 * Months until a debt is paid off with a fixed monthly payment and yearly interest rate (annuity formula).
 * Returns null when the payment doesn't even cover the interest.
 */
export function payoff(balance: number, monthlyPayment: number | null, ratePct: number | null, now: Date = today()): { months: number; date: string; interest: number } | null {
  if (!monthlyPayment || monthlyPayment <= 0 || balance <= 0) return null;
  const r = (ratePct ?? 0) / 100 / 12;
  let months: number;
  if (r === 0) months = Math.ceil(balance / monthlyPayment);
  else {
    if (monthlyPayment <= balance * r) return null;
    months = Math.ceil(-Math.log(1 - (r * balance) / monthlyPayment) / Math.log(1 + r));
  }
  // exact total interest by simulating (last payment is smaller)
  let b = balance, interest = 0;
  for (let i = 0; i < months; i++) { const int = b * r; interest += int; b = b + int - monthlyPayment; }
  return { months, date: iso(addMonths(now, months)), interest: round2(interest) };
}

export interface GoalProgress {
  saved: number; pct: number; remaining: number; achieved: boolean;
  monthlyNeeded: number | null;    // to reach the target by target_date
  pace: number;                    // average monthly saving over the last 3 months
  eta: string | null;              // projected date at current pace
  state: 'done' | 'on_track' | 'behind' | 'no_date' | 'overdue';
}

export function goalProgress(g: SavingsGoal, contributions: GoalContribution[], accountBalance: number | null, now: Date = today()): GoalProgress {
  const mine = contributions.filter((c) => c.goal_id === g.id);
  const saved = round2(g.account_id && accountBalance != null ? accountBalance : Number(g.starting_amount) + mine.reduce((s, c) => s + Number(c.amount), 0));
  const target = Number(g.target_amount);
  const remaining = round2(Math.max(0, target - saved));
  const achieved = saved >= target;
  const since = iso(startOfMonth(subMonths(now, 2)));
  const recent = mine.filter((c) => c.contributed_on >= since).reduce((s, c) => s + Number(c.amount), 0);
  const pace = round2(recent / 3);
  const monthsLeft = g.target_date ? differenceInCalendarMonths(d(g.target_date), now) : null;
  const monthlyNeeded = !achieved && monthsLeft != null ? round2(monthsLeft > 0 ? remaining / monthsLeft : remaining) : null;
  const eta = achieved ? null : pace > 0 ? iso(addMonths(now, Math.ceil(remaining / pace))) : null;
  const state: GoalProgress['state'] = achieved ? 'done'
    : g.target_date && g.target_date < iso(now) ? 'overdue'
    : monthlyNeeded == null ? 'no_date'
    : pace >= monthlyNeeded * 0.95 ? 'on_track' : 'behind';
  return { saved, pct: target > 0 ? Math.min(1, Math.max(0, saved / target)) : 0, remaining, achieved, monthlyNeeded, pace, eta, state };
}

/** Average monthly spending over the last `months` full months (paid expenses), the base for an emergency fund. */
export function avgMonthlyExpenses(txs: Transaction[], months = 6, now: Date = today()): number {
  const from = iso(startOfMonth(subMonths(now, months))), to = iso(startOfMonth(now));
  const sum = txs.filter((t) => t.kind === 'expense' && t.status === 'paid' && (t.paid_at ?? t.booking_date) >= from && (t.paid_at ?? t.booking_date) < to).reduce((s, t) => s + Number(t.amount), 0);
  return round2(sum / months);
}

/** First day of the month as YYYY-MM-DD (snapshot key). */
export const monthKey = (now: Date = today()) => iso(startOfMonth(now));
