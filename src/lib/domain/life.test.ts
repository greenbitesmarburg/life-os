import { describe, expect, it } from 'vitest';
import { focusMinutes, freeSlots, habitStats, isoWeekday, lifeGoalProgress, lifeNotifications, nextBirthday, nextMaintenance, statutoryWarrantyUntil, touchDue, upcomingBirthdays, warranty } from './life';
import { iso } from './dates';
import type { Contact, FocusSession, GoalMilestone, Habit, LifeGoal, OwnedItem } from '../types';

const now = new Date(2026, 11, 4, 9, 0); // Friday 4 Dec 2026
const habit = (p: Partial<Habit> = {}): Habit => ({ id: 'h', workspace_id: 'w', goal_id: null, kind: 'habit', title: 'Read', frequency: 'daily', weekdays: [1, 2, 3, 4, 5, 6, 7], per_week: 3, time_of_day: 'any', steps: [], color: 'sky', archived: false, position: 0, created_at: '', updated_at: '', ...p });
const days = (...offsets: number[]) => offsets.map((o) => iso(new Date(2026, 11, 4 - o)));
const contact = (p: Partial<Contact> = {}): Contact => ({ id: 'c', workspace_id: 'w', name: 'Mama', relation: 'family', email: null, phone: null, birthday_month: null, birthday_day: null, birth_year: null, keep_in_touch_days: null, last_contact_on: null, notes: null, archived: false, created_at: '', updated_at: '', ...p });
const item = (p: Partial<OwnedItem> = {}): OwnedItem => ({ id: 'i', workspace_id: 'w', name: 'Washer', category: 'appliance', purchased_on: null, price: null, seller: null, serial_number: null, warranty_until: null, document_id: null, maintenance_every_months: null, last_maintenance_on: null, maintenance_note: null, notes: null, archived: false, created_at: '', updated_at: '', ...p });

describe('habits', () => {
  it('weekday helper', () => expect(isoWeekday(now)).toBe(5));
  it('daily streak does not break before today is ticked', () => {
    const s = habitStats(habit(), days(1, 2, 3, 5, 6), now);
    expect(s).toMatchObject({ dueToday: true, doneToday: false, current: 3, best: 3 });
    expect(habitStats(habit(), days(0, 1, 2, 3), now).current).toBe(4);
  });
  it('only counts the habit’s weekdays (Mon/Wed/Fri)', () => {
    // Fri 4, Wed 2, Mon 30 Nov, Fri 27 Nov done; Tue/Thu don't matter
    const s = habitStats(habit({ weekdays: [1, 3, 5] }), days(0, 2, 4, 7), now);
    expect(s.current).toBe(4);
    expect(habitStats(habit({ weekdays: [1, 2] }), [], now).dueToday).toBe(false);
  });
  it('weekly habit counts weeks that reached the target', () => {
    // this week (Mon 30 Nov – ) 2 ticks, previous week 3, the one before 3
    const s = habitStats(habit({ frequency: 'weekly', per_week: 3 }), days(0, 2, 5, 6, 7, 12, 13, 14), now);
    expect(s).toMatchObject({ unit: 'weeks', thisWeek: 2, current: 2 });
    expect(s.rate30).toBe(0.5);
  });
});

describe('people', () => {
  it('next birthday and age', () => {
    const b = nextBirthday(contact({ birthday_month: 12, birthday_day: 10, birth_year: 1966 }), now)!;
    expect([iso(b.date), b.days, b.turning]).toEqual(['2026-12-10', 6, 60]);
    expect(iso(nextBirthday(contact({ birthday_month: 3, birthday_day: 14 }), now)!.date)).toBe('2027-03-14');
    expect(iso(nextBirthday(contact({ birthday_month: 2, birthday_day: 29 }), now)!.date)).toBe('2027-02-28');
    expect(nextBirthday(contact({ birthday_month: 12, birthday_day: 4 }), now)!.days).toBe(0);
  });
  it('upcoming list and keep-in-touch', () => {
    expect(upcomingBirthdays([contact({ id: 'a', birthday_month: 12, birthday_day: 20 }), contact({ id: 'b', birthday_month: 12, birthday_day: 6 }), contact({ id: 'c' })], now).map((b) => b.contact.id)).toEqual(['b', 'a']);
    const t = touchDue([contact({ id: 'x', keep_in_touch_days: 14, last_contact_on: '2026-11-01' }), contact({ id: 'y', keep_in_touch_days: 30, last_contact_on: '2026-11-25' }), contact({ id: 'z', keep_in_touch_days: 7 })], now);
    expect(t.map((x) => [x.contact.id, x.overdueBy])).toEqual([['x', 19], ['z', 7]]);
  });
});

