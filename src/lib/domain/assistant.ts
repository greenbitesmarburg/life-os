/**
 * Personal assistant logic (Phase 2 · increment 3) — runs in the browser on the user's own records, so it works
 * without AI and uses the user's local time zone. AI (when allowed) only adds free-form answers and wording.
 */
import { addDays, endOfDay, endOfMonth, format, startOfDay, startOfMonth, subDays, subMonths } from 'date-fns';
import { de as deLocale } from 'date-fns/locale';
import type { Budget, CalEvent, Category, Contact, Contract, Habit, OwnedItem, RecurringTransaction, Task, Transaction } from '../types';
import { buildAgenda, type AgendaItem } from './agenda';
import { budgetVsActual } from './finance';
import { forecast } from './insights';
import { contractSchedule, monthlyCost } from './contracts';
import { classifyText, type ClassifyContext, type InboxSuggestion } from './classify';
import { d, iso } from './dates';
import { fmtMoney, round2 } from './money';
import { habitStats, nextMaintenance, upcomingBirthdays, warranty } from './life';

export type Lang = 'en' | 'de';
export interface Snapshot {
  workspaces: { id: string; name: string; kind: string }[];
  tasks: Task[];                 // open tasks + tasks completed in the last ~35 days
  events: CalEvent[];
  transactions: Transaction[];   // open items + paid since the start of the month two months ago
  recurring: RecurringTransaction[];
  contracts: Contract[];
  budgets: Budget[];
  categories: Category[];
  balance: number | null;        // all accounts, from the full history
  // Life module (migration 007) — optional, empty when switched off or not migrated
  contacts?: Contact[];
  items?: OwnedItem[];
  habits?: Habit[];
  habitDays?: Record<string, string[]>;   // habit id → days ticked (last ~60 days)
}

export type Tone = 'info' | 'good' | 'warn' | 'bad';
export interface BriefItem { text: string; sub?: string; href?: string; tone?: Tone; amount?: number }
export interface BriefSection { key: string; title: string; items: BriefItem[]; note?: string }
export interface Briefing { type: BriefingType; lang: Lang; title: string; headline: string; sections: BriefSection[] }
export type BriefingType = 'daily' | 'evening' | 'weekly' | 'monthly';

const T = (lang: Lang, en: string, de: string) => (lang === 'de' ? de : en);
const plural = (lang: Lang, n: number, en: [string, string], de: [string, string]) => `${n} ${lang === 'de' ? de[n === 1 ? 0 : 1] : en[n === 1 ? 0 : 1]}`;
const fmtDay = (lang: Lang, date: Date, pattern = 'EEE d MMM') => format(date, lang === 'de' ? pattern.replace('MMM', 'MMM.') : pattern, lang === 'de' ? { locale: deLocale } : undefined);
const hm = (date: Date) => format(date, 'HH:mm');

export function itemHref(i: Pick<AgendaItem, 'source' | 'id' | 'start'>): string {
  switch (i.source) {
    case 'task': return `/tasks?open=${i.id}`;
    case 'event': return `/calendar?date=${iso(i.start)}`;
    case 'payable': case 'receivable': case 'payment': return `/finance?tab=open&open=${i.id}`;
    case 'recurring': return '/finance?tab=recurring';
    default: return `/contracts?open=${i.id}`;
  }
}

function agendaText(lang: Lang, i: AgendaItem, withDay = false): BriefItem {
  const when = `${withDay ? `${fmtDay(lang, i.start)} ` : ''}${i.allDay ? '' : hm(i.start)}`.trim();
  const kind = i.source === 'task' ? T(lang, 'Task', 'Aufgabe') : i.source === 'event' ? '' : i.source === 'contract_deadline' ? T(lang, 'Cancellation deadline', 'Kündigungsfrist') : '';
  const title = i.source === 'contract_deadline' ? i.title.replace(/^Cancellation deadline: /, '') : i.title.replace(/^Pay: /, T(lang, 'Pay: ', 'Zahlen: ')).replace(/^Receive: /, T(lang, 'Receive: ', 'Eingang: ')).replace(/^Due: /, T(lang, 'Due: ', 'Fällig: '));
  return {
    text: `${when ? `${when} · ` : ''}${kind ? `${kind}: ` : ''}${title}`,
    sub: i.amount != null ? fmtMoney(i.amount) : undefined, href: itemHref(i), tone: i.overdue ? 'bad' : i.source === 'contract_deadline' ? 'warn' : undefined, amount: i.amount,
  };
}

/** Timed appointments that overlap (an appointment without an end counts as one hour). */
export function findConflicts(items: AgendaItem[]): [AgendaItem, AgendaItem][] {
  const timed = items.filter((i) => i.source === 'event' && !i.allDay).sort((a, b) => a.start.getTime() - b.start.getTime());
  const out: [AgendaItem, AgendaItem][] = [];
  const end = (i: AgendaItem) => (i.end ?? new Date(i.start.getTime() + 3600_000)).getTime();
  for (let a = 0; a < timed.length; a++) {
    for (let b = a + 1; b < timed.length && timed[b].start.getTime() < end(timed[a]); b++) {
      if (timed[a].id === timed[b].id && timed[a].start.getTime() === timed[b].start.getTime()) continue;
      out.push([timed[a], timed[b]]);
    }
  }
  return out;
}

