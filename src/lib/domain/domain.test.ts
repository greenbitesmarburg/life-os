import { describe, expect, it } from 'vitest';
import { contractSchedule, monthlyCost, yearlyCost } from './contracts';
import { parseInvoiceText, findDates } from './invoice-parser';
import { parseAmount } from './money';
import { classifyText, parseWhen } from './classify';
import { guessMapping, mapRows, readCsv } from './csv';
import { billingDates, occurrences, nextOccurrence } from './recurrence';
import { budgetVsActual, findDuplicates, totals } from './finance';
import { buildAgenda } from './agenda';
import { computeNotifications, DEFAULT_PREFS } from './notifications';
import type { Contract, Transaction, Task } from '../types';

const local = (s: string) => new Date(s + 'T00:00:00');

describe('parseAmount', () => {
  it.each([
    ['1.234,56', 1234.56], ['1,234.56', 1234.56], ['12,50 €', 12.5], ['€ 9.99', 9.99], ['-45,00', -45], ['45,00-', -45],
    ['1.234', 1234], ['0.123', 0.123], ['EUR 1 299,00', 1299], ['(12.00)', -12], ['abc', null], ['', null],
  ])('%s → %s', (raw, expected) => expect(parseAmount(raw)).toBe(expected));
});

describe('contracts', () => {
  const base: Contract = {
    id: 'c', workspace_id: 'w', category_id: null, account_id: null, partner: 'Telekom', title: 'Mobile', contract_number: null,
    is_subscription: true, start_date: '2025-03-01', initial_term_months: 24, end_date: null, auto_renew: true, renewal_term_months: 12,
    notice_period_value: 3, notice_period_unit: 'months', notice_anytime: false, billing_frequency: 'monthly', amount: 39.99,
    currency: 'EUR', remind_days_before: 30, status: 'active', cancellation_sent_at: null, cancellation_confirmed_at: null, notes: null, created_at: '',
  };

  it('separates cancellation deadline from term end', () => {
    const s = contractSchedule(base, local('2026-06-01'));
    expect(s.termEnd).toBe('2027-03-01');
    expect(s.cancellationDeadline).toBe('2026-12-01');
    expect(s.state).toBe('ok');
  });

  it('rolls forward after a missed deadline', () => {
    const s = contractSchedule(base, local('2026-12-02'));
    expect(s.cancellationDeadline).toBe('2027-12-01');
    expect(s.termEnd).toBe('2028-03-01');
  });

  it('flags urgency', () => {
    expect(contractSchedule(base, local('2026-11-28')).state).toBe('urgent');
    expect(contractSchedule(base, local('2026-11-10')).state).toBe('soon');
  });

  it('fixed term without renewal has no cancellation deadline', () => {
    const s = contractSchedule({ ...base, auto_renew: false, end_date: '2027-01-31', initial_term_months: null }, local('2026-06-01'));
    expect(s.cancellationDeadline).toBeNull();
    expect(s.termEnd).toBe('2027-01-31');
  });

  it('cancel-anytime contracts after the minimum term', () => {
    const s = contractSchedule({ ...base, notice_anytime: true, notice_period_value: 1 }, local('2027-05-10'));
    expect(s.cancellationDeadline).toBeNull();
    expect(s.earliestEnd).toBe('2027-06-10');
  });

  it('costs', () => {
    expect(monthlyCost(120, 'yearly')).toBe(10);
    expect(yearlyCost(39.99, 'monthly')).toBe(479.88);
    expect(monthlyCost(30, 'quarterly')).toBe(10);
  });
});

