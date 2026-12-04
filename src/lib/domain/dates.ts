import { addDays, addMonths, addWeeks, differenceInCalendarDays, format, parseISO, startOfDay } from 'date-fns';

/** Parse a `YYYY-MM-DD` (date column) as a local date at midnight. */
export function d(iso: string): Date {
  return iso.length === 10 ? parseISO(iso) : new Date(iso);
}

/** Format a Date as `YYYY-MM-DD` in local time (for date columns). */
export function iso(date: Date): string {
  return format(date, 'yyyy-MM-dd');
}

export function today(): Date {
  return startOfDay(new Date());
}

export function daysUntil(date: Date | string, from: Date = today()): number {
  return differenceInCalendarDays(typeof date === 'string' ? d(date) : date, from);
}

export function subtractPeriod(date: Date, value: number, unit: 'days' | 'weeks' | 'months'): Date {
  if (unit === 'days') return addDays(date, -value);
  if (unit === 'weeks') return addWeeks(date, -value);
  return addMonths(date, -value);
}

export function addPeriod(date: Date, value: number, unit: 'days' | 'weeks' | 'months'): Date {
  return subtractPeriod(date, -value, unit);
}

export function relativeLabel(date: Date | string, from: Date = today()): string {
  const n = daysUntil(date, from);
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  if (n < 0) return `${-n} days ago`;
  if (n < 7) return `in ${n} days`;
  if (n < 60) return `in ${Math.round(n / 7)} weeks`;
  return `in ${Math.round(n / 30)} months`;
}

export function fmtDate(date: Date | string | null | undefined, pattern = 'd MMM yyyy'): string {
  if (!date) return '—';
  const v = typeof date === 'string' ? d(date) : date;
  return Number.isNaN(v.getTime()) ? '—' : format(v, pattern);
}