function agenda(s: Snapshot, from: Date, to: Date, now: Date) {
  return buildAgenda({ tasks: s.tasks, events: s.events, transactions: s.transactions, recurring: s.recurring, contracts: s.contracts }, from, to, now);
}
const paidIn = (s: Snapshot, kind: 'income' | 'expense', from: string, to: string) =>
  round2(s.transactions.filter((t) => t.kind === kind && t.status === 'paid' && (t.paid_at ?? t.booking_date) >= from && (t.paid_at ?? t.booking_date) <= to).reduce((sum, t) => sum + Number(t.amount), 0));
const pct = (a: number, b: number) => (b > 0 ? Math.round(((a - b) / b) * 100) : null);
const overdueTasks = (s: Snapshot, now: Date) => s.tasks.filter((t) => t.status !== 'done' && t.due_at && (t.due_all_day ? endOfDay(new Date(t.due_at)) : new Date(t.due_at)) < now);
const openTx = (s: Snapshot, kind: 'income' | 'expense') => s.transactions.filter((t) => t.status === 'open' && t.kind === kind);

function conflictSection(lang: Lang, s: Snapshot, now: Date, days = 7): BriefSection | null {
  const c = findConflicts(agenda(s, startOfDay(now), endOfDay(addDays(now, days)), now));
  if (!c.length) return null;
  return {
    key: 'conflicts', title: T(lang, 'Scheduling conflicts', 'Terminkonflikte'),
    items: c.slice(0, 5).map(([a, b]) => ({ text: `${fmtDay(lang, a.start)} ${hm(a.start)}: ${a.title} ↔ ${hm(b.start)} ${b.title}`, href: itemHref(a), tone: 'warn' as Tone })),
  };
}

function riskSection(lang: Lang, s: Snapshot, now: Date): BriefSection | null {
  const items: BriefItem[] = [];
  if (s.balance != null) {
    const f = forecast(s.balance, s.transactions, s.recurring, 30, now);
    if (f.lowest.balance < 0) items.push({ text: T(lang, `Balance may drop below zero on ${fmtDay(lang, d(f.lowest.date))} (${fmtMoney(f.lowest.balance)})`, `Kontostand könnte am ${fmtDay(lang, d(f.lowest.date))} ins Minus rutschen (${fmtMoney(f.lowest.balance)})`), href: '/finance?tab=insights', tone: 'bad' });
  }
  for (const b of budgetVsActual(s.budgets, s.transactions, s.categories, now).filter((x) => x.state !== 'ok')) {
    items.push({ text: b.state === 'over' ? T(lang, `Budget “${b.name}” exceeded: ${fmtMoney(b.spent)} of ${fmtMoney(b.limit)}`, `Budget „${b.name}“ überschritten: ${fmtMoney(b.spent)} von ${fmtMoney(b.limit)}`) : T(lang, `Budget “${b.name}” at ${Math.round(b.pct * 100)} %`, `Budget „${b.name}“ bei ${Math.round(b.pct * 100)} %`), href: '/finance?tab=budgets', tone: b.state === 'over' ? 'bad' : 'warn' });
  }
  const lateIn = openTx(s, 'income').filter((t) => (t.due_date ?? t.booking_date) < iso(now));
  if (lateIn.length) items.push({ text: T(lang, `${plural(lang, lateIn.length, ['receivable', 'receivables'], ['Forderung', 'Forderungen'])} overdue (${fmtMoney(lateIn.reduce((x, t) => x + Number(t.amount), 0))})`, `${plural(lang, lateIn.length, ['receivable', 'receivables'], ['Forderung', 'Forderungen'])} überfällig (${fmtMoney(lateIn.reduce((x, t) => x + Number(t.amount), 0))})`), href: '/finance?tab=open', tone: 'warn' });
  return items.length ? { key: 'risks', title: T(lang, 'Financial watch-outs', 'Finanzielle Hinweise'), items } : null;
}

function deadlineSection(lang: Lang, s: Snapshot, now: Date, days: number): BriefSection | null {
  const items: BriefItem[] = [];
  for (const c of s.contracts) {
    const sch = contractSchedule(c, startOfDay(now));
    if (sch.cancellationDeadline && c.status !== 'cancellation_sent' && c.status !== 'cancelled' && sch.cancellationDeadline >= iso(now) && sch.cancellationDeadline <= iso(addDays(now, days))) {
      items.push({ text: T(lang, `Cancel ${c.partner} by ${fmtDay(lang, d(sch.cancellationDeadline))} if you don't want it to renew`, `${c.partner} bis ${fmtDay(lang, d(sch.cancellationDeadline))} kündigen, falls es sich nicht verlängern soll`), sub: c.title, href: `/contracts?open=${c.id}`, tone: 'warn' });
    }
  }
  return items.length ? { key: 'deadlines', title: T(lang, 'Contract deadlines', 'Vertragsfristen'), items } : null;
}

function lifeSection(lang: Lang, s: Snapshot, now: Date, days: number): BriefSection | null {
  const items: BriefItem[] = [];
  for (const b of upcomingBirthdays(s.contacts ?? [], now, days)) {
    const when = b.days === 0 ? T(lang, 'today', 'heute') : b.days === 1 ? T(lang, 'tomorrow', 'morgen') : fmtDay(lang, b.date);
    items.push({ text: T(lang, `🎂 ${b.contact.name}'s birthday ${when}`, `🎂 ${b.contact.name} hat ${b.days === 0 ? 'heute' : b.days === 1 ? 'morgen' : `am ${when}`} Geburtstag`), sub: b.turning ? T(lang, `turns ${b.turning}`, `wird ${b.turning}`) : undefined, href: `/life?tab=people&open=${b.contact.id}`, tone: b.days <= 1 ? 'warn' : undefined });
  }
  for (const it of (s.items ?? []).filter((x) => !x.archived)) {
    const w = warranty(it, now, days);
    if (w.state === 'expiring') items.push({ text: T(lang, `Warranty of ${it.name} ends ${fmtDay(lang, d(it.warranty_until!))}`, `Garantie für ${it.name} endet ${fmtDay(lang, d(it.warranty_until!))}`), href: `/life?tab=things&open=${it.id}`, tone: 'warn' });
    const m = nextMaintenance(it, now);
    if (m && m.days <= days) items.push({ text: T(lang, `${m.days < 0 ? 'Overdue service' : 'Service due'}: ${it.name}`, `${m.days < 0 ? 'Wartung überfällig' : 'Wartung fällig'}: ${it.name}`), sub: it.maintenance_note ?? fmtDay(lang, d(m.date)), href: `/life?tab=things&open=${it.id}`, tone: m.days < 0 ? 'bad' : 'warn' });
  }
  return items.length ? { key: 'life', title: T(lang, 'People & things', 'Menschen & Dinge'), items } : null;
}

