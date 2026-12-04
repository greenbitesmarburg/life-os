import { addMinutes, endOfDay, startOfDay } from 'date-fns';
import type { CalEvent, Contract, RecurringTransaction, Task, Transaction } from '../types';
import { contractSchedule } from './contracts';
import { d, iso, today } from './dates';
import { billingDates, occurrences } from './recurrence';

/**
 * One item on the unified calendar/agenda. Items are *derived* from their source table on every read,
 * so there is never a second copy of a task, payment or contract deadline to keep in sync.
 */
export type AgendaSource = 'task' | 'event' | 'payable' | 'receivable' | 'payment' | 'recurring' | 'contract_deadline' | 'contract_end';
export interface AgendaItem {
  key: string;                 // unique per occurrence
  source: AgendaSource;
  id: string;                  // id of the source row
  workspace_id: string;
  title: string;
  start: Date;
  end: Date | null;
  allDay: boolean;
  overdue: boolean;
  done: boolean;
  amount?: number;
  meta?: string;
  editable: boolean;           // can be dragged on the calendar
}

export interface AgendaInput {
  tasks: Task[];
  events: CalEvent[];
  transactions: Transaction[];
  recurring: RecurringTransaction[];
  contracts: Contract[];
}

export function buildAgenda(input: AgendaInput, from: Date, to: Date, now: Date = new Date()): AgendaItem[] {
  const items: AgendaItem[] = [];
  const t0 = startOfDay(now);
  const fromDay = iso(from);
  const toDay = iso(to);

  for (const t of input.tasks) {
    if (!t.due_at) continue;
    const due = new Date(t.due_at);
    if (due < from || due > to) continue;
    const done = t.status === 'done';
    items.push({
      key: `task:${t.id}`, source: 'task', id: t.id, workspace_id: t.workspace_id, title: t.title,
      start: due, end: null, allDay: t.due_all_day, done,
      overdue: !done && (t.due_all_day ? endOfDay(due) < now : due < now),
      meta: t.priority, editable: true,
    });
  }

  for (const e of input.events) {
    const start = new Date(e.start_at);
    const dur = e.end_at ? new Date(e.end_at).getTime() - start.getTime() : 0;
    const starts = e.recurrence ? occurrences(e.recurrence, start, addMinutes(from, -dur / 60000), to) : start <= to && (e.end_at ? new Date(e.end_at) : start) >= from ? [start] : [];
    for (const s of starts) {
      items.push({
        key: `event:${e.id}:${s.toISOString()}`, source: 'event', id: e.id, workspace_id: e.workspace_id, title: e.title,
        start: s, end: dur ? new Date(s.getTime() + dur) : null, allDay: e.all_day, done: false, overdue: false,
        meta: e.kind, editable: !e.recurrence,
      });
    }
  }

  for (const x of input.transactions) {
    if (x.kind === 'transfer') continue;
    const open = x.status === 'open';
    const day = open ? x.due_date ?? x.booking_date : x.paid_at ?? x.booking_date;
    if (day < fromDay || day > toDay) continue;
    const source: AgendaSource = open ? (x.kind === 'income' ? 'receivable' : 'payable') : 'payment';
    if (!open) continue; // paid transactions are history; show only open obligations on the calendar
    items.push({
      key: `tx:${x.id}`, source, id: x.id, workspace_id: x.workspace_id,
      title: `${x.kind === 'income' ? 'Receive' : 'Pay'}: ${x.counterparty ?? x.description ?? 'transaction'}`,
      start: d(day), end: null, allDay: true, done: false, overdue: d(day) < t0, amount: Number(x.amount), meta: x.currency, editable: true,
    });
  }

  // future instances of recurring payments that are not materialised yet (projection only, never stored twice)
  for (const r of input.recurring) {
    if (!r.active) continue;
    const after = r.generated_until && r.generated_until > iso(addMinutes(t0, -1)) ? r.generated_until : iso(addMinutes(t0, -1));
    for (const day of billingDates(r.frequency, r.start_date, to, r.end_date, after)) {
      if (day < fromDay) continue;
      items.push({
        key: `rec:${r.id}:${day}`, source: 'recurring', id: r.id, workspace_id: r.workspace_id,
        title: `${r.kind === 'income' ? 'Expected' : 'Due'}: ${r.counterparty}`,
        start: d(day), end: null, allDay: true, done: false, overdue: false, amount: Number(r.amount), meta: r.currency, editable: false,
      });
    }
  }

  for (const c of input.contracts) {
    const s = contractSchedule(c, t0);
    if (s.cancellationDeadline && s.cancellationDeadline >= fromDay && s.cancellationDeadline <= toDay && c.status !== 'cancellation_sent') {
      items.push({
        key: `cd:${c.id}`, source: 'contract_deadline', id: c.id, workspace_id: c.workspace_id,
        title: `Cancellation deadline: ${c.partner}`, start: d(s.cancellationDeadline), end: null, allDay: true,
        done: false, overdue: false, meta: c.title, editable: false,
      });
    }
    const end = c.status === 'cancellation_sent' || c.status === 'cancelled' || !c.auto_renew ? s.termEnd ?? c.end_date : null;
    if (end && end >= fromDay && end <= toDay) {
      items.push({
        key: `ce:${c.id}`, source: 'contract_end', id: c.id, workspace_id: c.workspace_id,
        title: `Contract ends: ${c.partner}`, start: d(end), end: null, allDay: true, done: false, overdue: false, meta: c.title, editable: false,
      });
    }
  }

  return items.sort((a, b) => a.start.getTime() - b.start.getTime());
}

export const SOURCE_LABEL: Record<AgendaSource, string> = {
  task: 'Task', event: 'Appointment', payable: 'Payable', receivable: 'Receivable', payment: 'Payment',
  recurring: 'Recurring payment', contract_deadline: 'Cancellation deadline', contract_end: 'Contract end',
};

export function todayRange(now: Date = today()) {
  return { from: startOfDay(now), to: endOfDay(now) };
}
