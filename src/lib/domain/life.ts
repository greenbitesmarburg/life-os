/**
 * Life & goal management (Phase 2 · increment 4): habit streaks, birthdays, keep-in-touch, warranties,
 * maintenance, goal progress, focus time, free slots for time-blocking, and the matching reminders.
 * Pure functions — no database, no clock unless passed in.
 */
import { addDays, addMonths, differenceInCalendarDays, format, startOfDay, startOfWeek, subDays } from 'date-fns';
import type { Contact, FocusSession, GoalMilestone, Habit, LifeGoal, OwnedItem } from '../types';
import { d, iso } from './dates';
import type { NotificationDraft } from './notifications';

/** ISO weekday: 1 = Monday … 7 = Sunday */
export const isoWeekday = (date: Date) => ((date.getDay() + 6) % 7) + 1;

// ───────────────────────── habits ─────────────────────────

export interface HabitStats {
  unit: 'days' | 'weeks';
  dueToday: boolean;
  doneToday: boolean;
  current: number;      // current streak (days or weeks)
  best: number;         // best streak in the last year
  rate30: number;       // share of due days (or weeks) completed in the last 30 days, 0..1
  thisWeek: number;     // ticks this week
  target: number;       // ticks per week that count as "on track"
}

export function isDueOn(h: Pick<Habit, 'frequency' | 'weekdays'>, date: Date): boolean {
  return h.frequency === 'weekly' || h.weekdays.includes(isoWeekday(date));
}

export function habitStats(h: Habit, days: Iterable<string>, now: Date = new Date()): HabitStats {
  const done = new Set(days);
  const today = startOfDay(now);
  const t = iso(today);
  const weekStart = startOfWeek(today, { weekStartsOn: 1 });
  const thisWeek = [...done].filter((x) => x >= iso(weekStart) && x <= t).length;

  if (h.frequency === 'weekly') {
    const met = (w: Date) => { let n = 0; for (let i = 0; i < 7; i++) if (done.has(iso(addDays(w, i)))) n++; return n >= h.per_week; };
    // current: this week counts only once met; an unfinished current week doesn't break the streak
    let current = met(weekStart) ? 1 : 0;
    for (let w = subDays(weekStart, 7); met(w); w = subDays(w, 7)) current++;
    let best = 0, run = 0;
    for (let i = 52; i >= 0; i--) { const w = subDays(weekStart, i * 7); if (met(w)) best = Math.max(best, ++run); else if (i > 0) run = 0; }
    const weeks = [1, 2, 3, 4].map((i) => subDays(weekStart, i * 7));
    return { unit: 'weeks', dueToday: true, doneToday: done.has(t), current, best: Math.max(best, current), rate30: weeks.filter(met).length / weeks.length, thisWeek, target: h.per_week };
  }

  const dueToday = isDueOn(h, today);
  // current: walk back over due days; today only counts once ticked
  let current = 0;
  for (let i = done.has(t) || !dueToday ? 0 : 1; i < 400; i++) {
    const day = subDays(today, i);
    if (!isDueOn(h, day)) continue;
    if (done.has(iso(day))) current++; else break;
  }
  let best = 0, run = 0;
  for (let i = 365; i >= 0; i--) {
    const day = subDays(today, i);
    if (!isDueOn(h, day)) continue;
    if (done.has(iso(day))) best = Math.max(best, ++run); else if (i > 0) run = 0;
  }
  let due = 0, hit = 0;
  for (let i = 0; i < 30; i++) {
    const day = subDays(today, i);
    if (!isDueOn(h, day) || (i === 0 && !done.has(t))) continue;
    due++; if (done.has(iso(day))) hit++;
  }
  return { unit: 'days', dueToday, doneToday: done.has(t), current, best: Math.max(best, current), rate30: due ? hit / due : 0, thisWeek, target: h.weekdays.length };
}

// ───────────────────────── people ─────────────────────────

export interface Birthday { contact: Contact; date: Date; days: number; turning: number | null }

export function nextBirthday(c: Contact, now: Date = new Date()): Birthday | null {
  if (!c.birthday_month || !c.birthday_day) return null;
  const today = startOfDay(now);
  const on = (year: number) => {
    const leap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
    const day = c.birthday_month === 2 && c.birthday_day === 29 && !leap ? 28 : c.birthday_day!;
    return new Date(year, c.birthday_month! - 1, day);
  };
  let date = on(today.getFullYear());
  if (date < today) date = on(today.getFullYear() + 1);
  return { contact: c, date, days: differenceInCalendarDays(date, today), turning: c.birth_year ? date.getFullYear() - c.birth_year : null };
}

