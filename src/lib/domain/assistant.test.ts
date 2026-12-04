import { describe, expect, it } from 'vitest';
import { answerQuestion as aq, buildBriefing as bb, findConflicts, isQuestion, proposeActions, compactContext, type Snapshot } from './assistant';
import { buildAgenda } from './agenda';
import type { CalEvent, Task, Transaction } from '../types';

let n = 0;
const tx = (p: Partial<Transaction>): Transaction => ({
  id: `t${++n}`, workspace_id: 'w', kind: 'expense', status: 'paid', amount: 10, net_amount: null, vat_amount: null, vat_rate: null, currency: 'EUR',
  booking_date: '2026-12-01', due_date: null, paid_at: null, counterparty: null, description: null, invoice_number: null, category_id: null,
  account_id: 'a', to_account_id: null, payment_method: null, recurring_id: null, contract_id: null, import_hash: null, source: 'manual',
  created_at: '', updated_at: '', ...p,
} as Transaction);
const task = (p: Partial<Task>): Task => ({
  id: `k${++n}`, workspace_id: 'w', project_id: null, parent_id: null, category_id: null, title: 'Task', notes: null, status: 'todo', priority: 'medium',
  due_at: null, due_all_day: true, checklist: [], recurrence: null, recurrence_source: null, position: 0, completed_at: null, created_at: '', updated_at: '', ...p,
} as Task);
const ev = (p: Partial<CalEvent>): CalEvent => ({
  id: `e${++n}`, workspace_id: 'w', category_id: null, kind: 'appointment', title: 'Event', description: null, location: null,
  start_at: new Date(2026, 11, 4, 10).toISOString(), end_at: null, all_day: false, recurrence: null, remind_minutes_before: null, ...p,
} as CalEvent);

// Intl puts non-breaking spaces into amounts; compare with plain spaces
const plain = <T,>(x: T): T => JSON.parse(JSON.stringify(x).replace(/\u00a0|\u202f/g, ' '));
const answerQuestion = (...a: Parameters<typeof aq>) => plain(aq(...a));
const buildBriefing = (...a: Parameters<typeof bb>) => plain(bb(...a));
const now = new Date(2026, 11, 4, 8, 0); // Fri 4 Dec 2026, 08:00
const snap = (p: Partial<Snapshot> = {}): Snapshot => ({
  workspaces: [{ id: 'w', name: 'Personal', kind: 'personal' }], tasks: [], events: [], transactions: [], recurring: [], contracts: [], budgets: [],
  categories: [{ id: 'c1', name: 'Groceries', kind: 'expense', scope: 'personal', workspace_id: 'w' } as never], balance: 1000, ...p,
});

describe('briefings', () => {
  const s = snap({
    tasks: [
      task({ title: 'File tax return', due_at: '2026-12-01T00:00:00Z' }),
      task({ title: 'Call landlord', due_at: new Date(2026, 11, 4, 14).toISOString(), due_all_day: false }),
      task({ title: 'Done thing', status: 'done', completed_at: new Date(2026, 11, 2, 9).toISOString() }),
    ],
    events: [ev({ title: 'Dentist' })],
    transactions: [
      tx({ status: 'open', counterparty: 'Stadtwerke', amount: 80, due_date: '2026-11-28' }),
      tx({ status: 'open', counterparty: 'Insurance', amount: 120, due_date: '2026-12-08' }),
      tx({ counterparty: 'REWE', amount: 50, booking_date: '2026-11-10', category_id: 'c1' }),
      tx({ counterparty: 'REWE', amount: 30, booking_date: '2026-12-02', category_id: 'c1' }),
      tx({ kind: 'income', counterparty: 'Employer', amount: 3000, booking_date: '2026-11-28' }),
    ],
  });
  it('daily briefing lists today, overdue items and upcoming payments', () => {
    const b = buildBriefing(s, 'daily', 'en', now);
    expect(b.title).toBe('Good morning');
    const today = b.sections.find((x) => x.key === 'agenda')!;
    expect(today.items.map((i) => i.text)).toEqual(['10:00 · Dentist', '14:00 · Task: Call landlord']);
    const att = b.sections.find((x) => x.key === 'attention')!;
    expect(att.items.map((i) => i.text)).toEqual(['File tax return', 'Pay Stadtwerke']);
    expect(b.sections.find((x) => x.key === 'money')!.items[0].text).toContain('Insurance');
    expect(b.headline).toContain('2 overdue');
  });
  it('German daily briefing', () => {
    const b = buildBriefing(s, 'daily', 'de', now);
    expect(b.title).toBe('Guten Morgen');
    expect(b.sections.find((x) => x.key === 'attention')!.items[1].text).toBe('Stadtwerke bezahlen');
  });
  it('weekly review counts completed tasks and spending', () => {
    const b = buildBriefing(s, 'weekly', 'en', now);
    const items = b.sections.find((x) => x.key === 'done')!.items.map((i) => i.text);
    expect(items).toContain('1 task completed');
    expect(items).toContain('Spent 30,00 €');
    expect(items).toContain('Received 3.000,00 €');
  });
  it('monthly summary compares last month', () => {
    const b = buildBriefing(s, 'monthly', 'en', now);
    expect(b.title).toContain('November 2026');
    const totals = b.sections.find((x) => x.key === 'totals')!.items.map((i) => i.text);
    expect(totals[0]).toBe('Income 3.000,00 €');
    expect(totals[1]).toBe('Expenses 50,00 €');
    expect(b.sections.find((x) => x.key === 'categories')!.items[0].text).toBe('Groceries');
  });
});