function habitSection(lang: Lang, s: Snapshot, now: Date, evening: boolean): BriefSection | null {
  const hs = (s.habits ?? []).filter((h) => !h.archived);
  if (!hs.length) return null;
  const rows = hs.map((h) => ({ h, st: habitStats(h, s.habitDays?.[h.id] ?? [], now) })).filter((r) => r.h.frequency === 'weekly' ? r.st.thisWeek < r.h.per_week || r.st.doneToday : r.st.dueToday);
  if (!rows.length) return null;
  const open = rows.filter((r) => !r.st.doneToday);
  return {
    key: 'habits', title: T(lang, 'Habits', 'Gewohnheiten'),
    note: T(lang, `${rows.length - open.length} of ${rows.length} done`, `${rows.length - open.length} von ${rows.length} erledigt`),
    items: (evening ? open : rows).slice(0, 8).map((r) => ({
      text: `${r.st.doneToday ? '✓ ' : ''}${r.h.title}`,
      sub: r.st.current > 0 ? T(lang, `🔥 ${r.st.current} ${r.st.unit === 'days' ? 'day' : 'week'} streak`, `🔥 ${r.st.current} ${r.st.unit === 'days' ? 'Tage' : 'Wochen'} in Folge`) : undefined,
      href: '/life?tab=habits', tone: (r.st.doneToday ? 'good' : evening && r.st.current > 0 ? 'warn' : undefined) as Tone | undefined,
    })),
  };
}

