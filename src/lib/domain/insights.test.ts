import { describe, expect, it } from 'vitest';
import { anomalies, detectRecurring, financialHealth, forecast, subscriptionFlags, totalBalance, vatSummary, vatPeriods } from './insights';
import type { RecurringTransaction, Transaction } from '../types';

let n = 0;
const tx = (p: Partial<Transaction>): Transaction => ({
  id: `t${++n}`, workspace_id: 'w', kind: 'expense', status: 'paid', amount: 10, net_amount: null, vat_amount: null, vat_rate: null, currency: 'EUR',
  booking_date: '2026-11-01', due_date: null, paid_at: null, counterparty: null, description: null, invoice_number: null, category_id: null,
  account_id: 'a', to_account_id: null, payment_method: null, recurring_id: null, contract_id: null, import_hash: null, source: 'manual',
  created_at: '', updated_at: '', ...p,
} as Transaction);
const now = new Date(2026, 11, 4); // 4 Dec 2026

describe('forecast', () => {
  it('adds open items and future recurring payments, counting overdue items today', () => {
    const rec: RecurringTransaction = { id: 'r', workspace_id: 'w', contract_id: null, category_id: null, account_id: 'a', kind: 'expense', counterparty: 'Rent', description: null, amount: 900, currency: 'EUR', payment_method: null, frequency: 'monthly', start_date: '2026-01-01', end_date: null, auto_paid: true, active: true, generated_until: '2026-12-01' };
    const f = forecast(2000, [
      tx({ status: 'open', amount: 100, due_date: '2026-11-20' }),          // overdue → today
      tx({ status: 'open', kind: 'income', amount: 500, due_date: '2026-12-20' }),
      tx({ status: 'open', amount: 50, due_date: '2027-03-01' }),           // beyond 30 days
    ], [rec], 30, now);
    expect(f.events.map((e) => [e.date, e.amount, e.source])).toEqual([['2026-12-04', -100, 'overdue'], ['2026-12-20', 500, 'open'], ['2027-01-01', -900, 'recurring']]);
    expect(f.end).toBe(1500);
    expect(f.lowest).toEqual({ date: '2027-01-01', balance: 1500 });
    expect(f.points).toHaveLength(31);
  });
  it('total balance counts paid items only', () => {
    expect(totalBalance([100, 50], [tx({ amount: 30 }), tx({ kind: 'income', amount: 80 }), tx({ status: 'open', amount: 999 }), tx({ kind: 'transfer', amount: 40 })])).toBe(200);
  });
});

describe('recurring detection', () => {
  const monthly = (name: string, amounts: number[], start = 6) => amounts.map((a, i) => tx({ counterparty: name, amount: a, booking_date: `2026-${String(start + i).padStart(2, '0')}-03` }));
  it('finds a monthly subscription and its price increase', () => {
    const found = detectRecurring([...monthly('Netflix GmbH', [12.99, 12.99, 12.99, 12.99, 15.99, 15.99])], [], now);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ frequency: 'monthly', amount: 15.99, count: 6, stale: false });
    expect(found[0].priceChange).toBeGreaterThan(0.2);
  });
  it('ignores irregular shopping, known series and ended subscriptions are marked stale', () => {
    const shop = [tx({ counterparty: 'REWE', amount: 23, booking_date: '2026-10-01' }), tx({ counterparty: 'REWE', amount: 87, booking_date: '2026-10-04' }), tx({ counterparty: 'REWE', amount: 41, booking_date: '2026-10-20' })];
    const known = monthly('Spotify', [9.99, 9.99, 9.99, 9.99]);
    const tpl = [{ workspace_id: 'w', kind: 'expense', counterparty: 'spotify', active: true } as RecurringTransaction];
    const ended = monthly('Gym', [30, 30, 30], 3); // Mar–May
    const found = detectRecurring([...shop, ...known, ...ended], tpl, now);
    expect(found.map((f) => [f.counterparty, f.stale])).toEqual([['Gym', true]]);
  });
  it('flags several subscriptions in one category', () => {
    const det = detectRecurring([...monthly('Netflix', [13, 13, 13], 9).map((t) => ({ ...t, category_id: 'c' })), ...monthly('Disney', [9, 9, 9], 9).map((t) => ({ ...t, category_id: 'c' }))], [], now);
    const flags = subscriptionFlags([], det, [{ id: 'c', name: 'Streaming' } as never]);
    expect(flags.filter((f) => f.reason.includes('Streaming'))).toHaveLength(2);
  });
});

describe('anomalies', () => {
  it('spots a category spike, a large payment and a double payment', () => {
    const hist = [6, 7, 8, 9, 10, 11].map((m) => tx({ category_id: 'food', counterparty: 'Market', amount: 100, booking_date: `2026-${String(m).padStart(2, '0')}-10` }));
    const cur = [tx({ category_id: 'food', counterparty: 'Market', amount: 400, booking_date: '2026-12-02' })];
    const dup = [tx({ counterparty: 'Telekom', amount: 39.9, booking_date: '2026-12-01' }), tx({ counterparty: 'Telekom', amount: 39.9, booking_date: '2026-12-03' })];
    const a = anomalies([...hist, ...cur, ...dup], [{ id: 'food', name: 'Groceries' } as never], now);
    expect(a.map((x) => x.kind).sort()).toEqual(['category_spike', 'double_payment', 'large_payment']);
    expect(a.find((x) => x.kind === 'category_spike')!.title).toContain('Groceries');
  });
});

describe('VAT and health', () => {
  it('sums output and input VAT by rate', () => {
    const v = vatSummary([
      tx({ kind: 'income', amount: 119, net_amount: 100, vat_amount: 19, vat_rate: 19, booking_date: '2026-11-05' }),
      tx({ amount: 107, net_amount: 100, vat_amount: 7, vat_rate: 7, booking_date: '2026-11-06' }),
      tx({ amount: 50, booking_date: '2026-11-07' }),
      tx({ kind: 'income', amount: 119, vat_amount: 19, booking_date: '2026-12-05' }),
    ], '2026-11-01', '2026-11-30');
    expect(v.output.vat).toBe(19);
    expect(v.input.byRate).toEqual([{ rate: 7, net: 100, vat: 7 }]);
    expect(v.balance).toBe(12);
    expect(v.missingVat).toBe(1);
    expect(vatPeriods(2026, 'quarter')[3]).toEqual({ label: 'Q4', from: '2026-10-01', to: '2026-12-31' });
  });
  it('scores health from savings, runway, overdue and budgets', () => {
    const txs = [9, 10, 11].flatMap((m) => [tx({ kind: 'income', amount: 3000, booking_date: `2026-${String(m).padStart(2, '0')}-01` }), tx({ amount: 2400, booking_date: `2026-${String(m).padStart(2, '0')}-02` })]);
    const h = financialHealth({ txs, balance: 14400, business: false, budgetsOver: 0, budgetsTotal: 2 }, now);
    expect(h.metrics.map((m) => m.score)).toEqual([100, 100, 100, 100]);
    expect(h.score).toBe(100);
    const bad = financialHealth({ txs: [...txs, tx({ status: 'open', due_date: '2026-11-01' })], balance: 0, business: true, budgetsOver: 1, budgetsTotal: 2 }, now);
    expect(bad.score).toBeLessThan(70);
  });
});
