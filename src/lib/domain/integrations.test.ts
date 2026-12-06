import { describe, expect, it } from 'vitest';
import {
  fromGoogle, fromGraph, googleIdFor, grantedFeatures, importable, mailMatches, nearestDate, overlapsWith, rruleFrom, safeFileName, scopesFor,
  suggestTimes, toGoogle, toGraph, utcToZoned, winner, zonedToUtc,
} from './integrations';

const TZ = 'Europe/Berlin';

describe('time zones', () => {
  it('converts wall-clock time in Berlin (winter and summer)', () => {
    expect(zonedToUtc('2026-12-07', '09:00', TZ).toISOString()).toBe('2026-12-07T08:00:00.000Z');
    expect(zonedToUtc('2026-07-07', '09:00', TZ).toISOString()).toBe('2026-07-07T07:00:00.000Z');
    expect(utcToZoned(new Date('2026-12-06T23:30:00Z'), TZ)).toEqual({ date: '2026-12-07', time: '00:30' });
  });
  it('rounds shifted midnights to the right date', () => {
    expect(nearestDate('2026-12-06T23:00:00.0000000')).toBe('2026-12-07');
    expect(nearestDate('2026-12-07T00:00:00.0000000')).toBe('2026-12-07');
    expect(nearestDate('2026-12-07T05:00:00Z')).toBe('2026-12-07');
  });
});

describe('google → local', () => {
  it('maps a timed meeting', () => {
    const m = fromGoogle({ id: 'g1', summary: 'Steuerberater', start: { dateTime: '2026-12-08T10:00:00+01:00' }, end: { dateTime: '2026-12-08T11:00:00+01:00' }, attendees: [{}], updated: '2026-12-01T00:00:00Z', etag: '"e"' }, TZ);
    expect(m.op).toBe('upsert');
    if (m.op !== 'upsert') return;
    expect(m.event).toMatchObject({ title: 'Steuerberater', start_at: '2026-12-08T09:00:00.000Z', end_at: '2026-12-08T10:00:00.000Z', all_day: false, kind: 'meeting', etag: '"e"' });
  });
  it('turns an exclusive all-day end into the last day', () => {
    const one = fromGoogle({ id: 'a', summary: 'Urlaub', start: { date: '2026-12-24' }, end: { date: '2026-12-25' } }, TZ);
    const three = fromGoogle({ id: 'b', summary: 'Urlaub', start: { date: '2026-12-24' }, end: { date: '2026-12-27' } }, TZ);
    expect(one.op === 'upsert' && one.event).toMatchObject({ all_day: true, start_at: '2026-12-23T23:00:00.000Z', end_at: null });
    expect(three.op === 'upsert' && three.event.end_at).toBe('2026-12-25T23:00:00.000Z');
  });
  it('keeps the series rule, skips changed occurrences, deletes cancelled events', () => {
    const s = fromGoogle({ id: 's', summary: 'Jour fixe', start: { dateTime: '2026-12-07T09:00:00Z' }, recurrence: ['EXDATE:20261214T090000Z', 'RRULE:FREQ=WEEKLY;BYDAY=MO'] }, TZ);
    expect(s.op === 'upsert' && s.event.recurrence).toBe('FREQ=WEEKLY;BYDAY=MO');
    expect(fromGoogle({ id: 'x', recurringEventId: 's', start: { dateTime: '2026-12-14T10:00:00Z' } }, TZ).op).toBe('skip');
    expect(fromGoogle({ id: 'c', status: 'cancelled' }, TZ)).toEqual({ op: 'delete', external_id: 'c' });
    expect(rruleFrom(['RDATE:x'])).toBeNull();
  });
  it('strips HTML from descriptions and names untitled events', () => {
    const m = fromGoogle({ id: 'h', start: { dateTime: '2026-12-07T09:00:00Z' }, description: '<b>Bring</b> &amp; sign<br>contract' }, TZ);
    expect(m.op === 'upsert' && m.event).toMatchObject({ title: '(No title)', description: 'Bring & sign\ncontract' });
  });
});

describe('microsoft → local', () => {
  it('maps occurrences in UTC and removals', () => {
    const m = fromGraph({ id: 'o1', subject: 'Zahnarzt', type: 'occurrence', start: { dateTime: '2026-12-09T14:00:00.0000000', timeZone: 'UTC' }, end: { dateTime: '2026-12-09T14:30:00.0000000', timeZone: 'UTC' }, body: { contentType: 'text', content: 'Kontrolle' }, changeKey: 'ck' }, TZ);
    expect(m.op === 'upsert' && m.event).toMatchObject({ start_at: '2026-12-09T14:00:00.000Z', end_at: '2026-12-09T14:30:00.000Z', description: 'Kontrolle', etag: 'ck', recurrence: null });
    expect(fromGraph({ id: 'r', '@removed': { reason: 'deleted' } }, TZ)).toEqual({ op: 'delete', external_id: 'r' });
    expect(fromGraph({ id: 'm', type: 'seriesMaster', start: { dateTime: '2026-12-09T14:00:00' } }, TZ).op).toBe('skip');
  });
  it('reads all-day events whose midnight was shifted to UTC', () => {
    const m = fromGraph({ id: 'ad', subject: 'Feiertag', isAllDay: true, start: { dateTime: '2026-12-24T23:00:00.0000000' }, end: { dateTime: '2026-12-25T23:00:00.0000000' } }, TZ);
    expect(m.op === 'upsert' && m.event).toMatchObject({ all_day: true, start_at: '2026-12-24T23:00:00.000Z', end_at: null });
  });
});