describe('invoice parser', () => {
  const de = `Muster Bürobedarf GmbH
Hauptstraße 5, 35037 Marburg
Rechnung
Rechnungsnummer: RE-2026-0042
Rechnungsdatum: 12.03.2026
Pos Artikel Menge Preis
1 Druckerpapier 10 45,00
Nettobetrag 100,00 €
zzgl. 19 % MwSt 19,00 €
Gesamtbetrag 119,00 €
Zahlbar innerhalb von 14 Tagen ohne Abzug.
IBAN DE89 3704 0044 0532 0130 00`;

  it('extracts German invoice fields', () => {
    const r = parseInvoiceText(de, local('2026-03-15'));
    expect(r.fields.supplier).toBe('Muster Bürobedarf GmbH');
    expect(r.fields.invoice_number).toBe('RE-2026-0042');
    expect(r.fields.invoice_date).toBe('2026-03-12');
    expect(r.fields.due_date).toBe('2026-03-26');
    expect(r.fields.net_amount).toBe(100);
    expect(r.fields.vat_amount).toBe(19);
    expect(r.fields.vat_rate).toBe(19);
    expect(r.fields.gross_amount).toBe(119);
    expect(r.fields.iban).toBe('DE89370400440532013000');
    expect(r.confidence).toBeGreaterThan(0.75);
    expect(r.warnings).toEqual([]);
  });

  it('extracts English invoice fields', () => {
    const en = `ACME Software Ltd
INVOICE
Invoice No: INV-981
Invoice date: March 3, 2026
Due date: 2026-04-02
Subtotal 200.00
VAT 20% 40.00
Total 240.00 EUR`;
    const r = parseInvoiceText(en);
    expect(r.fields.supplier).toBe('ACME Software Ltd');
    expect(r.fields.invoice_number).toBe('INV-981');
    expect(r.fields.invoice_date).toBe('2026-03-03');
    expect(r.fields.due_date).toBe('2026-04-02');
    expect(r.fields.gross_amount).toBe(240);
    expect(r.fields.net_amount).toBe(200);
    expect(r.fields.vat_amount).toBe(40);
  });

  it('warns when amounts disagree', () => {
    const r = parseInvoiceText('Shop GmbH\nNetto 100,00\nMwSt 19,00\nGesamt 150,00');
    expect(r.warnings.some((w) => w.includes('does not add up'))).toBe(true);
  });

  it('finds dates in many formats', () => {
    expect(findDates('am 5. März 2026 und 2026-01-02').map((x) => x.value)).toEqual(['2026-03-05', '2026-01-02']);
  });
});

describe('smart inbox rules', () => {
  const now = local('2026-12-02'); // Wednesday
  const ctx = { workspaces: [{ id: 'p', name: 'Personal' }, { id: 'b', name: 'Kaptan' }], currentWorkspaceId: 'p', categories: [{ name: 'Insurance', scope: 'contract', workspace_id: 'p' }], now };

  it('parses relative dates and times', () => {
    expect(parseWhen('Zahnarzt morgen um 14 Uhr', now)).toEqual({ date: '2026-12-03', time: '14:00' });
    expect(parseWhen('call mom next friday', now).date).toBe('2026-12-04');
    expect(parseWhen('pay rent in 3 days', now).date).toBe('2026-12-05');
    expect(parseWhen('Abgabe 15.01.', now).date).toBe('2027-01-15');
  });

  it('classifies appointments, expenses, contracts and workspace', () => {
    expect(classifyText('Dentist appointment tomorrow at 9:30', ctx).record_type).toBe('event');
    const exp = classifyText('Pay invoice from Telekom 49,99 € by 10.12.2026', ctx);
    expect(exp.record_type).toBe('expense');
    expect(exp.amount).toBe(49.99);
    expect(exp.date).toBe('2026-12-10');
    const c = classifyText('Kündigungsfrist Versicherung prüfen', ctx);
    expect(c.record_type).toBe('contract');
    expect(c.category_name).toBe('Insurance');
    expect(classifyText('Kaptan: order new salt lamps', ctx).workspace_id).toBe('b');
  });
});

describe('CSV import', () => {
  const csv = `Kontoauszug Girokonto
Zeitraum: 01.11.2026 - 30.11.2026

Buchungstag;Auftraggeber / Begünstigter;Verwendungszweck;Betrag (EUR)
03.11.2026;REWE Markt;Einkauf;-54,20
05.11.2026;Arbeitgeber GmbH;Gehalt November;3.250,00
06.11.2026;Bäckerei;Kaffee;-3,50
06.11.2026;Bäckerei;Kaffee;-3,50
xx;Broken;;`;

  it('skips preamble, maps German columns and keeps identical rows distinct', () => {
    const { headers, rows } = readCsv(csv);
    const m = guessMapping(headers);
    expect(m.date).toBe('Buchungstag');
    expect(m.amount).toBe('Betrag (EUR)');
    expect(m.counterparty).toBe('Auftraggeber / Begünstigter');
    const { ok, errors } = mapRows(rows, m);
    expect(ok).toHaveLength(4);
    expect(ok[0]).toMatchObject({ booking_date: '2026-11-03', amount: 54.2, kind: 'expense', counterparty: 'REWE Markt' });
    expect(ok[1]).toMatchObject({ amount: 3250, kind: 'income' });
    expect(ok[2].import_hash).not.toBe(ok[3].import_hash);
    expect(errors).toHaveLength(1);
    // re-import gives the same hashes → database unique index rejects duplicates
    expect(mapRows(readCsv(csv).rows, m).ok.map((r) => r.import_hash)).toEqual(ok.map((r) => r.import_hash));
  });
});

