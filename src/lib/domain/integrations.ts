/**
 * Calendar & mail integrations — pure helpers shared by the sync server and the UI (no I/O here).
 *
 * Mapping rules
 *   · All-day events are stored like the app stores them: midnight in the user's time zone; `end_at` is the LAST day
 *     (inclusive) or null for a single day. Google and Microsoft use an exclusive end date — converted both ways.
 *   · Google recurring series are imported once with their RRULE (the app expands them). Changes to a single
 *     occurrence of a Google series are not imported. Microsoft is read as single occurrences inside a window.
 *   · Conflicts (changed on both sides since the last sync): the later change wins.
 */
import { addDays, addMinutes } from 'date-fns';

export type Provider = 'google' | 'microsoft';
export type Feature = 'calendar' | 'mail';

export interface IntegrationSettings {
  calendar_id?: string;          // 'primary' (Google) / calendar id; Microsoft: undefined = default calendar
  calendar_name?: string;
  sync_calendar?: boolean;
  two_way?: boolean;             // push changes made in Life OS back
  push_new?: boolean;            // also add new appointments of the target workspace to the external calendar
  push_since?: string;           // only events created after this (ISO)
  import_mail?: boolean;
  mail_filter?: string;          // comma-separated words; subject or sender must contain one (empty = all)
  mail_since?: string;           // ISO; never look further back than this
  time_zone?: string;
}

export interface Integration {
  id: string;
  user_id: string;
  workspace_id: string;
  provider: Provider;
  account_email: string;
  features: Feature[];
  scopes: string[];
  status: 'active' | 'error' | 'revoked';
  settings: IntegrationSettings;
  last_sync_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}
export const INTEGRATION_COLUMNS = 'id, user_id, workspace_id, provider, account_email, features, scopes, status, settings, last_sync_at, last_error, created_at, updated_at';

export interface MailImport {
  id: number;
  integration_id: string;
  message_id: string;
  received_at: string | null;
  sender: string | null;
  subject: string | null;
  file_name: string | null;
  status: 'imported' | 'duplicate' | 'skipped' | 'failed';
  detail: string | null;
  document_id: string | null;
  created_at: string;
}

export const PROVIDER_LABEL: Record<Provider, string> = { google: 'Google', microsoft: 'Microsoft 365 / Outlook' };
export const CALENDAR_LABEL: Record<Provider, string> = { google: 'Google Calendar', microsoft: 'Outlook Calendar' };
export const MAIL_LABEL: Record<Provider, string> = { google: 'Gmail', microsoft: 'Outlook Mail' };

/** Least privilege: only the scopes the chosen features need. */
export function scopesFor(provider: Provider, features: Feature[]): string[] {
  if (provider === 'google') {
    return ['openid', 'email',
      ...(features.includes('calendar') ? ['https://www.googleapis.com/auth/calendar.events', 'https://www.googleapis.com/auth/calendar.calendarlist.readonly'] : []),
      ...(features.includes('mail') ? ['https://www.googleapis.com/auth/gmail.readonly'] : [])];
  }
  return ['openid', 'email', 'offline_access', 'User.Read',
    ...(features.includes('calendar') ? ['Calendars.ReadWrite'] : []),
    ...(features.includes('mail') ? ['Mail.Read'] : [])];
}

/** Which features the scopes the user actually granted allow (Google lets users untick permissions). */
export function grantedFeatures(provider: Provider, requested: Feature[], granted: string[]): Feature[] {
  const has = (s: string) => granted.some((g) => g.toLowerCase() === s.toLowerCase() || g.toLowerCase().endsWith(`/${s.toLowerCase()}`));
  return requested.filter((f) => {
    if (provider === 'google') return f === 'calendar' ? has('https://www.googleapis.com/auth/calendar.events') : has('https://www.googleapis.com/auth/gmail.readonly');
    return f === 'calendar' ? has('Calendars.ReadWrite') : has('Mail.Read');
  });
}

// ───────────────────────── time zones ─────────────────────────

export function validTimeZone(tz: string | null | undefined, fallback = 'Europe/Berlin'): string {
  if (!tz) return fallback;
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return tz; } catch { return fallback; }
}

function parts(at: Date, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
    .formatToParts(at).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour % 24, min: +p.minute, s: +p.second };
}
const offsetMs = (at: Date, tz: string) => {
  const p = parts(at, tz);
  return Date.UTC(p.y, p.m - 1, p.d, p.h, p.min, p.s) - Math.floor(at.getTime() / 1000) * 1000;
};

/** The instant at which the wall clock in `tz` shows `date` `time`. */
export function zonedToUtc(date: string, time: string, tz: string): Date {
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = (time || '00:00').split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, hh, mm);
  const first = guess - offsetMs(new Date(guess), tz);
  const second = guess - offsetMs(new Date(first), tz);
  return new Date(second);
}