export function buildBriefing(s: Snapshot, type: BriefingType, lang: Lang, now: Date = new Date()): Briefing {
  const sections: BriefSection[] = [];
  const push = (x: BriefSection | null) => { if (x && x.items.length) sections.push(x); };
  const od = overdueTasks(s, now);
  const odPay = openTx(s, 'expense').filter((t) => (t.due_date ?? t.booking_date) < iso(now));

  if (type === 'daily' || type === 'evening') {
    const day = type === 'evening' ? addDays(now, 1) : now;
    const items = agenda(s, startOfDay(day), endOfDay(day), now).filter((i) => !i.done && i.source !== 'recurring');
    const label = type === 'evening' ? T(lang, 'Tomorrow', 'Morgen') : T(lang, 'Today', 'Heute');
    push({ key: 'agenda', title: label, items: items.map((i) => agendaText(lang, i)), note: items.length ? undefined : T(lang, 'Nothing scheduled.', 'Nichts geplant.') });
    if (type === 'evening') {
      const doneToday = s.tasks.filter((t) => t.status === 'done' && t.completed_at && iso(new Date(t.completed_at)) === iso(now));
      push({ key: 'done', title: T(lang, 'Done today', 'Heute erledigt'), items: doneToday.slice(0, 8).map((t) => ({ text: t.title, href: `/tasks?open=${t.id}`, tone: 'good' as Tone })) });
    }
    push({
      key: 'attention', title: T(lang, 'Needs attention', 'Braucht Aufmerksamkeit'),
      items: [
        ...od.slice(0, 5).map((t) => ({ text: `${t.title}`, sub: T(lang, `overdue since ${fmtDay(lang, new Date(t.due_at!))}`, `überfällig seit ${fmtDay(lang, new Date(t.due_at!))}`), href: `/tasks?open=${t.id}`, tone: 'bad' as Tone })),
        ...(od.length > 5 ? [{ text: T(lang, `+ ${od.length - 5} more overdue tasks`, `+ ${od.length - 5} weitere überfällige Aufgaben`), href: '/tasks', tone: 'bad' as Tone }] : []),
        ...odPay.slice(0, 5).map((t) => ({ text: T(lang, `Pay ${t.counterparty ?? t.description ?? 'bill'}`, `${t.counterparty ?? t.description ?? 'Rechnung'} bezahlen`), sub: `${fmtMoney(t.amount, t.currency)} · ${T(lang, 'was due', 'fällig seit')} ${fmtDay(lang, d(t.due_date ?? t.booking_date))}`, href: `/finance?tab=open&open=${t.id}`, tone: 'bad' as Tone })),
      ],
    });
    const week = agenda(s, startOfDay(addDays(now, type === 'evening' ? 1 : 0)), endOfDay(addDays(now, 7)), now).filter((i) => i.source === 'payable' || i.source === 'recurring');
    const outflow = week.filter((i) => i.source === 'payable' || i.title.startsWith('Due')).reduce((x, i) => x + (i.amount ?? 0), 0);
    push({ key: 'money', title: T(lang, 'Payments in the next 7 days', 'Zahlungen in den nächsten 7 Tagen'), items: week.slice(0, 8).map((i) => agendaText(lang, i, true)), note: week.length ? T(lang, `${fmtMoney(outflow)} going out`, `${fmtMoney(outflow)} gehen raus`) : undefined });
    push(habitSection(lang, s, now, type === 'evening'));
    push(lifeSection(lang, s, now, type === 'evening' ? 7 : 14));
    push(deadlineSection(lang, s, now, 30));
    push(conflictSection(lang, s, now));
    push(riskSection(lang, s, now));
    const today = sections.find((x) => x.key === 'agenda')?.items.length ?? 0;
    const headline = [
      type === 'evening' ? T(lang, `${plural(lang, today, ['item', 'items'], ['Eintrag', 'Einträge'])} tomorrow`, `${plural(lang, today, ['item', 'items'], ['Eintrag', 'Einträge'])} morgen`) : T(lang, `${plural(lang, today, ['item', 'items'], ['Eintrag', 'Einträge'])} today`, `${plural(lang, today, ['item', 'items'], ['Eintrag', 'Einträge'])} heute`),
      od.length + odPay.length ? T(lang, `${od.length + odPay.length} overdue`, `${od.length + odPay.length} überfällig`) : null,
      outflow ? T(lang, `${fmtMoney(outflow)} due this week`, `${fmtMoney(outflow)} fällig diese Woche`) : null,
    ].filter(Boolean).join(' · ');
    return { type, lang, title: type === 'evening' ? T(lang, 'Evening review', 'Abendrückblick') : T(lang, `Good ${now.getHours() < 12 ? 'morning' : now.getHours() < 18 ? 'afternoon' : 'evening'}`, now.getHours() < 12 ? 'Guten Morgen' : now.getHours() < 18 ? 'Guten Tag' : 'Guten Abend'), headline, sections };
  }

  if (type === 'weekly') {
    const from = iso(subDays(now, 7)), prevFrom = iso(subDays(now, 14)), to = iso(now);
    const done = s.tasks.filter((t) => t.status === 'done' && t.completed_at && t.completed_at.slice(0, 10) > from);
    const spent = paidIn(s, 'expense', from, to), spentPrev = paidIn(s, 'expense', prevFrom, from), earned = paidIn(s, 'income', from, to);
    const change = pct(spent, spentPrev);
    push({ key: 'done', title: T(lang, 'Last 7 days', 'Letzte 7 Tage'), items: [
      { text: T(lang, `${plural(lang, done.length, ['task', 'tasks'], ['Aufgabe', 'Aufgaben'])} completed`, `${plural(lang, done.length, ['task', 'tasks'], ['Aufgabe', 'Aufgaben'])} erledigt`), tone: done.length ? 'good' : 'info', href: '/tasks' },
      { text: T(lang, `Spent ${fmtMoney(spent)}`, `${fmtMoney(spent)} ausgegeben`), sub: change == null ? undefined : T(lang, `${change >= 0 ? '+' : ''}${change} % vs. the week before`, `${change >= 0 ? '+' : ''}${change} % ggü. Vorwoche`), tone: change != null && change > 25 ? 'warn' : 'info', href: '/finance?tab=transactions' },
      ...(earned ? [{ text: T(lang, `Received ${fmtMoney(earned)}`, `${fmtMoney(earned)} eingenommen`), tone: 'good' as Tone, href: '/finance?tab=transactions' }] : []),
      ...done.slice(0, 5).map((t) => ({ text: `✓ ${t.title}`, href: `/tasks?open=${t.id}` })),
    ] });
    push({ key: 'attention', title: T(lang, 'Still open', 'Noch offen'), items: [
      ...(od.length ? [{ text: T(lang, `${plural(lang, od.length, ['overdue task', 'overdue tasks'], ['überfällige Aufgabe', 'überfällige Aufgaben'])}`, `${plural(lang, od.length, ['overdue task', 'overdue tasks'], ['überfällige Aufgabe', 'überfällige Aufgaben'])}`), href: '/tasks', tone: 'bad' as Tone }] : []),
      ...(odPay.length ? [{ text: T(lang, `${plural(lang, odPay.length, ['overdue bill', 'overdue bills'], ['überfällige Rechnung', 'überfällige Rechnungen'])} (${fmtMoney(odPay.reduce((x, t) => x + Number(t.amount), 0))})`, `${plural(lang, odPay.length, ['overdue bill', 'overdue bills'], ['überfällige Rechnung', 'überfällige Rechnungen'])} (${fmtMoney(odPay.reduce((x, t) => x + Number(t.amount), 0))})`), href: '/finance?tab=open', tone: 'bad' as Tone }] : []),
    ] });
    const next = agenda(s, startOfDay(addDays(now, 1)), endOfDay(addDays(now, 7)), now).filter((i) => !i.done);
    const nextBills = next.filter((i) => i.source === 'payable' || i.source === 'recurring');
    push({ key: 'next', title: T(lang, 'Next 7 days', 'Nächste 7 Tage'), items: next.filter((i) => i.source !== 'recurring').slice(0, 10).map((i) => agendaText(lang, i, true)), note: nextBills.length ? T(lang, `${plural(lang, nextBills.length, ['payment', 'payments'], ['Zahlung', 'Zahlungen'])} due, ${fmtMoney(nextBills.reduce((x, i) => x + (i.amount ?? 0), 0))}`, `${plural(lang, nextBills.length, ['payment', 'payments'], ['Zahlung', 'Zahlungen'])} fällig, ${fmtMoney(nextBills.reduce((x, i) => x + (i.amount ?? 0), 0))}`) : undefined });
    push(conflictSection(lang, s, now));
    push(lifeSection(lang, s, now, 14));
    push(deadlineSection(lang, s, now, 30));
    push(riskSection(lang, s, now));
    return { type, lang, title: T(lang, 'Weekly review', 'Wochenrückblick'), headline: [T(lang, `${done.length} done`, `${done.length} erledigt`), T(lang, `${fmtMoney(spent)} spent`, `${fmtMoney(spent)} ausgegeben`), T(lang, `${next.length} coming up`, `${next.length} stehen an`)].join(' · '), sections };
  }

  // monthly: the last full month compared with the month before
  const m = subMonths(now, 1), mFrom = iso(startOfMonth(m)), mTo = iso(endOfMonth(m));
  const p = subMonths(now, 2), pFrom = iso(startOfMonth(p)), pTo = iso(endOfMonth(p));
  const inc = paidIn(s, 'income', mFrom, mTo), exp = paidIn(s, 'expense', mFrom, mTo), incP = paidIn(s, 'income', pFrom, pTo), expP = paidIn(s, 'expense', pFrom, pTo);
  const monthName = fmtDay(lang, m, 'MMMM yyyy');
  push({ key: 'totals', title: monthName, items: [
    { text: T(lang, `Income ${fmtMoney(inc)}`, `Einnahmen ${fmtMoney(inc)}`), sub: pct(inc, incP) == null ? undefined : T(lang, `${pct(inc, incP)! >= 0 ? '+' : ''}${pct(inc, incP)} % vs. previous month`, `${pct(inc, incP)! >= 0 ? '+' : ''}${pct(inc, incP)} % ggü. Vormonat`), tone: 'good' },
    { text: T(lang, `Expenses ${fmtMoney(exp)}`, `Ausgaben ${fmtMoney(exp)}`), sub: pct(exp, expP) == null ? undefined : T(lang, `${pct(exp, expP)! >= 0 ? '+' : ''}${pct(exp, expP)} % vs. previous month`, `${pct(exp, expP)! >= 0 ? '+' : ''}${pct(exp, expP)} % ggü. Vormonat`), tone: pct(exp, expP) != null && pct(exp, expP)! > 15 ? 'warn' : 'info' },
    { text: T(lang, `Net ${fmtMoney(inc - exp, 'EUR', { sign: true })}`, `Saldo ${fmtMoney(inc - exp, 'EUR', { sign: true })}`), sub: inc > 0 ? T(lang, `savings rate ${Math.round(((inc - exp) / inc) * 100)} %`, `Sparquote ${Math.round(((inc - exp) / inc) * 100)} %`) : undefined, tone: inc - exp >= 0 ? 'good' : 'bad' },
  ], note: T(lang, 'Paid transactions only.', 'Nur bezahlte Buchungen.') });
  const byCat = new Map<string, number>();
  for (const t of s.transactions) if (t.kind === 'expense' && t.status === 'paid' && (t.paid_at ?? t.booking_date) >= mFrom && (t.paid_at ?? t.booking_date) <= mTo) byCat.set(t.category_id ?? '-', (byCat.get(t.category_id ?? '-') ?? 0) + Number(t.amount));
  push({ key: 'categories', title: T(lang, 'Where the money went', 'Wohin das Geld ging'), items: [...byCat.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([c, v]) => ({ text: s.categories.find((x) => x.id === c)?.name ?? T(lang, 'Uncategorised', 'Ohne Kategorie'), sub: `${fmtMoney(v)}${exp ? ` · ${Math.round((v / exp) * 100)} %` : ''}`, amount: round2(v), href: '/finance' })) });
  const subs = s.recurring.filter((r) => r.active && r.kind === 'expense');
  if (subs.length) push({ key: 'subscriptions', title: T(lang, 'Recurring costs', 'Laufende Kosten'), items: [{ text: T(lang, `${plural(lang, subs.length, ['recurring payment', 'recurring payments'], ['wiederkehrende Zahlung', 'wiederkehrende Zahlungen'])}: ${fmtMoney(subs.reduce((x, r) => x + monthlyCost(Number(r.amount), r.frequency), 0))} / month`, `${plural(lang, subs.length, ['recurring payment', 'recurring payments'], ['wiederkehrende Zahlung', 'wiederkehrende Zahlungen'])}: ${fmtMoney(subs.reduce((x, r) => x + monthlyCost(Number(r.amount), r.frequency), 0))} / Monat`), href: '/finance?tab=insights' }] });
  const budgets = budgetVsActual(s.budgets, s.transactions, s.categories, endOfMonth(m));
  if (budgets.length) push({ key: 'budgets', title: T(lang, 'Budgets', 'Budgets'), items: budgets.map((b) => ({ text: `${b.name}: ${fmtMoney(b.spent)} / ${fmtMoney(b.limit)}`, tone: (b.state === 'over' ? 'bad' : b.state === 'warn' ? 'warn' : 'good') as Tone, href: '/finance?tab=budgets' })) });
  const doneM = s.tasks.filter((t) => t.status === 'done' && t.completed_at && t.completed_at.slice(0, 10) >= mFrom && t.completed_at.slice(0, 10) <= mTo).length;
  push({ key: 'tasks', title: T(lang, 'Tasks', 'Aufgaben'), items: [{ text: T(lang, `${plural(lang, doneM, ['task', 'tasks'], ['Aufgabe', 'Aufgaben'])} completed in ${monthName}`, `${plural(lang, doneM, ['task', 'tasks'], ['Aufgabe', 'Aufgaben'])} im ${monthName} erledigt`), tone: 'good', href: '/tasks' }, ...(od.length ? [{ text: T(lang, `${od.length} overdue now`, `${od.length} jetzt überfällig`), tone: 'bad' as Tone, href: '/tasks' }] : [])] });
  push(deadlineSection(lang, s, now, 45));
  return { type, lang, title: T(lang, `Monthly summary · ${monthName}`, `Monatsübersicht · ${monthName}`), headline: [T(lang, `Income ${fmtMoney(inc)}`, `Einnahmen ${fmtMoney(inc)}`), T(lang, `Expenses ${fmtMoney(exp)}`, `Ausgaben ${fmtMoney(exp)}`), T(lang, `Net ${fmtMoney(inc - exp, 'EUR', { sign: true })}`, `Saldo ${fmtMoney(inc - exp, 'EUR', { sign: true })}`)].join(' · '), sections };
}

