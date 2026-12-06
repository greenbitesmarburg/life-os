import { describe, expect, it } from 'vitest';
import type { Transaction } from '../types';
import {
  aging, attention, byContact, contactFor, elapsed, kpis, level, monthlyPnl, normaliseAccess, periodLabel, periodRange, periodStart,
  pipeline, presetOf, probability, progress, toCsv, weighted, type CrmActivity, type Deal,
} from './business';

const tx = (p: Partial<Transaction> & { contact_id?: string | null }): Transaction => ({
  id: Math.random().toString(36), workspace_id: 'w1', kind: 'income', status: 'paid', amount: 100, net_amount: null, vat_amount: null, vat_rate: null,
  currency: 'EUR', booking_date: '2026-11-10', due_date: null, paid_at: null, counterparty: null, description: null, invoice_number: null,
  category_id: null, account_id: null, to_account_id: null, payment_method: null, recurring_id: null, contract_id: null, import_hash: null,
  source: 'manual', created_at: '2026-11-10T00:00:00Z', ...p,
} as Transaction);
const deal = (p: Partial<Deal>): Deal => ({
  id: Math.random().toString(36), workspace_id: 'w1', contact_id: null, title: 'D', value: 1000, currency: 'EUR', stage: 'lead', probability: null,
  expected_close: null, owner_id: null, source: null, lost_reason: null, notes: null, closed_at: null, position: 0,
  created_at: '2026-11-01T00:00:00Z', updated_at: '2026-11-01T00:00:00Z', ...p,
});
const NOW = new Date(2026, 11, 6, 12);

describe('pipeline', () => {
  it('weights deals by stage or their own probability', () => {
    expect(probability({ stage: 'proposal', probability: null })).toBe(50);
    expect(probability({ stage: 'proposal', probability: 80 })).toBe(80);
    expect(probability({ stage: 'won', probability: 10 })).toBe(100);
    expect(weighted({ stage: 'negotiation', probability: null, value: 2000 })).toBe(1500);
    const p = pipeline([deal({ stage: 'lead', value: 500 }), deal({ stage: 'lead', value: 500 }), deal({ stage: 'won', value: 900 })]);
    expect(p.find((s) => s.stage === 'lead')).toMatchObject({ count: 2, value: 1000, weighted: 100 });
  });
  it('flags overdue and idle deals', () => {
    const late = deal({ expected_close: '2026-12-01', updated_at: '2026-12-05T00:00:00Z' });
    const idle = deal({ updated_at: '2026-11-01T00:00:00Z' });
    const busy = deal({ updated_at: '2026-11-01T00:00:00Z' });
    const acts: CrmActivity[] = [{ id: 'a', workspace_id: 'w1', contact_id: null, deal_id: busy.id, kind: 'call', summary: 'x', happened_at: '2026-12-04T10:00:00Z', task_id: null, created_by: null, created_at: '' }];
    const r = attention([late, idle, busy, deal({ stage: 'won', updated_at: '2026-01-01T00:00:00Z' })], acts, NOW);
    expect(r.map((x) => x.deal.id)).toEqual([late.id, idle.id]);
    expect(r[1].reason).toMatch(/no activity for 3\d days/);
  });
});

describe('periods', () => {
  it('finds starts, ranges and labels', () => {
    expect(periodRange(periodStart(NOW, 'quarter'), 'quarter')).toEqual({ from: '2026-10-01', to: '2026-12-31' });
    expect(periodRange('2026-02-01', 'month').to).toBe('2026-02-28');
    expect(periodLabel('2026-10-01', 'quarter')).toBe('Q4 2026');
    expect(elapsed({ from: '2026-12-01', to: '2026-12-31' }, NOW)).toBeCloseTo(6 / 31);
  });
});