/** The wall-clock date and time in `tz` at instant `at`. */
export function utcToZoned(at: Date, tz: string): { date: string; time: string } {
  const p = parts(at, tz);
  const two = (n: number) => String(n).padStart(2, '0');
  return { date: `${p.y}-${two(p.m)}-${two(p.d)}`, time: `${two(p.h)}:${two(p.min)}` };
}

const dayAfter = (date: string, n: number) => {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
/** A date-time that should be midnight but may have been shifted into another zone: round to the nearest day. */
export function nearestDate(dateTime: string): string {
  const t = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(dateTime) ? dateTime : `${dateTime}Z`);
  return new Date(Math.round(t.getTime() / 86_400_000) * 86_400_000).toISOString().slice(0, 10);
}

// ───────────────────────── events ─────────────────────────

export type EventKindOut = 'appointment' | 'meeting' | 'birthday' | 'focus';

/** What we store locally for an external event. */
export interface ExternalEvent {
  external_id: string;
  etag: string | null;
  updated_at: string | null;
  title: string;
  description: string | null;
  location: string | null;
  start_at: string;
  end_at: string | null;
  all_day: boolean;
  recurrence: string | null;
  kind: EventKindOut;
  remind_minutes_before: number | null;
}
export type Mapped = { op: 'upsert'; event: ExternalEvent } | { op: 'delete'; external_id: string } | { op: 'skip'; external_id: string; reason: string };

export function plainText(html: string | null | undefined, max = 8000): string | null {
  if (!html) return null;
  const t = html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li)>/gi, '\n').replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n').trim();
  return t ? t.slice(0, max) : null;
}
const title = (s: string | null | undefined) => (s ?? '').trim().slice(0, 300) || '(No title)';
const short = (s: string | null | undefined, max = 500) => (s ?? '').trim().slice(0, max) || null;

/** Times that need no conversion: all-day = local midnight in `tz`, inclusive last day or null. */
function allDayRange(startDate: string, endExclusive: string | null, tz: string) {
  const last = endExclusive ? dayAfter(endExclusive, -1) : startDate;
  return { start_at: zonedToUtc(startDate, '00:00', tz).toISOString(), end_at: last > startDate ? zonedToUtc(last, '00:00', tz).toISOString() : null };
}
function timedRange(start: Date, end: Date | null) {
  return { start_at: start.toISOString(), end_at: end && end > start ? end.toISOString() : null };
}

/** A single RRULE line the app can expand, or null. Anything else (EXDATE, RDATE) is dropped. */
export function rruleFrom(lines: string[] | null | undefined): string | null {
  const r = (lines ?? []).find((l) => l.startsWith('RRULE:'));
  return r ? r.slice(6).trim() || null : null;
}

// Google Calendar API v3 event (only the fields we use)
export interface GoogleEvent {
  id: string; status?: string; summary?: string; description?: string; location?: string; etag?: string; updated?: string;
  start?: { date?: string; dateTime?: string; timeZone?: string }; end?: { date?: string; dateTime?: string; timeZone?: string };
  recurrence?: string[]; recurringEventId?: string; attendees?: unknown[]; eventType?: string;
  reminders?: { useDefault?: boolean; overrides?: { method?: string; minutes?: number }[] };
}
export function fromGoogle(e: GoogleEvent, tz: string): Mapped {
  if (e.status === 'cancelled') return e.recurringEventId ? { op: 'skip', external_id: e.id, reason: 'cancelled occurrence' } : { op: 'delete', external_id: e.id };
  if (e.recurringEventId) return { op: 'skip', external_id: e.id, reason: 'changed occurrence of a series' };
  if (e.eventType === 'workingLocation' || e.eventType === 'outOfOffice') return { op: 'skip', external_id: e.id, reason: e.eventType };
  if (!e.start || (!e.start.date && !e.start.dateTime)) return { op: 'skip', external_id: e.id, reason: 'no start' };
  const allDay = Boolean(e.start.date);
  const range = allDay ? allDayRange(e.start.date!, e.end?.date ?? null, tz) : timedRange(new Date(e.start.dateTime!), e.end?.dateTime ? new Date(e.end.dateTime) : null);
  const reminder = e.reminders && !e.reminders.useDefault ? e.reminders.overrides?.map((o) => o.minutes).filter((m): m is number => typeof m === 'number').sort((a, b) => b - a)[0] ?? null : null;
  return {
    op: 'upsert',
    event: {
      external_id: e.id, etag: e.etag ?? null, updated_at: e.updated ?? null, title: title(e.summary), description: plainText(e.description), location: short(e.location),
      ...range, all_day: allDay, recurrence: rruleFrom(e.recurrence),
      kind: e.eventType === 'focusTime' ? 'focus' : e.eventType === 'birthday' ? 'birthday' : e.attendees?.length ? 'meeting' : 'appointment',
      remind_minutes_before: reminder,
    },
  };
}