// ───────────────────────── questions answered without AI ─────────────────────────

export interface Answer { text: string; items: BriefItem[] }

function range(q: string, now: Date): { from: Date; to: Date; label: [string, string] } | null {
  if (/\b(today|heute)\b/.test(q)) return { from: startOfDay(now), to: endOfDay(now), label: ['today', 'heute'] };
  if (/\b(tomorrow|morgen)\b/.test(q) && !/übermorgen/.test(q)) return { from: startOfDay(addDays(now, 1)), to: endOfDay(addDays(now, 1)), label: ['tomorrow', 'morgen'] };
  if (/\b(next week|nächste[nr]? woche)\b/.test(q)) return { from: startOfDay(addDays(now, 7 - ((now.getDay() + 6) % 7))), to: endOfDay(addDays(now, 13 - ((now.getDay() + 6) % 7))), label: ['next week', 'nächste Woche'] };
  if (/\b(this week|diese[rn]? woche|week|woche)\b/.test(q)) return { from: startOfDay(now), to: endOfDay(addDays(now, 6 - ((now.getDay() + 6) % 7))), label: ['this week', 'diese Woche'] };
  if (/\b(last month|letzte[nr]? monat|vormonat|previous month)\b/.test(q)) { const m = subMonths(now, 1); return { from: startOfMonth(m), to: endOfMonth(m), label: ['last month', 'letzten Monat'] }; }
  if (/\b(this month|diese[nr]? monat|month|monat)\b/.test(q)) return { from: startOfMonth(now), to: endOfMonth(now), label: ['this month', 'diesen Monat'] };
  return null;
}