export function upcomingBirthdays(contacts: Contact[], now: Date = new Date(), withinDays = 30): Birthday[] {
  return contacts.filter((c) => !c.archived).map((c) => nextBirthday(c, now)).filter((b): b is Birthday => Boolean(b) && b!.days <= withinDays).sort((a, b) => a.days - b.days);
}

/** People you wanted to stay in touch with and haven't contacted for longer than planned. */
export function touchDue(contacts: Contact[], now: Date = new Date()): { contact: Contact; overdueBy: number; since: number | null }[] {
  const today = startOfDay(now);
  return contacts.filter((c) => !c.archived && c.keep_in_touch_days).map((c) => {
    const since = c.last_contact_on ? differenceInCalendarDays(today, d(c.last_contact_on)) : null;
    return { contact: c, since, overdueBy: since == null ? c.keep_in_touch_days! : since - c.keep_in_touch_days! };
  }).filter((x) => x.overdueBy >= 0).sort((a, b) => b.overdueBy - a.overdueBy);
}

// ───────────────────────── things ─────────────────────────

export type WarrantyState = 'none' | 'active' | 'expiring' | 'expired';
export function warranty(item: Pick<OwnedItem, 'warranty_until'>, now: Date = new Date(), soonDays = 60): { state: WarrantyState; daysLeft: number | null } {
  if (!item.warranty_until) return { state: 'none', daysLeft: null };
  const daysLeft = differenceInCalendarDays(d(item.warranty_until), startOfDay(now));
  return { state: daysLeft < 0 ? 'expired' : daysLeft <= soonDays ? 'expiring' : 'active', daysLeft };
}

/** German statutory warranty (Gewährleistung) is 2 years from purchase — used as a suggestion in the form. */
export const statutoryWarrantyUntil = (purchasedOn: string) => iso(subDays(addMonths(d(purchasedOn), 24), 1));

export function nextMaintenance(item: Pick<OwnedItem, 'maintenance_every_months' | 'last_maintenance_on' | 'purchased_on'>, now: Date = new Date()): { date: string; days: number } | null {
  const base = item.last_maintenance_on ?? item.purchased_on;
  if (!item.maintenance_every_months || !base) return null;
  const date = addMonths(d(base), item.maintenance_every_months);
  return { date: iso(date), days: differenceInCalendarDays(date, startOfDay(now)) };
}

// ───────────────────────── goals ─────────────────────────

export interface LifeGoalProgress { done: number; total: number; pct: number; next: GoalMilestone | null; overdue: number; daysLeft: number | null; onTrack: boolean | null }

export function lifeGoalProgress(g: LifeGoal, milestones: GoalMilestone[], now: Date = new Date()): LifeGoalProgress {
  const ms = milestones.filter((m) => m.goal_id === g.id).sort((a, b) => a.position - b.position || (a.due_date ?? '9').localeCompare(b.due_date ?? '9'));
  const done = ms.filter((m) => m.done_at).length;
  const t = iso(now);
  const pct = g.status === 'achieved' ? 1 : ms.length ? done / ms.length : 0;
  const daysLeft = g.target_date ? differenceInCalendarDays(d(g.target_date), startOfDay(now)) : null;
  let onTrack: boolean | null = null;
  if (g.status === 'active' && g.target_date && ms.length) {
    const start = startOfDay(new Date(g.created_at));
    const span = Math.max(1, differenceInCalendarDays(d(g.target_date), start));
    const elapsed = Math.min(1, Math.max(0, differenceInCalendarDays(startOfDay(now), start) / span));
    onTrack = pct + 0.15 >= elapsed;
  }
  return { done, total: ms.length, pct, next: ms.find((m) => !m.done_at) ?? null, overdue: ms.filter((m) => !m.done_at && m.due_date && m.due_date < t).length, daysLeft, onTrack };
}

// ───────────────────────── focus & time blocks ─────────────────────────

export function focusMinutes(sessions: FocusSession[], from: Date, to: Date): number {
  let ms = 0;
  for (const s of sessions) {
    if (!s.ended_at) continue;
    const a = Math.max(new Date(s.started_at).getTime(), from.getTime());
    const b = Math.min(new Date(s.ended_at).getTime(), to.getTime());
    if (b > a) ms += b - a;
  }
  return Math.round(ms / 60000);
}