// Microsoft Graph event (calendarView/delta, Prefer: outlook.timezone="UTC", outlook.body-content-type="text")
export interface GraphEvent {
  id: string; '@removed'?: { reason?: string }; subject?: string; body?: { contentType?: string; content?: string }; bodyPreview?: string;
  start?: { dateTime?: string; timeZone?: string }; end?: { dateTime?: string; timeZone?: string }; isAllDay?: boolean; isCancelled?: boolean;
  location?: { displayName?: string }; type?: string; changeKey?: string; lastModifiedDateTime?: string; attendees?: unknown[];
  isReminderOn?: boolean; reminderMinutesBeforeStart?: number; showAs?: string;
}
const utc = (s: string) => new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s}Z`);
export function fromGraph(e: GraphEvent, tz: string): Mapped {
  if (e['@removed'] || e.isCancelled) return { op: 'delete', external_id: e.id };
  if (e.type === 'seriesMaster') return { op: 'skip', external_id: e.id, reason: 'series master (occurrences are imported)' };
  if (!e.start?.dateTime) return { op: 'skip', external_id: e.id, reason: 'no start' };
  const range = e.isAllDay ? allDayRange(nearestDate(e.start.dateTime), e.end?.dateTime ? nearestDate(e.end.dateTime) : null, tz) : timedRange(utc(e.start.dateTime), e.end?.dateTime ? utc(e.end.dateTime) : null);
  const body = e.body?.contentType === 'html' ? plainText(e.body.content) : short(e.body?.content ?? e.bodyPreview, 8000);
  return {
    op: 'upsert',
    event: {
      external_id: e.id, etag: e.changeKey ?? null, updated_at: e.lastModifiedDateTime ?? null, title: title(e.subject), description: body, location: short(e.location?.displayName),
      ...range, all_day: Boolean(e.isAllDay), recurrence: null, kind: e.attendees?.length ? 'meeting' : 'appointment',
      remind_minutes_before: e.isReminderOn && typeof e.reminderMinutesBeforeStart === 'number' ? e.reminderMinutesBeforeStart : null,
    },
  };
}

/** The local fields that are synced (both ways). */
export interface LocalEvent { id: string; title: string; description: string | null; location: string | null; start_at: string; end_at: string | null; all_day: boolean; recurrence: string | null }

/** Exclusive end date / end instant for providers: all-day "last day" → day after; timed without end → +1 hour. */
function outRange(e: LocalEvent, tz: string) {
  if (e.all_day) {
    const s = utcToZoned(new Date(e.start_at), tz).date;
    const last = e.end_at ? utcToZoned(new Date(e.end_at), tz).date : s;
    return { allDay: true as const, startDate: s, endDate: dayAfter(last > s ? last : s, 1) };
  }
  const start = new Date(e.start_at);
  const end = e.end_at && new Date(e.end_at) > start ? new Date(e.end_at) : addMinutes(start, 60);
  return { allDay: false as const, start, end };
}

export function toGoogle(e: LocalEvent, tz: string, withId = false): Record<string, unknown> {
  const r = outRange(e, tz);
  return {
    ...(withId ? { id: googleIdFor(e.id) } : {}),
    summary: e.title, description: e.description ?? '', location: e.location ?? '',
    start: r.allDay ? { date: r.startDate } : { dateTime: r.start.toISOString(), timeZone: tz },
    end: r.allDay ? { date: r.endDate } : { dateTime: r.end.toISOString(), timeZone: tz },
    ...(e.recurrence ? { recurrence: [`RRULE:${e.recurrence.replace(/^RRULE:/, '')}`] } : {}),
  };
}

export function toGraph(e: LocalEvent, tz: string, withTransaction = false): Record<string, unknown> {
  const r = outRange(e, tz);
  const wall = (d: Date) => d.toISOString().slice(0, 19);
  return {
    ...(withTransaction ? { transactionId: e.id } : {}),
    subject: e.title, body: { contentType: 'text', content: e.description ?? '' }, location: { displayName: e.location ?? '' }, isAllDay: r.allDay,
    start: r.allDay ? { dateTime: `${r.startDate}T00:00:00`, timeZone: 'UTC' } : { dateTime: wall(r.start), timeZone: 'UTC' },
    end: r.allDay ? { dateTime: `${r.endDate}T00:00:00`, timeZone: 'UTC' } : { dateTime: wall(r.end), timeZone: 'UTC' },
  };
}

/** Google lets clients choose the event id (base32hex: 0-9a-v) — makes creating an event idempotent. */
export const googleIdFor = (uuid: string) => `lifeos${uuid.replace(/-/g, '').toLowerCase()}`;

/** Changed on both sides: the later change wins. Without a remote timestamp the remote copy wins. */
export function winner(local: { sync_dirty: boolean; updated_at: string }, remoteUpdated: string | null): 'local' | 'remote' {
  if (!local.sync_dirty) return 'remote';
  if (!remoteUpdated) return 'remote';
  return new Date(local.updated_at).getTime() > new Date(remoteUpdated).getTime() ? 'local' : 'remote';
}

// ───────────────────────── mail ─────────────────────────

export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const IMPORTABLE: Record<string, string> = {
  pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', heic: 'image/heic', tif: 'image/tiff', tiff: 'image/tiff',
};
/** The MIME type to store, or a reason to skip. Senders often label PDFs as application/octet-stream, so the extension decides. */
export function importable(name: string, mime: string | null | undefined, size: number | null | undefined): { ok: true; mime: string } | { ok: false; reason: string } {
  const ext = (name.split('.').pop() ?? '').toLowerCase();
  const m = IMPORTABLE[ext];
  if (!m) return { ok: false, reason: `not a PDF or image (${ext || mime || 'unknown'})` };
  if (mime && !/^(application\/(pdf|octet-stream|x-pdf)|image\/)/i.test(mime)) return { ok: false, reason: `unexpected type ${mime}` };
  if (size != null && size > MAX_ATTACHMENT_BYTES) return { ok: false, reason: 'larger than 10 MB' };
  if (size != null && size < 1024 && ext !== 'pdf') return { ok: false, reason: 'tiny image (signature or logo)' };
  return { ok: true, mime: m };
}

export function mailMatches(filter: string | null | undefined, subject: string | null | undefined, sender: string | null | undefined): boolean {
  const words = (filter ?? '').split(',').map((w) => w.trim().toLowerCase()).filter(Boolean);
  if (!words.length) return true;
  const hay = `${subject ?? ''} ${sender ?? ''}`.toLowerCase();
  return words.some((w) => hay.includes(w));
}

export function safeFileName(name: string): string {
  const cleaned = name.normalize('NFKD').replace(/[^\w.\- ]+/g, '').replace(/\s+/g, '_').replace(/^\.+/, '').slice(-120);
  return cleaned || 'attachment';
}
export function titleFromFile(name: string): string {
  return name.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[_]+/g, ' ').trim().slice(0, 200) || 'Email attachment';
}

// ───────────────────────── scheduling ─────────────────────────

export interface Busy { start: Date; end: Date; title: string; id?: string }

/** Timed items that overlap [start, end). An item without an end counts as one hour; all-day items don't block. */
export function overlapsWith(start: Date, end: Date, items: { id: string; title: string; start: Date; end: Date | null; allDay: boolean; source: string }[], exceptId?: string): Busy[] {
  return items
    .filter((i) => !i.allDay && i.id !== exceptId && (i.source === 'event' || i.source === 'task'))
    .map((i) => ({ id: i.id, title: i.title, start: i.start, end: i.end && i.end > i.start ? i.end : addMinutes(i.start, i.source === 'task' ? 30 : 60) }))
    .filter((b) => b.start < end && b.end > start)
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

/**
 * Free times of `minutes` length on `from`'s day and the following days, between `fromHour` and `toHour`, on the
 * quarter hour, never in the past. At most `limit`, at most 3 per day, so the suggestions spread out.
 */
export function suggestTimes(busy: { start: Date; end: Date }[], from: Date, minutes: number, opts: { days?: number; fromHour?: number; toHour?: number; limit?: number; now?: Date } = {}): Date[] {
  const { days = 7, fromHour = 8, toHour = 20, limit = 6, now = new Date() } = opts;
  const step = 15 * 60_000;
  const out: Date[] = [];
  const sorted = [...busy].sort((a, b) => a.start.getTime() - b.start.getTime());
  for (let i = 0; i < days && out.length < limit; i++) {
    const day = addDays(new Date(from.getFullYear(), from.getMonth(), from.getDate()), i);
    const close = new Date(day.getFullYear(), day.getMonth(), day.getDate(), toHour).getTime();
    let t = new Date(day.getFullYear(), day.getMonth(), day.getDate(), fromHour).getTime();
    if (t < now.getTime()) t = Math.ceil(now.getTime() / step) * step;
    let perDay = 0;
    while (t + minutes * 60_000 <= close && perDay < 3 && out.length < limit) {
      const end = t + minutes * 60_000;
      const clash = sorted.find((b) => b.start.getTime() < end && b.end.getTime() > t);
      if (clash) { t = Math.ceil(clash.end.getTime() / step) * step; continue; }
      out.push(new Date(t)); perDay++;
      t = end + 60 * 60_000;                         // leave an hour before the next suggestion
      t = Math.ceil(t / step) * step;
    }
  }
  return out;
}