/**
 * Common questions answered straight from the records (EN/DE). Returns null when the question needs AI.
 */
export function answerQuestion(question: string, s: Snapshot, lang: Lang, now: Date = new Date()): Answer | null {
  const q = question.toLowerCase();
  const L = (en: string, de: string) => T(lang, en, de);

  if (/(overdue|überfällig|verpasst|missed|late\b|behind)/.test(q)) {
    const od = overdueTasks(s, now), pay = openTx(s, 'expense').filter((t) => (t.due_date ?? t.booking_date) < iso(now)), rec = openTx(s, 'income').filter((t) => (t.due_date ?? t.booking_date) < iso(now));
    const items: BriefItem[] = [
      ...od.map((t) => ({ text: t.title, sub: L(`due ${fmtDay(lang, new Date(t.due_at!))}`, `fällig ${fmtDay(lang, new Date(t.due_at!))}`), href: `/tasks?open=${t.id}`, tone: 'bad' as Tone })),
      ...pay.map((t) => ({ text: L(`Pay ${t.counterparty ?? t.description ?? 'bill'}`, `${t.counterparty ?? t.description ?? 'Rechnung'} bezahlen`), sub: `${fmtMoney(t.amount)} · ${fmtDay(lang, d(t.due_date ?? t.booking_date))}`, href: `/finance?tab=open&open=${t.id}`, tone: 'bad' as Tone })),
      ...rec.map((t) => ({ text: L(`${t.counterparty ?? 'Customer'} owes you`, `${t.counterparty ?? 'Kunde'} schuldet dir`), sub: `${fmtMoney(t.amount)} · ${fmtDay(lang, d(t.due_date ?? t.booking_date))}`, href: `/finance?tab=open&open=${t.id}`, tone: 'warn' as Tone })),
    ];
    return { text: items.length ? L(`${od.length} overdue tasks, ${pay.length} overdue bills, ${rec.length} late receivables.`, `${od.length} überfällige Aufgaben, ${pay.length} überfällige Rechnungen, ${rec.length} offene Forderungen.`) : L('Nothing is overdue. 🎉', 'Nichts ist überfällig. 🎉'), items: items.slice(0, 15) };
  }

  const r = range(q, now);
  const isSpend = /(spend|spent|spending|ausgegeben|ausgaben|kosten|cost|paid for|bezahlt)/.test(q);
  const isIncome = /(income|earned|einnahmen|eingenommen|verdient|revenue|umsatz)/.test(q);
  if (isSpend || isIncome) {
    const rr = r ?? { from: startOfMonth(now), to: endOfMonth(now), label: ['this month', 'diesen Monat'] as [string, string] };
    const kind = isIncome && !isSpend ? 'income' : 'expense';
    const cat = s.categories.find((c) => c.name.length > 2 && q.includes(c.name.toLowerCase()));
    const who = !cat ? q.match(/\b(?:on|at|for|bei|für|an)\s+([\p{L}\d][\p{L}\d .&-]{1,40}?)(?:\s+(?:this|last|in|im|diesen|letzten|today|heute|ausgegeben|eingenommen|bezahlt|gezahlt|gekostet|so far|bisher)\b|[?.!]|$)/u)?.[1]?.trim() : undefined;
    const list = s.transactions.filter((t) => t.kind === kind && t.status === 'paid' && (t.paid_at ?? t.booking_date) >= iso(rr.from) && (t.paid_at ?? t.booking_date) <= iso(rr.to)
      && (!cat || t.category_id === cat.id) && (!who || `${t.counterparty ?? ''} ${t.description ?? ''}`.toLowerCase().includes(who)));
    const total = round2(list.reduce((x, t) => x + Number(t.amount), 0));
    const subject = cat ? ` ${L('on', 'für')} ${cat.name}` : who ? ` ${L('on', 'bei')} ${who}` : '';
    return {
      text: kind === 'expense' ? L(`You spent ${fmtMoney(total)}${subject} ${rr.label[0]} (${plural(lang, list.length, ['payment', 'payments'], ['Zahlung', 'Zahlungen'])}).`, `Du hast ${rr.label[1]}${subject} ${fmtMoney(total)} ausgegeben (${plural(lang, list.length, ['payment', 'payments'], ['Zahlung', 'Zahlungen'])}).`)
        : L(`You received ${fmtMoney(total)}${subject} ${rr.label[0]} (${plural(lang, list.length, ['payment', 'payments'], ['Zahlung', 'Zahlungen'])}).`, `Du hast ${rr.label[1]}${subject} ${fmtMoney(total)} eingenommen (${plural(lang, list.length, ['payment', 'payments'], ['Zahlung', 'Zahlungen'])}).`),
      items: [...list].sort((a, b) => Number(b.amount) - Number(a.amount)).slice(0, 8).map((t) => ({ text: t.counterparty ?? t.description ?? '—', sub: `${fmtMoney(t.amount)} · ${fmtDay(lang, d(t.paid_at ?? t.booking_date))}`, href: `/finance?tab=transactions&open=${t.id}` })),
    };
  }

  if (/(bills?|rechnung|payables?|to pay|zu zahlen|offene posten|open items|schulde)/.test(q)) {
    const pay = openTx(s, 'expense').sort((a, b) => (a.due_date ?? a.booking_date).localeCompare(b.due_date ?? b.booking_date));
    const total = round2(pay.reduce((x, t) => x + Number(t.amount), 0));
    return { text: pay.length ? L(`${plural(lang, pay.length, ['open bill', 'open bills'], ['offene Rechnung', 'offene Rechnungen'])}, ${fmtMoney(total)} in total.`, `${plural(lang, pay.length, ['offene Rechnung', 'offene Rechnungen'], ['offene Rechnung', 'offene Rechnungen'])}, insgesamt ${fmtMoney(total)}.`) : L('No open bills.', 'Keine offenen Rechnungen.'), items: pay.slice(0, 10).map((t) => ({ text: t.counterparty ?? t.description ?? '—', sub: `${fmtMoney(t.amount)} · ${L('due', 'fällig')} ${fmtDay(lang, d(t.due_date ?? t.booking_date))}`, href: `/finance?tab=open&open=${t.id}`, tone: (t.due_date ?? t.booking_date) < iso(now) ? 'bad' as Tone : undefined })) };
  }

  if (/(balance|kontostand|guthaben|how much (money )?do i have|wie viel geld)/.test(q) && s.balance != null) {
    return { text: L(`Your accounts hold ${fmtMoney(s.balance)} in total.`, `Auf deinen Konten sind insgesamt ${fmtMoney(s.balance)}.`), items: [{ text: L('See the 30-day forecast', '30-Tage-Prognose ansehen'), href: '/finance?tab=insights' }] };
  }

  if (/(birthday|geburtstag|bday)/.test(q) && s.contacts) {
    const list = upcomingBirthdays(s.contacts, now, 60);
    return { text: list.length ? L(`${plural(lang, list.length, ['birthday', 'birthdays'], ['Geburtstag', 'Geburtstage'])} in the next 60 days.`, `${plural(lang, list.length, ['Geburtstag', 'Geburtstage'], ['Geburtstag', 'Geburtstage'])} in den nächsten 60 Tagen.`) : L('No birthdays in the next 60 days.', 'Keine Geburtstage in den nächsten 60 Tagen.'),
      items: list.slice(0, 12).map((b) => ({ text: b.contact.name, sub: `${fmtDay(lang, b.date)}${b.turning ? ` · ${L('turns', 'wird')} ${b.turning}` : ''}`, href: `/life?tab=people&open=${b.contact.id}` })) };
  }

  if (/(cancel|kündig|contract|vertr[aä]g|renew|verläng)/.test(q)) {
    const sec = deadlineSection(lang, s, now, 90);
    return { text: sec ? L(`${sec.items.length} cancellation deadlines in the next 90 days.`, `${sec.items.length} Kündigungsfristen in den nächsten 90 Tagen.`) : L('No cancellation deadlines in the next 90 days.', 'Keine Kündigungsfristen in den nächsten 90 Tagen.'), items: sec?.items ?? [] };
  }

  if (/(conflict|overlap|clash|überschneid|konflikt|doppelt gebucht)/.test(q)) {
    const sec = conflictSection(lang, s, now, 14);
    return { text: sec ? L(`${sec.items.length} overlapping appointments in the next 14 days.`, `${sec.items.length} Terminüberschneidungen in den nächsten 14 Tagen.`) : L('No overlapping appointments in the next 14 days.', 'Keine Terminüberschneidungen in den nächsten 14 Tagen.'), items: sec?.items ?? [] };
  }

  if (r && /(what|was|plan|schedule|agenda|termin|appointment|calendar|kalender|due|fällig|on\b|have|habe|anstehen|los\b)/.test(q)) {
    const items = agenda(s, r.from, r.to, now).filter((i) => !i.done);
    return { text: items.length ? L(`${plural(lang, items.length, ['item', 'items'], ['Eintrag', 'Einträge'])} ${r.label[0]}.`, `${plural(lang, items.length, ['item', 'items'], ['Eintrag', 'Einträge'])} ${r.label[1]}.`) : L(`Nothing planned ${r.label[0]}.`, `${r.label[1][0].toUpperCase()}${r.label[1].slice(1)} ist nichts geplant.`), items: items.slice(0, 15).map((i) => agendaText(lang, i, r.to.getTime() - r.from.getTime() > 86400_000)) };
  }
  return null;
}

