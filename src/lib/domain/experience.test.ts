import { describe, expect, it } from 'vitest';
import type { Task } from '../types';
import { backupDue, backupFileName, backupsToPrune, captureText, dueToday, flushable, moodTrend, moveToTomorrow, reviewKind, streak, suggestPriorities, type DailyReview } from './experience';

const NOW = new Date(2026, 11, 6, 9, 30);
const task = (p: Partial<Task>): Task => ({
  id: Math.random().toString(36), workspace_id: 'w', project_id: null, parent_id: null, category_id: null, title: 'T', notes: null, status: 'todo',
  priority: 'medium', due_at: null, due_all_day: false, checklist: [], recurrence: null, recurrence_source: null, position: 0, completed_at: null,
  created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', ...p,
} as Task);
const review = (day: string, p: Partial<DailyReview> = {}): DailyReview => ({
  id: day + (p.kind ?? 'evening'), user_id: 'u', day, kind: 'evening', priorities: [], intention: null, mood: null, energy: null, wins: null, lessons: null, notes: null,
  completed_at: `${day}T20:00:00Z`, created_at: '', updated_at: '', ...p,
});

describe('reviews', () => {
  it('picks morning or evening by the hour', () => {
    expect(reviewKind(NOW)).toBe('morning');
    expect(reviewKind(new Date(2026, 11, 6, 18))).toBe('evening');
  });
  it('lists overdue and today’s open tasks by priority, not tomorrow’s, done or subtasks', () => {
    const a = task({ id: 'a', due_at: new Date(2026, 11, 6, 15).toISOString(), priority: 'low' });
    const b = task({ id: 'b', due_at: new Date(2026, 11, 3).toISOString(), priority: 'urgent' });
    const c = task({ id: 'c', due_at: new Date(2026, 11, 7, 9).toISOString() });
    const done = task({ id: 'd', due_at: new Date(2026, 11, 6).toISOString(), status: 'done' });
    const sub = task({ id: 's', due_at: new Date(2026, 11, 6).toISOString(), parent_id: 'a' });
    expect(dueToday([a, b, c, done, sub], NOW).map((t) => t.id)).toEqual(['b', 'a']);
  });
  it('suggests three priorities, filling up with important undated tasks', () => {
    const a = task({ id: 'a', due_at: new Date(2026, 11, 6, 10).toISOString(), priority: 'high' });
    const u1 = task({ id: 'u1', priority: 'urgent' });
    const u2 = task({ id: 'u2', priority: 'high' });
    const low = task({ id: 'l', priority: 'low' });
    expect(suggestPriorities([low, u2, a, u1], NOW)).toEqual(['a', 'u1', 'u2']);
  });
  it('moves a task to tomorrow keeping its time', () => {
    const timed = moveToTomorrow({ due_at: new Date(2026, 11, 4, 16, 45).toISOString(), due_all_day: false }, NOW);
    expect(new Date(timed).getDate()).toBe(7);
    expect(new Date(timed).getHours()).toBe(16);
    expect(moveToTomorrow({ due_at: new Date(2026, 11, 5).toISOString(), due_all_day: true }, NOW)).toBe(new Date(2026, 11, 7).toISOString());
  });
  it('counts the streak, allowing today to be still open', () => {
    const r = [review('2026-12-05'), review('2026-12-04'), review('2026-12-02'), review('2026-12-03', { completed_at: null })];
    expect(streak(r, NOW)).toBe(2);
    expect(streak([...r, review('2026-12-06', { kind: 'morning' })], NOW)).toBe(3);
    expect(streak([], NOW)).toBe(0);
  });
  it('averages mood and energy of completed evenings', () => {
    const t = moodTrend([review('2026-12-05', { mood: 4, energy: 2 }), review('2026-12-04', { mood: 3, energy: null }), review('2026-12-01', { kind: 'morning', mood: 1 }), review('2026-11-01', { mood: 1 })], NOW, 14);
    expect(t.mood).toBe(3.5);
    expect(t.energy).toBe(2);
    expect(t.count).toBe(2);
    expect(t.series).toHaveLength(14);
    expect(t.series.at(-2)).toEqual({ day: '2026-12-05', mood: 4, energy: 2 });
  });
});

describe('backups', () => {
  it('is due by the schedule', () => {
    expect(backupDue('off', null, NOW)).toBe(false);
    expect(backupDue('weekly', null, NOW)).toBe(true);
    expect(backupDue('weekly', new Date(2026, 11, 1).toISOString(), NOW)).toBe(false);
    expect(backupDue('weekly', new Date(2026, 10, 29, 10).toISOString(), NOW)).toBe(true);
    expect(backupDue('monthly', new Date(2026, 10, 20).toISOString(), NOW)).toBe(false);
  });
  it('keeps the newest N files and never deletes the only one', () => {
    const names = ['life-os-backup-2026-10-01T00-00-00.json.gz', 'life-os-backup-2026-12-01T00-00-00.json.gz', 'life-os-backup-2026-11-01T00-00-00.json.gz', 'notes.txt'];
    expect(backupsToPrune(names, 2)).toEqual(['life-os-backup-2026-10-01T00-00-00.json.gz']);
    expect(backupsToPrune(names.slice(0, 1), 0)).toEqual([]);
    expect(backupFileName(new Date('2026-12-06T08:30:15.123Z'))).toBe('life-os-backup-2026-12-06T08-30-15.json.gz');
  });
});

describe('offline capture', () => {
  it('labels captured text and photos', () => {
    expect(captureText({ text: ' Milch kaufen ', created_at: new Date(2026, 11, 6, 8, 5).toISOString() })).toBe('Milch kaufen\n\n(captured offline 6 Dec 2026 08:05)');
    expect(captureText({ text: '', created_at: new Date(2026, 11, 6, 8, 5).toISOString() })).toMatch(/^\(photo captured offline/);
  });
  it('flushes oldest first and skips items that keep failing', () => {
    const items = [{ id: 'b', text: 'b', created_at: '2026-12-06T09:00:00Z' }, { id: 'a', text: 'a', created_at: '2026-12-06T08:00:00Z' }, { id: 'x', text: 'x', created_at: '2026-12-01T00:00:00Z', attempts: 5 }];
    expect(flushable(items).map((i) => i.id)).toEqual(['a', 'b']);
  });
});