describe('recurrence', () => {
  it('expands rules and billing dates', () => {
    expect(occurrences('FREQ=WEEKLY;BYDAY=MO', local('2026-12-01'), local('2026-12-01'), local('2026-12-31')).map((x) => x.getDate())).toEqual([7, 14, 21, 28]);
    expect(nextOccurrence('FREQ=MONTHLY', new Date(2026, 0, 31, 9), new Date(2026, 0, 31, 9))?.getMonth()).toBe(2); // skips Feb 31
    expect(billingDates('monthly', '2026-01-15', local('2026-04-20'))).toEqual(['2026-01-15', '2026-02-15', '2026-03-15', '2026-04-15']);
    expect(billingDates('quarterly', '2026-01-01', local('2026-12-31'), null, '2026-04-01')).toEqual(['2026-07-01', '2026-10-01']);
  });
});

const tx = (p: Partial<Transaction>): Transaction => ({
  id: Math.random().toString(36), workspace_id: 'w', kind: 'expense', status: 'paid', amount: 10, net_amount: null, vat_amount: null, vat_rate: null,
  currency: 'EUR', booking_date: '2026-12-01', due_date: null, paid_at: '2026-12-01', counterparty: 'X', description: null, invoice_number: null,
  category_id: null, account_id: null, to_account_id: null, payment_method: null, recurring_id: null, contract_id: null, import_hash: null, source: 'manual', created_at: '', ...p,
});

describe('finance', () => {
  it('totals, payables and overdue', () => {
    const list = [
      tx({ kind: 'income', amount: 1000 }), tx({ amount: 200 }),
      tx({ status: 'open', amount: 50, due_date: '2026-11-20', paid_at: null }),
      tx({ status: 'open', kind: 'income', amount: 300, due_date: '2026-12-20', paid_at: null }),
    ];
    const t = totals(list, '2026-12-01', '2026-12-31', local('2026-12-02'));
    expect(t).toMatchObject({ income: 1000, expense: 200, net: 800, payables: 50, overduePayables: 50, receivables: 300, overdueReceivables: 0 });
  });

  it('budget vs actual', () => {
    const lines = budgetVsActual([{ id: 'b', workspace_id: 'w', category_id: null, amount: 150, period: 'monthly' }], [tx({ amount: 140 })], [], local('2026-12-15'));
    expect(lines[0]).toMatchObject({ spent: 140, state: 'warn' });
  });

  it('detects duplicates', () => {
    const existing = [tx({ counterparty: 'Telekom', amount: 39.99, booking_date: '2026-12-01', invoice_number: 'A1' })];
    expect(findDuplicates({ amount: 39.99, booking_date: '2026-12-03', counterparty: 'telekom', invoice_number: null, kind: 'expense', workspace_id: 'w' }, existing)).toHaveLength(1);
    expect(findDuplicates({ amount: 5, booking_date: '2027-02-03', counterparty: 'Telekom', invoice_number: 'a1', kind: 'expense', workspace_id: 'w' }, existing)).toHaveLength(1);
    expect(findDuplicates({ amount: 5, booking_date: '2026-12-03', counterparty: 'Telekom', invoice_number: null, kind: 'expense', workspace_id: 'w' }, existing)).toHaveLength(0);
  });
});