describe('things', () => {
  it('warranty states', () => {
    expect(warranty(item({ warranty_until: '2027-01-10' }), now)).toEqual({ state: 'expiring', daysLeft: 37 });
    expect(warranty(item({ warranty_until: '2026-12-01' }), now).state).toBe('expired');
    expect(warranty(item({ warranty_until: '2028-01-01' }), now).state).toBe('active');
    expect(statutoryWarrantyUntil('2026-03-15')).toBe('2028-03-14');
  });
  it('maintenance from last service or purchase', () => {
    expect(nextMaintenance(item({ maintenance_every_months: 12, purchased_on: '2025-12-01' }), now)).toEqual({ date: '2026-12-01', days: -3 });
    expect(nextMaintenance(item({ maintenance_every_months: 6, purchased_on: '2025-01-01', last_maintenance_on: '2026-10-01' }), now)!.date).toBe('2027-04-01');
    expect(nextMaintenance(item({ maintenance_every_months: 6 }), now)).toBeNull();
  });
});

describe('goals and focus', () => {
  const goal: LifeGoal = { id: 'g', workspace_id: 'w', title: 'Half marathon', area: 'health', why: null, target_date: '2027-03-04', status: 'active', achieved_at: null, color: 'sage', position: 0, created_at: '2026-09-04T00:00:00', updated_at: '' };
  const ms = (p: Partial<GoalMilestone>): GoalMilestone => ({ id: Math.random().toString(), goal_id: 'g', workspace_id: 'w', title: 'm', due_date: null, done_at: null, position: 0, created_at: '', ...p });
  it('progress, next milestone, on track', () => {
    const p = lifeGoalProgress(goal, [ms({ title: '5 km', position: 0, done_at: '2026-10-01' }), ms({ title: '10 km', position: 1, due_date: '2026-12-01' }), ms({ title: '15 km', position: 2 }), ms({ title: 'other goal', goal_id: 'x' })], now);
    expect(p).toMatchObject({ done: 1, total: 3, overdue: 1, daysLeft: 90 });
    expect(p.next!.title).toBe('10 km');
    expect(p.onTrack).toBe(false);   // half the time gone, a third done
  });
  it('focus minutes are clipped to the range and skip running sessions', () => {
    const s = (a: string, b: string | null): FocusSession => ({ id: a, workspace_id: 'w', user_id: 'u', task_id: null, started_at: a, ended_at: b, planned_minutes: 25, note: null, created_at: a });
    expect(focusMinutes([s('2026-12-04T08:00:00', '2026-12-04T08:25:00'), s('2026-12-03T23:50:00', '2026-12-04T00:10:00'), s('2026-12-04T09:00:00', null)], new Date(2026, 11, 4), new Date(2026, 11, 5))).toBe(35);
  });
  it('free slots between appointments', () => {
    const at = (h: number, m = 0) => new Date(2026, 11, 7, h, m);
    const slots = freeSlots([{ start: at(9), end: at(10) }, { start: at(10), end: at(12, 15) }, { start: at(13), end: at(13, 20) }], new Date(2026, 11, 7), { fromHour: 8, toHour: 18 });
    expect(slots.map((x) => `${x.start.getHours()}:${x.start.getMinutes()}-${x.end.getHours()}:${x.end.getMinutes()}`)).toEqual(['8:0-9:0', '12:15-13:0', '13:20-18:0']);
    expect(freeSlots([], new Date(2026, 11, 4), { now: new Date(2026, 11, 4, 17, 50), toHour: 18 })).toEqual([]);
  });
});

describe('life reminders', () => {
  it('birthdays a week ahead, tomorrow and today; warranty, maintenance, milestones', () => {
    const n = lifeNotifications({
      contacts: [contact({ id: 'a', birthday_month: 12, birthday_day: 11 }), contact({ id: 'b', birthday_month: 12, birthday_day: 8 }), contact({ id: 'c', birthday_month: 12, birthday_day: 5, birth_year: 1990 })],
      items: [item({ id: 'w', warranty_until: '2026-12-20' }), item({ id: 'm', maintenance_every_months: 12, purchased_on: '2025-12-08' })],
      goals: [{ id: 'g', status: 'active', title: 'G' } as LifeGoal],
      milestones: [{ id: 'ms', goal_id: 'g', workspace_id: 'w', title: 'Step', due_date: '2026-12-05', done_at: null, position: 0, created_at: '' }],
    }, now);
    expect(n.map((x) => x.kind + ':' + x.title)).toEqual([
      'birthday:🎂 Mama\'s birthday tomorrow',
      'birthday:🎂 Mama\'s birthday on Friday 11 Dec',
      'warranty:Warranty ends in 16 days: Washer',
      'maintenance:Maintenance due: Washer',
      'milestone:Milestone due tomorrow: Step',
    ]);
    expect(new Set(n.map((x) => x.dedupe_key)).size).toBe(n.length);
  });
});