// ───────────────────────── commands → proposed records ─────────────────────────

export type ActionType = 'task' | 'event' | 'expense' | 'income';
export interface ProposedAction {
  id: string; type: ActionType; workspace_id: string | null; title: string; date: string | null; time: string | null;
  amount: number | null; counterparty: string | null; category_name: string | null; priority: 'low' | 'medium' | 'high' | 'urgent'; confidence: number;
}

/** "Is this a question?" — questions are answered, everything else is treated as something to create. */
export function isQuestion(text: string): boolean {
  const t = text.trim().toLowerCase();
  return t.endsWith('?') || /^(what|when|where|which|who|how|why|is|are|do|does|did|can|could|should|show|list|tell|give me|was|wann|wo|welche[rsmn]?|wer|wie|warum|ist|sind|habe|hab|zeig|liste|gibt es|brauche|kann)\b/.test(t);
}

/** One proposed record per line (or ';'-separated part). Nothing is saved until the user confirms. */
export function proposeActions(text: string, ctx: ClassifyContext): ProposedAction[] {
  return text.split(/\n|;/).map((s) => s.trim()).filter((s) => s.length > 1).slice(0, 8).map((part, i) => {
    const sug: InboxSuggestion = classifyText(part, ctx);
    const type: ActionType = sug.record_type === 'contract' ? 'task' : sug.record_type;
    const title = sug.title.replace(/^(add|create|new|remind me to|erinnere mich( daran)?,?|neue[rns]?|füge|trag(e)?|bitte)\s+/i, '').replace(/^\w/, (c) => c.toUpperCase());
    return { id: `a${i}-${Date.now().toString(36)}`, type, workspace_id: sug.workspace_id, title, date: sug.date, time: sug.time, amount: sug.amount, counterparty: sug.counterparty, category_name: sug.category_name, priority: sug.priority, confidence: sug.confidence };
  });
}