describe('agenda & notifications', () => {
  const now = new Date(2026, 11, 2, 10, 0);
  const task: Task = {
    id: 't', workspace_id: 'w', project_id: null, parent_id: null, category_id: null, title: 'File taxes', notes: null, status: 'todo', priority: 'high',
    due_at: new Date(2026, 11, 1, 12).toISOString(), due_all_day: true, checklist: [], recurrence: null, recurrence_source: null, position: 0,
    completed_at: null, created_at: '', updated_at: '',
  };
  const contract: Contract = {
    id: 'c', workspace_id: 'w', category_id: null, account_id: null, partner: 'Gym', title: 'Membership', contract_number: null, is_subscription: true,
    start_date: '2026-01-15', initial_term_months: 12, end_date: null, auto_renew: true, renewal_term_months: 12, notice_period_value: 4,
    notice_period_unit: 'weeks', notice_anytime: false, billing_frequency: 'monthly', amount: 30, currency: 'EUR', remind_days_before: 30,
    status: 'active', cancellation_sent_at: null, cancellation_confirmed_at: null, notes: null, created_at: '',
  };

  it('builds one feed from all modules without duplicating rows', () => {
    const items = buildAgenda(
      {
        tasks: [task], contracts: [contract],
        events: [{ id: 'e', workspace_id: 'w', category_id: null, kind: 'birthday', title: 'Mum', description: null, location: null, start_at: new Date(1960, 11, 10).toISOString(), end_at: null, all_day: true, recurrence: 'FREQ=YEARLY', remind_minutes_before: null }],
        transactions: [tx({ status: 'open', due_date: '2026-12-05', paid_at: null, counterparty: 'Vodafone' })],
        recurring: [{ id: 'r', workspace_id: 'w', contract_id: null, category_id: null, account_id: null, kind: 'expense', counterparty: 'Rent', description: null, amount: 900, currency: 'EUR', payment_method: null, frequency: 'monthly', start_date: '2026-01-01', end_date: null, auto_paid: true, active: true, generated_until: '2026-12-01' }],
      },
      new Date(2026, 11, 1), new Date(2026, 11, 31, 23, 59), now,
    );
    const sources = items.map((i) => i.source);
    expect(sources).toContain('task');
    expect(sources).toContain('event');
    expect(sources).toContain('payable');
    expect(sources).toContain('contract_deadline'); // 2026-12-18 = 2027-01-15 minus 4 weeks
    expect(items.find((i) => i.source === 'task')!.overdue).toBe(true);
    expect(items.filter((i) => i.source === 'recurring')).toHaveLength(0); // next rent 2027-01-01 is outside range
    expect(new Set(items.map((i) => i.key)).size).toBe(items.length);
  });

  it('creates idempotent reminders', () => {
    const n = computeNotifications({ tasks: [task], events: [], transactions: [], contracts: [contract] }, DEFAULT_PREFS, now);
    expect(n.map((x) => x.kind).sort()).toEqual(['contract_deadline', 'task_overdue']);
    const again = computeNotifications({ tasks: [task], events: [], transactions: [], contracts: [contract] }, DEFAULT_PREFS, now);
    expect(again.map((x) => x.dedupe_key)).toEqual(n.map((x) => x.dedupe_key));
  });
});

describe('document rules: payments', () => {
  it('keeps the invoice total and drops net/VAT parts', async () => {
    const { analyzeDocumentRules } = await import('./document-rules');
    const a = analyzeDocumentRules('Rechnung Nr. 1\nNettobetrag 100,00 EUR\nMwSt 19% 19,00 EUR\nGesamtbetrag 119,00 EUR\nZahlbar bis 15.12.2026');
    expect(a.payments.map((p) => p.amount)).toEqual([119]);
    expect(a.payments[0].due_date).toBe('2026-12-15');
  });
});

describe('recurring series end', () => {
  it('counts the first payment', async () => {
    const { seriesEndDate, seriesCount } = await import('./recurrence');
    expect(seriesEndDate('monthly', '2027-01-15', { mode: 'count', count: 12 })).toBe('2027-12-15');
    expect(seriesEndDate('quarterly', '2027-01-31', { mode: 'count', count: 2 })).toBe('2027-04-30');
    expect(seriesEndDate('weekly', '2027-01-01', { mode: 'count', count: 3 })).toBe('2027-01-15');
    expect(seriesEndDate('monthly', '2027-01-15', { mode: 'never' })).toBeNull();
    expect(seriesEndDate('monthly', '2027-01-15', { mode: 'date', date: '2027-06-30' })).toBe('2027-06-30');
    expect(seriesCount('monthly', '2027-01-15', '2027-12-15')).toBe(12);
  });
});

describe('open bill matching', () => {
  it('matches a receipt to the open bill with the same amount, preferring the same name', async () => {
    const { findOpenMatches } = await import('./finance');
    const base = { workspace_id: 'w', kind: 'expense', status: 'open', currency: 'EUR', booking_date: '2026-12-01' } as const;
    const open = [
      { ...base, id: 'a', amount: 56, counterparty: 'Telekom', due_date: '2026-12-10' },
      { ...base, id: 'b', amount: 56, counterparty: 'Apple', due_date: '2026-12-15' },
      { ...base, id: 'c', amount: 57, counterparty: 'Apple', due_date: '2026-12-01' },
      { ...base, id: 'd', amount: 56, counterparty: 'Apple', due_date: '2026-12-01', status: 'paid' },
    ] as never[];
    expect(findOpenMatches({ amount: 56, kind: 'expense', workspace_id: 'w', text: 'Payment receipt Apple' }, open).map((t: { id: string }) => t.id)).toEqual(['b', 'a']);
    expect(findOpenMatches({ amount: 56, kind: 'income', workspace_id: 'w' }, open)).toEqual([]);
  });
});
