/** Phase 2 · increment 9: morning/evening review, backup schedule and the offline capture queue (pure functions). */
import { addDays, differenceInCalendarDays, format, startOfDay } from 'date-fns';
import type { Priority, Task } from '../types';

// ───────────────────────── reviews ─────────────────────────
export type ReviewKind = 'morning' | 'evening';
export interface DailyReview {
  id: string; user_id: string; day: string; kind: ReviewKind; priorities: string[];
  intention: string | null; mood: number | null; energy: number | null; wins: string | null; lessons: string | null; notes: string | null;
  completed_at: string | null; created_at: string; updated_at: string;
}

/** Which review fits the time of day: morning until 14:00, evening after. */
export function reviewKind(now: Date): ReviewKind {
  return now.getHours() < 14 ? 'morning' : 'evening';
}

const RANK: Record<Priority, number> = { urgent: 0, high: 1, medium: 2, low: 3 };
const isOpen = (t: Pick<Task, 'status'>) => t.status !== 'done';

/** Open top-level tasks due today or earlier, most important first. */
export function dueToday(tasks: Task[], now: Date): Task[] {
  const end = addDays(startOfDay(now), 1).getTime();
  return tasks
    .filter((t) => isOpen(t) && !t.parent_id && t.due_at && new Date(t.due_at).getTime() < end)
    .sort((a, b) => RANK[a.priority] - RANK[b.priority] || a.due_at!.localeCompare(b.due_at!));
}

/** Suggested top three for the morning: overdue and today's tasks by priority, then urgent/high ones without a date. */
export function suggestPriorities(tasks: Task[], now: Date, n = 3): string[] {
  const due = dueToday(tasks, now);
  const undated = tasks.filter((t) => isOpen(t) && !t.parent_id && !t.due_at && (t.priority === 'urgent' || t.priority === 'high'))
    .sort((a, b) => RANK[a.priority] - RANK[b.priority] || a.created_at.localeCompare(b.created_at));
  return [...due, ...undated].slice(0, n).map((t) => t.id);
}

/** Tomorrow at the same time; all-day tasks at local midnight, like the task form stores them. */
export function moveToTomorrow(t: Pick<Task, 'due_at' | 'due_all_day'>, now: Date): string {
  const next = addDays(startOfDay(now), 1);
  if (!t.due_all_day && t.due_at) { const base = new Date(t.due_at); next.setHours(base.getHours(), base.getMinutes(), 0, 0); }
  return next.toISOString();
}

/** Consecutive days (ending today, or yesterday if today isn't done yet) with at least one completed review. */
export function streak(reviews: Pick<DailyReview, 'day' | 'completed_at'>[], now: Date): number {
  const days = new Set(reviews.filter((r) => r.completed_at).map((r) => r.day));
  let cursor = startOfDay(now);
  if (!days.has(format(cursor, 'yyyy-MM-dd'))) cursor = addDays(cursor, -1);
  let n = 0;
  while (days.has(format(cursor, 'yyyy-MM-dd'))) { n++; cursor = addDays(cursor, -1); }
  return n;
}

/** Average mood and energy of completed evening reviews in the last `days` days, plus a per-day series. */
export function moodTrend(reviews: DailyReview[], now: Date, days = 14) {
  const from = addDays(startOfDay(now), -(days - 1));
  const ev = reviews.filter((r) => r.kind === 'evening' && r.completed_at && differenceInCalendarDays(new Date(r.day + 'T12:00:00'), from) >= 0 && r.day <= format(now, 'yyyy-MM-dd'));
  const avg = (k: 'mood' | 'energy') => { const v = ev.map((r) => r[k]).filter((x): x is number => x != null); return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null; };
  const series = Array.from({ length: days }, (_, i) => {
    const day = format(addDays(from, i), 'yyyy-MM-dd');
    const r = ev.find((x) => x.day === day);
    return { day, mood: r?.mood ?? null, energy: r?.energy ?? null };
  });
  return { mood: avg('mood'), energy: avg('energy'), count: ev.length, series };
}

// ───────────────────────── backups ─────────────────────────
export type BackupFrequency = 'off' | 'weekly' | 'monthly';
export const BACKUP_DAYS: Record<Exclude<BackupFrequency, 'off'>, number> = { weekly: 7, monthly: 30 };

/** Whether a scheduled backup is due. */
export function backupDue(freq: BackupFrequency | null | undefined, last: string | null | undefined, now: Date): boolean {
  if (!freq || freq === 'off') return false;
  if (!last) return true;
  return now.getTime() - new Date(last).getTime() >= BACKUP_DAYS[freq] * 86_400_000 - 3_600_000;   // an hour of slack
}

export function backupFileName(now: Date): string {
  return `life-os-backup-${now.toISOString().replace(/[:.]/g, '-').slice(0, 19)}.json.gz`;
}

/** Which stored backups to delete so that only the newest `keep` remain. Names sort by time. */
export function backupsToPrune(names: string[], keep: number): string[] {
  const own = names.filter((n) => /^life-os-backup-.*\.json\.gz$/.test(n)).sort().reverse();
  return own.slice(Math.max(1, keep));
}

// ───────────────────────── offline capture ─────────────────────────
export interface OfflineCapture { id: string; text: string; created_at: string; file?: Blob | null; file_name?: string | null; file_type?: string | null; attempts?: number }

/** Text stored in the inbox for an offline capture: what was typed plus when it was captured. */
export function captureText(c: Pick<OfflineCapture, 'text' | 'created_at'>): string {
  const t = c.text.trim();
  const when = format(new Date(c.created_at), 'd MMM yyyy HH:mm');
  return t ? `${t}\n\n(captured offline ${when})` : `(photo captured offline ${when})`;
}

/** Items to try now, oldest first; items that failed five times are kept but skipped until the user retries. */
export function flushable(items: OfflineCapture[]): OfflineCapture[] {
  return items.filter((i) => (i.attempts ?? 0) < 5).sort((a, b) => a.created_at.localeCompare(b.created_at));
}
