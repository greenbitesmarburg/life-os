import { describe, expect, it } from 'vitest';
import type { Contract } from '../types';
import {
  cancellationLetter, describeRule, eventsFor, isoWeek, matches, paymentReminderLetter, render, retryDelayMs, triggerEvents, validateRule,
  webhookEvent, webhookUrlProblem, type Rule, type Snapshot,
} from './automation';

const now = new Date(2026, 11, 6, 10, 0); // Sunday 6 Dec 2026, local time
const W = 'w1';
const tx = (id: string, kind: 'income' | 'expense', due: string, amount = 50, counterparty = 'Stadtwerke', status: 'open' | 'paid' = 'open') =>
  ({ id, workspace_id: W, kind, status, amount, currency: 'EUR', due_date: due, booking_date: '2026-11-01', counterparty, description: null, invoice_number: kind === 'income' ? 'R-1001' : null, category_id: 'c1' });
const snap: Snapshot = {
  transactions: [
    tx('t1', 'expense', '2026-12-08'),                 // due in 2 days
    tx('t2', 'expense', '2026-12-20'),                 // due in 14 days
    tx('t3', 'expense', '2026-12-01', 120, 'Vodafone'), // 5 days overdue
    tx('t4', 'income', '2026-11-20', 300, 'Kunde GmbH'), // customer 16 days late
    tx('t5', 'income', '2026-12-03', 80, 'Kunde AG'),  // 3 days late
    tx('t6', 'expense', '2026-12-07', 9, 'Paid', 'paid'),
    { ...tx('t7', 'expense', '2026-12-07'), workspace_id: 'other' },
  ],
  categories: [{ id: 'c1', name: 'Utilities' }],
  tasks: [
    { id: 'k1', workspace_id: W, title: 'Steuer', status: 'todo', priority: 'high', due_at: '2026-12-03T09:00:00Z', category_id: null },
    { id: 'k2', workspace_id: W, title: 'Done', status: 'done', priority: 'low', due_at: '2026-12-01T09:00:00Z', category_id: null },
  ],
  documents: [
    { id: 'd1', workspace_id: W, title: 'Rechnung', doc_type: 'invoice', created_at: '2026-12-05T12:00:00Z' },
    { id: 'd2', workspace_id: W, title: 'Old', doc_type: 'letter', created_at: '2026-10-01T12:00:00Z' },
  ],
};
const rule = (trigger: Rule['trigger'], params: Rule['params'] = {}, conditions: Rule['conditions'] = []): Rule =>
  ({ id: 'r1', workspace_id: W, name: 'R', enabled: true, trigger, params, conditions, actions: [{ type: 'notify' }], last_run_at: null, created_at: '2026-11-01T00:00:00Z' });