/** Compact, size-limited context sent to the AI with a question (only when the user allowed it). */
export function compactContext(s: Snapshot, now: Date = new Date()) {
  const ws = (id: string) => s.workspaces.find((w) => w.id === id)?.name ?? '';
  const cat = (id: string | null) => (id ? s.categories.find((c) => c.id === id)?.name ?? null : null);
  const from = iso(subDays(now, 62));
  return {
    now: format(now, "yyyy-MM-dd'T'HH:mm (EEEE)"),
    balance_total: s.balance,
    workspaces: s.workspaces.map((w) => ({ id: w.id, name: w.name, kind: w.kind })),
    open_tasks: s.tasks.filter((t) => t.status !== 'done').slice(0, 120).map((t) => ({ id: t.id, title: t.title, due: t.due_at ? (t.due_all_day ? t.due_at.slice(0, 10) : format(new Date(t.due_at), 'yyyy-MM-dd HH:mm')) : null, priority: t.priority, ws: ws(t.workspace_id) })),
    recently_done: s.tasks.filter((t) => t.status === 'done').slice(0, 40).map((t) => ({ id: t.id, title: t.title, done: t.completed_at?.slice(0, 10) })),
    appointments: buildAgenda({ tasks: [], events: s.events, transactions: [], recurring: [], contracts: [] }, startOfDay(subDays(now, 7)), endOfDay(addDays(now, 35)), now).slice(0, 120).map((e) => ({ id: e.id, title: e.title, start: e.allDay ? iso(e.start) : format(e.start, 'yyyy-MM-dd HH:mm'), end: e.end ? format(e.end, 'HH:mm') : null, ws: ws(e.workspace_id) })),
    open_bills_and_receivables: s.transactions.filter((t) => t.status === 'open').slice(0, 80).map((t) => ({ id: t.id, kind: t.kind === 'income' ? 'receivable' : 'payable', who: t.counterparty, amount: Number(t.amount), due: t.due_date ?? t.booking_date, ws: ws(t.workspace_id) })),
    payments_last_2_months: s.transactions.filter((t) => t.status === 'paid' && t.kind !== 'transfer' && (t.paid_at ?? t.booking_date) >= from).slice(0, 250).map((t) => ({ id: t.id, kind: t.kind, who: t.counterparty, what: t.description?.slice(0, 60) ?? null, amount: Number(t.amount), date: t.paid_at ?? t.booking_date, category: cat(t.category_id) })),
    recurring: s.recurring.filter((r) => r.active).map((r) => ({ id: r.id, kind: r.kind, who: r.counterparty, amount: Number(r.amount), every: r.frequency })),
    contracts: s.contracts.filter((c) => c.status !== 'cancelled' && c.status !== 'expired').slice(0, 60).map((c) => { const sch = contractSchedule(c, now); return { id: c.id, partner: c.partner, title: c.title, status: c.status, cancel_by: sch.cancellationDeadline, term_end: sch.termEnd }; }),
    budgets: budgetVsActual(s.budgets, s.transactions, s.categories, now).map((b) => ({ name: b.name, limit: b.limit, spent: b.spent })),
  };
}