describe('conflicts', () => {
  it('finds overlapping timed appointments only', () => {
    const items = buildAgenda({ tasks: [], transactions: [], recurring: [], contracts: [], events: [
      ev({ title: 'A', start_at: new Date(2026, 11, 4, 10).toISOString(), end_at: new Date(2026, 11, 4, 11).toISOString() }),
      ev({ title: 'B', start_at: new Date(2026, 11, 4, 10, 30).toISOString() }),
      ev({ title: 'C', start_at: new Date(2026, 11, 4, 11).toISOString() }),
      ev({ title: 'All day', all_day: true, start_at: '2026-12-04' }),
    ] }, new Date(2026, 11, 4), new Date(2026, 11, 5), now);
    expect(findConflicts(items).map(([a, b]) => `${a.title}-${b.title}`)).toEqual(['A-B', 'B-C']);
  });
});

describe('questions without AI', () => {
  const s = snap({
    tasks: [task({ title: 'Overdue one', due_at: '2026-11-30T00:00:00Z' })],
    events: [ev({ title: 'Lunch', start_at: new Date(2026, 11, 5, 12).toISOString() })],
    transactions: [
      tx({ counterparty: 'REWE', amount: 50, booking_date: '2026-12-02', category_id: 'c1' }),
      tx({ counterparty: 'Amazon', amount: 20, booking_date: '2026-12-03' }),
      tx({ status: 'open', counterparty: 'Telekom', amount: 40, due_date: '2026-12-10' }),
    ],
  });
  it('overdue', () => expect(answerQuestion("What's overdue?", s, 'en', now)!.items[0].text).toBe('Overdue one'));
  it('spending by category and payee', () => {
    expect(answerQuestion('How much did I spend on groceries this month?', s, 'en', now)!.text).toBe('You spent 50,00 € on Groceries this month (1 payment).');
    expect(answerQuestion('Wie viel habe ich diesen Monat bei amazon ausgegeben?', s, 'de', now)!.text).toContain('20,00 €');
  });
  it('agenda for tomorrow', () => expect(answerQuestion('What do I have tomorrow?', s, 'en', now)!.items[0].text).toBe('12:00 · Lunch'));
  it('open bills', () => expect(answerQuestion('Which bills are open?', s, 'en', now)!.text).toBe('1 open bill, 40,00 € in total.'));
  it('balance', () => expect(answerQuestion('Wie ist mein Kontostand?', s, 'de', now)!.text).toContain('1.000,00 €'));
  it('returns null for open questions', () => expect(answerQuestion('Should I switch my electricity provider?', s, 'en', now)).toBeNull());
});

describe('commands', () => {
  const ctx = { workspaces: [{ id: 'w', name: 'Personal' }], currentWorkspaceId: 'w', categories: [], now };
  it('detects questions', () => {
    expect(isQuestion('what is due today')).toBe(true);
    expect(isQuestion('Wann ist der Zahnarzt?')).toBe(true);
    expect(isQuestion('Buy milk tomorrow')).toBe(false);
  });
  it('proposes one action per line and never saves', () => {
    const a = proposeActions('Remind me to call mum tomorrow\nPaid 45 € at REWE', ctx);
    expect(a).toHaveLength(2);
    expect(a[0].type).toBe('task');
    expect(a[0].title.toLowerCase()).toContain('call mum');
    expect(a[0].date).toBe('2026-12-05');
    expect(a[1].type).toBe('expense');
    expect(a[1].amount).toBe(45);
  });
});

describe('AI context', () => {
  it('is compact and contains no account numbers', () => {
    const c = compactContext(snap({ transactions: [tx({ counterparty: 'X', amount: 5, booking_date: '2026-12-01' })] }), now);
    expect(c.payments_last_2_months).toHaveLength(1);
    expect(JSON.stringify(c)).not.toMatch(/iban|account_id/i);
  });
});

describe('life in briefings', () => {
  const s = snap({
    contacts: [{ id: 'p', workspace_id: 'w', name: 'Mama', relation: 'family', email: null, phone: null, birthday_month: 12, birthday_day: 5, birth_year: 1966, keep_in_touch_days: null, last_contact_on: null, notes: null, archived: false, created_at: '', updated_at: '' }],
    items: [{ id: 'i', workspace_id: 'w', name: 'Boiler', category: 'home', purchased_on: '2025-12-01', price: null, seller: null, serial_number: null, warranty_until: null, document_id: null, maintenance_every_months: 12, last_maintenance_on: null, maintenance_note: 'Annual service', notes: null, archived: false, created_at: '', updated_at: '' }],
    habits: [{ id: 'h', workspace_id: 'w', goal_id: null, kind: 'habit', title: 'Read', frequency: 'daily', weekdays: [1, 2, 3, 4, 5, 6, 7], per_week: 3, time_of_day: 'any', steps: [], color: 'sky', archived: false, position: 0, created_at: '', updated_at: '' }],
    habitDays: { h: ['2026-12-03', '2026-12-02'] },
  });
  it('morning briefing shows habits, birthdays and due maintenance', () => {
    const b = buildBriefing(s, 'daily', 'en', now);
    const habits = b.sections.find((x) => x.key === 'habits')!;
    expect(habits.note).toBe('0 of 1 done');
    expect(habits.items[0].sub).toContain('2 day streak');
    expect(b.sections.find((x) => x.key === 'life')!.items.map((i) => i.text)).toEqual(["🎂 Mama's birthday tomorrow", 'Overdue service: Boiler']);
  });
  it('answers birthday questions', () => {
    expect(answerQuestion('Wer hat bald Geburtstag?', s, 'de', now)!.items[0].text).toBe('Mama');
  });
});