describe('triggers', () => {
  it('finds bills due soon and overdue bills in the workspace only', () => {
    expect(triggerEvents(rule('bill_due', { days: 3 }), snap, now).map((e) => e.record.id)).toEqual(['t1']);
    expect(triggerEvents(rule('bill_due', { days: 14 }), snap, now).map((e) => e.record.id)).toEqual(['t1', 't2']);
    expect(triggerEvents(rule('bill_overdue', { days: 1 }), snap, now).map((e) => e.record.id)).toEqual(['t3']);
    expect(triggerEvents(rule('bill_overdue', { days: 6 }), snap, now)).toEqual([]);
  });
  it('finds unpaid customer invoices by days late', () => {
    const e = triggerEvents(rule('invoice_overdue', { days: 7 }), snap, now);
    expect(e.map((x) => x.record.id)).toEqual(['t4']);
    expect(e[0].extra?.days_late).toBe(16);
    expect(e[0].key).toBe('invoice_overdue:t4:2026-11-20');
  });
  it('finds cancellation deadlines of auto-renewing contracts', () => {
    const c = { id: 'c1', workspace_id: W, category_id: null, account_id: null, partner: 'Telekom', title: 'Mobilfunk', contract_number: 'MV-9', is_subscription: true,
      start_date: '2025-02-01', initial_term_months: 24, end_date: null, auto_renew: true, renewal_term_months: 12, notice_period_value: 1, notice_period_unit: 'months', notice_anytime: false,
      billing_frequency: 'monthly', amount: 39.99, currency: 'EUR', remind_days_before: 30, status: 'active', cancellation_sent_at: null, cancellation_confirmed_at: null, notes: null, created_at: '' } as Contract;
    // term ends 2027-02-01, deadline 2027-01-01 → 26 days away
    expect(triggerEvents(rule('contract_deadline', { days: 30 }), { contracts: [c] }, now).map((e) => [e.date, e.extra?.term_end])).toEqual([['2027-01-01', '2027-02-01']]);
    expect(triggerEvents(rule('contract_deadline', { days: 20 }), { contracts: [c] }, now)).toEqual([]);
    expect(triggerEvents(rule('contract_deadline'), { contracts: [{ ...c, status: 'cancellation_sent' }] }, now)).toEqual([]);
  });
  it('finds overdue tasks and new documents', () => {
    expect(triggerEvents(rule('task_overdue', { days: 2 }), snap, now).map((e) => e.record.id)).toEqual(['k1']);
    expect(triggerEvents(rule('document_added'), snap, now).map((e) => e.record.id)).toEqual(['d1']);
    expect(triggerEvents(rule('document_added', { doc_type: 'contract' }), snap, now)).toEqual([]);
    expect(triggerEvents({ ...rule('document_added'), last_run_at: '2026-12-05T13:00:00Z' }, snap, now)).toEqual([]);
  });
  it('fires schedules once per period', () => {
    expect(triggerEvents(rule('schedule', { every: 'day' }), {}, now)[0].key).toBe('schedule:2026-12-06');
    expect(triggerEvents(rule('schedule', { every: 'week', weekday: 0 }), {}, now)[0].key).toBe(`schedule:${isoWeek(now)}`);
    expect(triggerEvents(rule('schedule', { every: 'week', weekday: 1 }), {}, now)).toEqual([]);
    expect(triggerEvents(rule('schedule', { every: 'month', day: 6 }), {}, now)[0].key).toBe('schedule:2026-12');
    expect(isoWeek(new Date(2027, 0, 1))).toBe('2026-W53');
  });
});

describe('conditions', () => {
  const e = triggerEvents(rule('bill_overdue'), snap, now)[0];
  it('compares numbers and text', () => {
    expect(matches(e, [{ field: 'amount', op: 'gte', value: 100 }])).toBe(true);
    expect(matches(e, [{ field: 'amount', op: 'lte', value: 100 }])).toBe(false);
    expect(matches(e, [{ field: 'counterparty', op: 'contains', value: 'voda' }, { field: 'category', op: 'eq', value: 'utilities' }])).toBe(true);
    expect(matches(e, [{ field: 'counterparty', op: 'not_contains', value: 'voda' }])).toBe(false);
  });
  it('fails safe on fields the event does not have', () => {
    expect(matches(e, [{ field: 'doc_type', op: 'eq', value: 'invoice' }])).toBe(false);
    expect(matches(e, [{ field: 'doc_type', op: 'not_contains', value: 'x' }])).toBe(true);
  });
  it('skips disabled rules and applies conditions', () => {
    expect(eventsFor({ ...rule('bill_due', { days: 14 }), enabled: false }, snap, now)).toEqual([]);
    expect(eventsFor(rule('bill_due', { days: 14 }, [{ field: 'amount', op: 'gte', value: 60 }]), snap, now)).toEqual([]);
  });
});