describe('local → providers', () => {
  const allDay = { id: '6f1c2b1e-0000-4000-8000-000000000001', title: 'Messe', description: null, location: 'Köln', start_at: '2026-12-08T23:00:00.000Z', end_at: '2026-12-09T23:00:00.000Z', all_day: true, recurrence: null };
  it('sends all-day events with an exclusive end date', () => {
    expect(toGoogle(allDay, TZ)).toMatchObject({ start: { date: '2026-12-09' }, end: { date: '2026-12-11' } });
    expect(toGraph(allDay, TZ)).toMatchObject({ isAllDay: true, start: { dateTime: '2026-12-09T00:00:00' }, end: { dateTime: '2026-12-11T00:00:00' } });
  });
  it('gives timed events without an end one hour and keeps the series rule', () => {
    const g = toGoogle({ ...allDay, all_day: false, start_at: '2026-12-08T09:00:00.000Z', end_at: null, recurrence: 'FREQ=WEEKLY' }, TZ, true);
    expect(g).toMatchObject({ start: { dateTime: '2026-12-08T09:00:00.000Z', timeZone: TZ }, end: { dateTime: '2026-12-08T10:00:00.000Z' }, recurrence: ['RRULE:FREQ=WEEKLY'] });
    expect(String(g.id)).toMatch(/^[0-9a-v]{5,1024}$/);
    expect(googleIdFor(allDay.id)).toBe(googleIdFor(allDay.id));
  });
});

describe('conflicts, scopes and mail', () => {
  it('lets the later change win', () => {
    expect(winner({ sync_dirty: false, updated_at: '2026-12-06T10:00:00Z' }, '2026-12-01T00:00:00Z')).toBe('remote');
    expect(winner({ sync_dirty: true, updated_at: '2026-12-06T10:00:00Z' }, '2026-12-06T09:00:00Z')).toBe('local');
    expect(winner({ sync_dirty: true, updated_at: '2026-12-06T10:00:00Z' }, '2026-12-06T11:00:00Z')).toBe('remote');
  });
  it('asks only for the scopes of the chosen features', () => {
    expect(scopesFor('google', ['calendar'])).not.toContain('https://www.googleapis.com/auth/gmail.readonly');
    expect(scopesFor('microsoft', ['mail'])).toEqual(['openid', 'email', 'offline_access', 'User.Read', 'Mail.Read']);
    expect(grantedFeatures('google', ['calendar', 'mail'], ['openid', 'https://www.googleapis.com/auth/calendar.events'])).toEqual(['calendar']);
    expect(grantedFeatures('microsoft', ['calendar', 'mail'], ['Calendars.ReadWrite', 'Mail.Read', 'User.Read'])).toEqual(['calendar', 'mail']);
  });
  it('imports PDFs and photos only, filters by words', () => {
    expect(importable('Rechnung.PDF', 'application/octet-stream', 50_000)).toEqual({ ok: true, mime: 'application/pdf' });
    expect(importable('logo.png', 'image/png', 800).ok).toBe(false);
    expect(importable('big.pdf', 'application/pdf', 11 * 1024 * 1024).ok).toBe(false);
    expect(importable('invite.ics', 'text/calendar', 900).ok).toBe(false);
    expect(mailMatches('rechnung, invoice', 'Ihre Rechnung 12/2026', 'Telekom')).toBe(true);
    expect(mailMatches('rechnung', 'Newsletter', 'shop@example.com')).toBe(false);
    expect(mailMatches('', 'x', 'y')).toBe(true);
    expect(safeFileName('../Ärger Rechnung (1).pdf')).toBe('Arger_Rechnung_1.pdf');
  });
});

describe('scheduling', () => {
  const at = (h: number, m = 0) => new Date(2026, 11, 8, h, m);
  const items = [
    { id: 'a', title: 'Call', start: at(10), end: at(11), allDay: false, source: 'event' },
    { id: 'b', title: 'Holiday', start: at(0), end: null, allDay: true, source: 'event' },
    { id: 'c', title: 'Bill', start: at(10), end: null, allDay: false, source: 'payable' },
  ];
  it('finds overlaps with timed appointments only', () => {
    expect(overlapsWith(at(10, 30), at(11, 30), items).map((b) => b.id)).toEqual(['a']);
    expect(overlapsWith(at(10, 30), at(11, 30), items, 'a')).toEqual([]);
    expect(overlapsWith(at(11), at(12), items)).toEqual([]);
  });
  it('suggests free quarter-hour starts, spread out and not in the past', () => {
    const s = suggestTimes([{ start: at(8), end: at(10, 10) }], at(0), 60, { now: at(7), days: 1, limit: 3 });
    expect(s.map((d) => d.getHours() * 60 + d.getMinutes())).toEqual([10 * 60 + 15, 12 * 60 + 15, 14 * 60 + 15]);
    const later = suggestTimes([], at(0), 30, { now: at(19, 20), days: 1 });
    expect(later.map((d) => d.getHours() * 60 + d.getMinutes())).toEqual([19 * 60 + 30]);
  });
});