describe('KPIs and targets', () => {
  const range = { from: '2026-10-01', to: '2026-12-31' };
  const data = {
    transactions: [
      tx({ amount: 3000, paid_at: '2026-11-02' }), tx({ kind: 'expense', amount: 1000, booking_date: '2026-10-15' }),
      tx({ amount: 999, currency: 'USD' }), tx({ amount: 500, status: 'open' }), tx({ kind: 'transfer', amount: 50 }), tx({ amount: 700, booking_date: '2026-09-30' }),
    ],
    deals: [deal({ stage: 'won', value: 2000, closed_at: '2026-11-20T00:00:00Z' }), deal({ stage: 'lost', closed_at: '2026-11-21T00:00:00Z' }), deal({ stage: 'proposal', value: 4000 })],
    contacts: [{ relation: 'customer' as const, created_at: '2026-10-05T00:00:00Z' }, { relation: 'lead' as const, created_at: '2026-10-05T00:00:00Z' }],
  };
  it('computes cash-basis KPIs in one currency', () => {
    expect(kpis(data, range)).toEqual({ revenue: 3000, expenses: 1000, profit: 2000, margin: 66.67, won_value: 2000, deals_won: 1, win_rate: 50, new_customers: 1, pipeline_value: 4000 });
    expect(kpis(data, range, 'USD').revenue).toBe(999);
    expect(kpis({ transactions: [], deals: [], contacts: [] }, range).margin).toBeNull();
  });
  it('judges the pace of a target', () => {
    expect(progress('revenue', 3000, 10000, 0.3)).toEqual({ pct: 30, state: 'on_track' });
    expect(progress('revenue', 1000, 10000, 0.5).state).toBe('behind');
    expect(progress('revenue', 12000, 10000, 0.5).state).toBe('done');
    expect(progress('expenses', 9000, 10000, 0.5).state).toBe('behind');
    expect(progress('expenses', 11000, 10000, 1).state).toBe('over');
    expect(progress('win_rate', null, 40, 0.5).state).toBe('none');
  });
});

describe('reports', () => {
  it('builds a monthly P&L per workspace and in total', () => {
    const t = [tx({ amount: 100, booking_date: '2026-12-02' }), tx({ workspace_id: 'w2', kind: 'expense', amount: 40, booking_date: '2026-12-03' }), tx({ workspace_id: 'w3', amount: 1 })];
    const r = monthlyPnl(t, ['w1', 'w2'], 2, NOW);
    expect(r.months).toEqual(['2026-11', '2026-12']);
    expect(r.total[1]).toMatchObject({ income: 100, expense: 40, profit: 60 });
    expect(r.rows.w2[1].profit).toBe(-40);
  });
  it('ages open items', () => {
    const r = aging([tx({ status: 'open', amount: 10, due_date: '2026-12-10' }), tx({ status: 'open', amount: 20, due_date: '2026-11-01' }), tx({ status: 'open', kind: 'expense', amount: 5, due_date: '2026-08-01' })], NOW);
    expect(r.receivable).toEqual([10, 0, 20, 0, 0]);
    expect(r.payable).toEqual([0, 0, 0, 0, 5]);
  });
  it('matches payments to customers by link or name', () => {
    const contacts = [{ id: 'c1', workspace_id: 'w1', name: 'Anna Schmidt', company: 'Schmidt Bau GmbH' }];
    expect(contactFor({ counterparty: 'SCHMIDT BAU', workspace_id: 'w1' }, contacts)).toBe('c1');
    expect(contactFor({ counterparty: 'Schmidt Bau', workspace_id: 'w2' }, contacts)).toBeNull();
    const rows = byContact([tx({ counterparty: 'Schmidt Bau GmbH', amount: 300 }), tx({ contact_id: 'c1', status: 'open', amount: 50, due_date: '2026-11-01' }), tx({ counterparty: 'Walk-in', amount: 20 })], contacts, 'income', { from: '2026-11-01', to: '2026-11-30' }, NOW);
    expect(rows[0]).toMatchObject({ contactId: 'c1', name: 'Schmidt Bau GmbH', paid: 300, open: 50, overdue: 50, count: 2 });
    expect(rows[1].name).toBe('Walk-in');
    expect(toCsv([{ a: 'x;y', b: 1 }])).toBe('a;b\r\n"x;y";1');
  });
});

describe('roles', () => {
  it('caps the role per area and never raises it', () => {
    expect(level('viewer', { finance: 'write' }, 'finance')).toBe('read');
    expect(level('editor', { finance: 'read' }, 'finance')).toBe('read');
    expect(level('editor', { crm: 'none' }, 'crm')).toBe('none');
    expect(level('owner', { crm: 'none' }, 'crm')).toBe('write');
  });
  it('recognises presets and stores only real limits', () => {
    expect(presetOf('editor', {})).toBe('editor');
    expect(presetOf('editor', { finance: 'write', documents: 'write', contracts: 'read', planning: 'none', crm: 'none', automations: 'none' })).toBe('accountant');
    expect(presetOf('editor', { finance: 'read' })).toBe('custom');
    expect(normaliseAccess('editor', { finance: 'write', crm: 'none' })).toEqual({ crm: 'none' });
    expect(normaliseAccess('viewer', { finance: 'write', crm: 'read', planning: 'none' })).toEqual({ planning: 'none' });
  });
});
