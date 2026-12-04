import { describe, expect, it } from 'vitest';
import { avgMonthlyExpenses, goalProgress, netWorth, payoff } from './wealth';
import type { BalanceItem, GoalContribution, SavingsGoal, Transaction } from '../types';

const item = (p: Partial<BalanceItem>): BalanceItem => ({ id: 'i', workspace_id: 'w', side: 'asset', category: 'other', name: 'x', value: 0, currency: 'EUR', interest_rate: null, monthly_payment: null, valued_at: '2026-12-01', notes: null, archived: false, created_at: '', updated_at: '', ...p });
const goal = (p: Partial<SavingsGoal>): SavingsGoal => ({ id: 'g', workspace_id: 'w', kind: 'goal', name: 'Trip', target_amount: 1200, target_date: null, account_id: null, starting_amount: 0, color: 'sage', notes: null, archived: false, achieved_at: null, created_at: '', updated_at: '', ...p });
const contrib = (amount: number, on: string): GoalContribution => ({ id: on, goal_id: 'g', workspace_id: 'w', amount, contributed_on: on, note: null, created_at: '' });
const now = new Date(2026, 11, 4);

describe('net worth', () => {
  it('adds accounts and assets, subtracts debts and overdrafts, ignores archived items', () => {
    const nw = netWorth([item({ value: 10000, category: 'investment' }), item({ side: 'liability', category: 'loan', value: 8000 }), item({ value: 999, archived: true })], [2500, -300]);
    expect(nw).toMatchObject({ assets: 12500, liabilities: 8300, net: 4200, accounts: 2200 });
    expect(nw.byCategory[0]).toEqual({ side: 'asset', category: 'Investments', value: 10000 });
  });
});

describe('debt payoff', () => {
  it('uses the annuity formula with interest', () => {
    const p = payoff(8000, 250, 4.9, now)!;
    expect(p.months).toBe(35);
    expect(p.interest).toBeGreaterThan(500);
    expect(p.interest).toBeLessThan(700);
    expect(payoff(1000, 100, 0, now)).toMatchObject({ months: 10, interest: 0, date: '2027-10-04' });
    expect(payoff(100000, 300, 6, now)).toBeNull(); // payment below monthly interest
  });
});

describe('goal progress', () => {
  it('tracks contributions, pace and whether the goal is on track', () => {
    const g = goal({ target_date: '2027-06-01', starting_amount: 200 });
    const p = goalProgress(g, [contrib(150, '2026-10-05'), contrib(150, '2026-11-05'), contrib(150, '2026-12-01')], null, now);
    expect(p).toMatchObject({ saved: 650, remaining: 550, pace: 150, achieved: false });
    expect(p.monthlyNeeded).toBe(91.67);
    expect(p.state).toBe('on_track');
    expect(p.eta).toBe('2027-04-04'); // 550 € left at 150 € a month → 4 months
    expect(goalProgress(g, [], null, now).state).toBe('behind');
  });
  it('uses a linked account balance and marks done/overdue', () => {
    expect(goalProgress(goal({ account_id: 'a' }), [contrib(5, '2026-12-01')], 1300, now)).toMatchObject({ saved: 1300, achieved: true, state: 'done', pct: 1 });
    expect(goalProgress(goal({ target_date: '2026-11-01' }), [], null, now).state).toBe('overdue');
    expect(goalProgress(goal({}), [], null, now).state).toBe('no_date');
  });
  it('averages monthly expenses over full months', () => {
    const tx = (amount: number, booking_date: string) => ({ kind: 'expense', status: 'paid', amount, booking_date, paid_at: null } as unknown as Transaction);
    expect(avgMonthlyExpenses([tx(600, '2026-06-10'), tx(1200, '2026-11-30'), tx(999, '2026-12-01'), tx(5000, '2026-05-31')], 6, now)).toBe(300);
  });
});
