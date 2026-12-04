import { addMonths, addWeeks } from 'date-fns';
import { RRule, rrulestr } from 'rrule';
import type { BillingFrequency } from '../types';
import { d, iso } from './dates';

export type RepeatPreset = 'none' | 'daily' | 'weekdays' | 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'yearly';

export const REPEAT_OPTIONS: { value: RepeatPreset; label: string }[] = [
  { value: 'none', label: 'Does not repeat' },
  { value: 'daily', label: 'Every day' },
  { value: 'weekdays', label: 'Every weekday (Mon–Fri)' },
  { value: 'weekly', label: 'Every week' },
  { value: 'biweekly', label: 'Every 2 weeks' },
  { value: 'monthly', label: 'Every month' },
  { value: 'quarterly', label: 'Every 3 months' },
  { value: 'yearly', label: 'Every year' },
];

const PRESET_RULE: Record<Exclude<RepeatPreset, 'none'>, string> = {
  daily: 'FREQ=DAILY',
  weekdays: 'FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR',
  weekly: 'FREQ=WEEKLY',
  biweekly: 'FREQ=WEEKLY;INTERVAL=2',
  monthly: 'FREQ=MONTHLY',
  quarterly: 'FREQ=MONTHLY;INTERVAL=3',
  yearly: 'FREQ=YEARLY',
};

export function presetToRule(p: RepeatPreset): string | null {
  return p === 'none' ? null : PRESET_RULE[p];
}
export function ruleToPreset(rule: string | null | undefined): RepeatPreset {
  if (!rule) return 'none';
  const hit = (Object.entries(PRESET_RULE) as [RepeatPreset, string][]).find(([, r]) => r === rule);
  return hit ? hit[0] : 'none';
}
export function ruleLabel(rule: string | null | undefined): string | null {
  if (!rule) return null;
  const p = ruleToPreset(rule);
  if (p !== 'none') return REPEAT_OPTIONS.find((o) => o.value === p)!.label;
  try { return RRule.fromString(rule).toText(); } catch { return 'Repeats'; }
}

/** rrule works in UTC; treat local wall-clock times as UTC so DST doesn't shift them. */
function toFloating(date: Date): Date {
  return new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes(), date.getSeconds()));
}
function fromFloating(date: Date): Date {
  return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), date.getUTCHours(), date.getUTCMinutes(), date.getUTCSeconds());
}

/** All occurrences of a recurring item between `from` and `to` (inclusive). */
export function occurrences(rule: string, start: Date, from: Date, to: Date, limit = 500): Date[] {
  try {
    const r = rrulestr(`RRULE:${rule.replace(/^RRULE:/, '')}`, { dtstart: toFloating(start) });
    return r.between(toFloating(from), toFloating(to), true).slice(0, limit).map(fromFloating);
  } catch {
    return [];
  }
}

/** The first occurrence strictly after `after`. */
export function nextOccurrence(rule: string, start: Date, after: Date): Date | null {
  try {
    const r = rrulestr(`RRULE:${rule.replace(/^RRULE:/, '')}`, { dtstart: toFloating(start) });
    const n = r.after(toFloating(after), false);
    return n ? fromFloating(n) : null;
  } catch {
    return null;
  }
}

/** Dates on which a billing frequency falls, from start up to and including `until`. */
export function billingDates(freq: Exclude<BillingFrequency, 'one_time'>, start: string, until: Date, end?: string | null, after?: string | null): string[] {
  const out: string[] = [];
  const s = d(start);
  const stop = end && d(end) < until ? d(end) : until;
  for (let i = 0; i < 2000; i++) {
    const dt =
      freq === 'weekly' ? addWeeks(s, i)
      : freq === 'monthly' ? addMonths(s, i)
      : freq === 'quarterly' ? addMonths(s, i * 3)
      : freq === 'half_yearly' ? addMonths(s, i * 6)
      : addMonths(s, i * 12);
    if (dt > stop) break;
    const v = iso(dt);
    if (!after || v > after) out.push(v);
  }
  return out;
}

export type RepeatFrequency = Exclude<BillingFrequency, 'one_time'>;
export type SeriesEnd = { mode: 'never' } | { mode: 'date'; date: string } | { mode: 'count'; count: number };

/**
 * Last payment date of a series, or null when it runs until stopped.
 * `count` includes the first payment (start date), so 12 monthly payments from 15 Jan end on 15 Dec.
 */
export function seriesEndDate(freq: RepeatFrequency, start: string, end: SeriesEnd): string | null {
  if (end.mode === 'never') return null;
  if (end.mode === 'date') return end.date || null;
  const n = Math.max(1, Math.floor(end.count));
  const step = freq === 'weekly' ? 0 : freq === 'monthly' ? 1 : freq === 'quarterly' ? 3 : freq === 'half_yearly' ? 6 : 12;
  const s = d(start);
  return iso(freq === 'weekly' ? addWeeks(s, n - 1) : addMonths(s, step * (n - 1)));
}

/** Number of payments in a series from start to end (inclusive), for display. */
export function seriesCount(freq: RepeatFrequency, start: string, end: string): number {
  return billingDates(freq, start, d(end), end).length;
}