/** Free gaps between busy intervals on one day, inside working hours — for placing a time block. */
export function freeSlots(busy: { start: Date; end: Date }[], day: Date, opts: { fromHour?: number; toHour?: number; minMinutes?: number; now?: Date } = {}): { start: Date; end: Date }[] {
  const { fromHour = 8, toHour = 20, minMinutes = 30, now } = opts;
  let cursor = new Date(day.getFullYear(), day.getMonth(), day.getDate(), fromHour);
  const close = new Date(day.getFullYear(), day.getMonth(), day.getDate(), toHour);
  if (now && iso(now) === iso(day) && now > cursor) cursor = new Date(Math.ceil(now.getTime() / (15 * 60000)) * 15 * 60000);  // next quarter hour
  const out: { start: Date; end: Date }[] = [];
  for (const b of [...busy].sort((x, y) => x.start.getTime() - y.start.getTime())) {
    if (b.end <= cursor) continue;
    if (b.start >= close) break;
    if (b.start.getTime() - cursor.getTime() >= minMinutes * 60000) out.push({ start: cursor, end: b.start });
    if (b.end > cursor) cursor = b.end;
  }
  if (close.getTime() - cursor.getTime() >= minMinutes * 60000) out.push({ start: cursor, end: close });
  return out;
}

// ───────────────────────── reminders ─────────────────────────

/** Reminders for the life module; same dedupe rules as the core engine, so running it repeatedly is safe. */
export function lifeNotifications(data: { contacts: Contact[]; items: OwnedItem[]; milestones: GoalMilestone[]; goals: LifeGoal[] }, now: Date = new Date()): NotificationDraft[] {
  const out: NotificationDraft[] = [];
  for (const b of upcomingBirthdays(data.contacts, now, 7)) {
    if (b.days !== 0 && b.days !== 1 && b.days !== 7) continue;   // a week ahead (time for a present), the day before, the day
    const when = b.days === 0 ? 'today' : b.days === 1 ? 'tomorrow' : `on ${format(b.date, 'EEEE d MMM')}`;
    out.push({ workspace_id: b.contact.workspace_id, kind: 'birthday', title: `🎂 ${b.contact.name}'s birthday ${when}`, body: b.turning ? `Turns ${b.turning}` : null, link: `/life?tab=people&open=${b.contact.id}`, due_at: iso(b.date), dedupe_key: `birthday:${b.contact.id}:${iso(b.date)}:${b.days}` });
  }
  for (const it of data.items) {
    if (it.archived) continue;
    const w = warranty(it, now, 30);
    if (w.state === 'expiring' && it.warranty_until) out.push({ workspace_id: it.workspace_id, kind: 'warranty', title: `Warranty ends ${w.daysLeft === 0 ? 'today' : w.daysLeft === 1 ? 'tomorrow' : `in ${w.daysLeft} days`}: ${it.name}`, body: `Check it for defects before ${format(d(it.warranty_until), 'd MMM yyyy')}`, link: `/life?tab=things&open=${it.id}`, due_at: it.warranty_until, dedupe_key: `warranty:${it.id}:${it.warranty_until}` });
    const m = nextMaintenance(it, now);
    if (m && m.days <= 7) out.push({ workspace_id: it.workspace_id, kind: 'maintenance', title: `${m.days < 0 ? 'Maintenance overdue' : 'Maintenance due'}: ${it.name}`, body: it.maintenance_note ?? `Due ${format(d(m.date), 'd MMM yyyy')}`, link: `/life?tab=things&open=${it.id}`, due_at: m.date, dedupe_key: `maintenance:${it.id}:${m.date}` });
  }
  const active = new Set(data.goals.filter((g) => g.status === 'active').map((g) => g.id));
  for (const ms of data.milestones) {
    if (ms.done_at || !ms.due_date || !active.has(ms.goal_id)) continue;
    const days = differenceInCalendarDays(d(ms.due_date), startOfDay(now));
    if (days > 3) continue;
    const goal = data.goals.find((g) => g.id === ms.goal_id)!;
    out.push({ workspace_id: ms.workspace_id, kind: 'milestone', title: `${days < 0 ? 'Milestone overdue' : days === 0 ? 'Milestone due today' : days === 1 ? 'Milestone due tomorrow' : `Milestone due in ${days} days`}: ${ms.title}`, body: goal.title, link: `/life?tab=goals&open=${goal.id}`, due_at: ms.due_date, dedupe_key: `milestone:${ms.id}:${ms.due_date}` });
  }
  return out;
}

export const AREA_LABEL: Record<LifeGoal['area'], string> = { health: 'Health', career: 'Career', finance: 'Finance', relationships: 'Relationships', learning: 'Learning', personal: 'Personal', business: 'Business', home: 'Home', other: 'Other' };
export const RELATION_LABEL: Record<Contact['relation'], string> = { family: 'Family', partner: 'Partner', friend: 'Friend', colleague: 'Colleague', customer: 'Customer', supplier: 'Supplier', lead: 'Lead', other: 'Other' };
export const ITEM_LABEL: Record<OwnedItem['category'], string> = { electronics: 'Electronics', appliance: 'Appliance', vehicle: 'Vehicle', furniture: 'Furniture', home: 'Home', tool: 'Tool', sports: 'Sports', equipment: 'Equipment', other: 'Other' };
