import { addDays, addMinutes, format } from 'date-fns';
import type { CalEvent, Contract, NotificationPrefs, RecurringTransaction, Task, Transaction } from '../types';
import { contractSchedule } from './contracts';
import { d, iso } from './dates';
import { fmtMoney } from './money';
import { occurrences } from './recurrence';

export interface NotificationDraft {
  workspace_id: string | null;
  kind: string;
  title: string;
  body: string | null;
  link: string;
  due_at: string | null;
  dedupe_key: string;
}

export const DEFAULT_PREFS: NotificationPrefs = {
  in_app: true, browser: false, email: false, daily_agenda: true, weekly_review: true,
  task_days_before: 1, payment_days_before: 3, appointment_minutes_before: 60, contract_days_before: 30,
};

/**
 * Pure rule engine: which reminders should exist right now. The dedupe_key makes inserting idempotent,
 * so this can run on every page load, from a cron job, or from n8n without creating duplicates.
 */
export function computeNotifications(
  data: { tasks: Task[]; events: CalEvent[]; transactions: Transaction[]; contracts: Contract[]; recurring?: RecurringTransaction[] },
  prefs: NotificationPrefs = DEFAULT_PREFS,
  now: Date = new Date(),
): NotificationDraft[] {
  const out: NotificationDraft[] = [];
  const todayIso = iso(now);

  for (const t of data.tasks) {
    if (t.status === 'done' || !t.due_at) continue;
    const due = new Date(t.due_at);
    const dueDay = iso(due);
    if (dueDay < todayIso) {
      out.push({ workspace_id: t.workspace_id, kind: 'task_overdue', title: `Overdue: ${t.title}`, body: `Was due ${format(due, 'd MMM')}`, link: `/tasks?open=${t.id}`, due_at: t.due_at, dedupe_key: `task_overdue:${t.id}:${dueDay}` });
    } else if (dueDay <= iso(addDays(now, prefs.task_days_before))) {
      out.push({ workspace_id: t.workspace_id, kind: 'task_due', title: `Due ${dueDay === todayIso ? 'today' : format(due, 'EEE d MMM')}: ${t.title}`, body: t.priority === 'urgent' || t.priority === 'high' ? `Priority: ${t.priority}` : null, link: `/tasks?open=${t.id}`, due_at: t.due_at, dedupe_key: `task_due:${t.id}:${dueDay}` });
    }
  }

  for (const x of data.transactions) {
    if (x.status !== 'open' || x.kind === 'transfer') continue;
    const due = x.due_date ?? x.booking_date;
    const who = x.counterparty ?? x.description ?? 'transaction';
    const amount = fmtMoney(Number(x.amount), x.currency);
    if (x.kind === 'expense') {
      if (due < todayIso) out.push({ workspace_id: x.workspace_id, kind: 'payment_overdue', title: `Payment overdue: ${who}`, body: `${amount} was due ${format(d(due), 'd MMM')}`, link: `/finance?tab=open&open=${x.id}`, due_at: due, dedupe_key: `payment_overdue:${x.id}:${due}` });
      else if (due <= iso(addDays(now, prefs.payment_days_before))) out.push({ workspace_id: x.workspace_id, kind: 'payment_due', title: `Payment due ${due === todayIso ? 'today' : format(d(due), 'EEE d MMM')}: ${who}`, body: amount, link: `/finance?tab=open&open=${x.id}`, due_at: due, dedupe_key: `payment_due:${x.id}:${due}` });
    } else if (due < todayIso) {
      out.push({ workspace_id: x.workspace_id, kind: 'receivable_overdue', title: `Not yet received: ${who}`, body: `${amount} was expected ${format(d(due), 'd MMM')}`, link: `/finance?tab=open&open=${x.id}`, due_at: due, dedupe_key: `receivable_overdue:${x.id}:${due}` });
    }
  }

  const horizon = addMinutes(now, Math.max(prefs.appointment_minutes_before, 24 * 60));
  for (const e of data.events) {
    const start = new Date(e.start_at);
    const starts = e.recurrence ? occurrences(e.recurrence, start, now, horizon, 5) : start >= now && start <= horizon ? [start] : [];
    for (const s of starts) {
      const lead = e.remind_minutes_before ?? (e.all_day ? 24 * 60 : prefs.appointment_minutes_before);
      if (addMinutes(s, -lead) > now) continue;
      const birthday = e.kind === 'birthday' || e.kind === 'anniversary';
      out.push({ workspace_id: e.workspace_id, kind: 'appointment', title: `${birthday ? '🎉 ' : ''}${e.title}`, body: e.all_day ? format(s, 'EEEE d MMM') : `${format(s, 'EEE d MMM, HH:mm')}${e.location ? ' · ' + e.location : ''}`, link: `/calendar?date=${iso(s)}`, due_at: s.toISOString(), dedupe_key: `appointment:${e.id}:${s.toISOString()}` });
    }
  }

  for (const c of data.contracts) {
    const s = contractSchedule(c, d(todayIso));
    if (!s.cancellationDeadline || s.daysToDeadline == null || c.status === 'cancellation_sent') continue;
    const lead = Math.max(c.remind_days_before, 0) || prefs.contract_days_before;
    if (s.daysToDeadline <= lead) {
      out.push({
        workspace_id: c.workspace_id,
        kind: 'contract_deadline',
        title: s.daysToDeadline <= 0 ? `Last day to cancel: ${c.partner}` : `Cancel ${c.partner} within ${s.daysToDeadline} days`,
        body: `${c.title} · deadline ${format(d(s.cancellationDeadline), 'd MMM yyyy')}, otherwise it renews on ${format(d(s.renewsOn!), 'd MMM yyyy')}`,
        link: `/contracts?open=${c.id}`,
        due_at: s.cancellationDeadline,
        dedupe_key: `contract_deadline:${c.id}:${s.cancellationDeadline}`,
      });
    }
  }
  return out;
}

export interface Digest { date: string; overdueTasks: number; dueToday: number; appointments: string[]; payablesDue: number; payablesAmount: number; deadlines: string[] }

export function buildDigest(drafts: NotificationDraft[], now: Date = new Date()): Digest {
  return {
    date: iso(now),
    overdueTasks: drafts.filter((n) => n.kind === 'task_overdue').length,
    dueToday: drafts.filter((n) => n.kind === 'task_due').length,
    appointments: drafts.filter((n) => n.kind === 'appointment').map((n) => `${n.title} — ${n.body ?? ''}`),
    payablesDue: drafts.filter((n) => n.kind.startsWith('payment_')).length,
    payablesAmount: 0,
    deadlines: drafts.filter((n) => n.kind === 'contract_deadline').map((n) => n.title),
  };
}