describe('templates and validation', () => {
  const e = triggerEvents(rule('bill_overdue'), snap, now)[0];
  it('renders placeholders', () => {
    expect(render('Pay {{counterparty}} ({{amount}}) – due {{date}}', e)).toBe('Pay Vodafone (120,00 €) – due 01.12.2026');
    expect(render('{{unknown}} {{title}}', e)).toBe('Vodafone is due');
  });
  it('describes rules in plain words', () => {
    expect(describeRule({ trigger: 'bill_due', params: { days: 3 }, conditions: [{ field: 'amount', op: 'gte', value: 100 }], actions: [{ type: 'notify' }, { type: 'create_task' }] }))
      .toBe('When a bill is due within 3 days, if amount ≥ 100 → send me a notification, create a task');
  });
  it('validates actions against triggers and webhook URLs', () => {
    expect(validateRule({ name: 'x', trigger: 'bill_due', params: {}, conditions: [], actions: [{ type: 'draft_cancellation' }] })[0]).toMatch(/only works with/);
    expect(validateRule({ name: 'x', trigger: 'contract_deadline', params: {}, conditions: [], actions: [{ type: 'draft_cancellation' }] })).toEqual([]);
    expect(validateRule({ name: '', trigger: 'schedule', params: {}, conditions: [{ field: 'amount', op: 'gte', value: 'abc' }], actions: [] })).toHaveLength(3);
  });
  it('blocks webhooks to local and private addresses', () => {
    expect(webhookUrlProblem('https://n8n.example.com/webhook/abc')).toBeNull();
    for (const bad of ['http://n8n.example.com/x', 'https://localhost/x', 'https://127.0.0.1/x', 'https://10.0.0.5/x', 'https://192.168.1.2/x', 'https://169.254.169.254/latest', 'https://[::1]/x', 'https://n8n.local/x', 'https://intranet/x', 'https://u:p@n8n.example.com/x', 'nonsense']) {
      expect(webhookUrlProblem(bad), bad).not.toBeNull();
    }
  });
  it('backs off retries and gives up after three attempts', () => {
    expect([1, 2, 3].map(retryDelayMs)).toEqual([15 * 60_000, 60 * 60_000, null]);
  });
  it('takes only known fields from webhook bodies', () => {
    const w = webhookEvent(W, { id: 'n8n-42', title: 'Neue Bestellung', amount: '19,90', counterparty: 'Shop', link: 'https://evil.example', evil: { x: 1 } }, 'hash', now);
    expect(w).toMatchObject({ key: 'webhook:n8n-42', title: 'Neue Bestellung', amount: 19.9, counterparty: 'Shop', link: '/', date: '2026-12-06' });
    expect(webhookEvent(W, {}, 'abc', now).key).toBe('webhook:abc');
  });
});

describe('letters', () => {
  it('writes German and English payment reminders by level', () => {
    const base = { sender: 'Muster GmbH', recipient: 'Kunde GmbH', invoiceNumber: 'R-1001', invoiceDate: '2026-11-06', amount: 1234.5, currency: 'EUR', dueDate: '2026-11-20', today: now };
    const l1 = paymentReminderLetter({ ...base, lang: 'de', level: 1 });
    expect(l1.subject).toBe('Zahlungserinnerung – Rechnung Nr. R-1001 vom 06.11.2026');
    expect(l1.body).toContain('über 1.234,50 € war am 20.11.2026 fällig');
    expect(l1.body).toContain('bis zum 16.12.2026');
    expect(l1.body.trim().endsWith('Muster GmbH')).toBe(true);
    expect(paymentReminderLetter({ ...base, lang: 'de', level: 3 }).body).toMatch(/letztmalig.*13\.12\.2026/s);
    const en = paymentReminderLetter({ ...base, lang: 'en', level: 2 });
    expect(en.subject).toBe('First reminder notice – invoice no. R-1001 dated 06/11/2026');
    expect(en.body).toContain('€1,234.50');
  });
  it('writes a cancellation letter with the end date and a fallback', () => {
    const c = cancellationLetter({ lang: 'de', sender: 'Max Muster', partner: 'Telekom', contractTitle: 'Mobilfunk', contractNumber: 'MV-9', endDate: '2027-02-01', today: now });
    expect(c.subject).toBe('Kündigung: Mobilfunk – Vertragsnummer MV-9');
    expect(c.body).toContain('fristgerecht zum 01.02.2027, hilfsweise zum nächstmöglichen Zeitpunkt');
    expect(cancellationLetter({ lang: 'en', sender: 'Max', partner: 'Gym', contractTitle: 'Membership', contractNumber: null, endDate: null, today: now }).body).toContain('at the next possible date');
  });
});
