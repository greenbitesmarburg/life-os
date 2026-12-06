import 'server-only';
import { fromGoogle, fromGraph, toGoogle, toGraph, type Feature, type GoogleEvent, type GraphEvent, type LocalEvent, type Mapped, type Provider } from '@/lib/domain/integrations';

/**
 * Thin adapters over the Google APIs and Microsoft Graph (plain fetch, no SDKs).
 * Every call has a timeout; errors carry the HTTP status so the sync engine can decide (re-sync, reconnect, retry).
 */

export class ProviderError extends Error {
  constructor(public status: number, message: string, public code?: string) { super(message); }
}
/** The connection can't be used any more (revoked, expired, wrong scopes) → the user has to reconnect. */
export const isAuthError = (e: unknown) => e instanceof ProviderError && (e.status === 401 || e.code === 'invalid_grant' || e.code === 'reconnect');

const TIMEOUT = 15_000;

async function call(url: string, init: RequestInit & { token?: string; form?: Record<string, string>; json?: unknown } = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (init.token) headers.set('authorization', `Bearer ${init.token}`);
  let body = init.body;
  if (init.form) { headers.set('content-type', 'application/x-www-form-urlencoded'); body = new URLSearchParams(init.form).toString(); }
  if (init.json !== undefined) { headers.set('content-type', 'application/json'); body = JSON.stringify(init.json); }
  return fetch(url, { ...init, headers, body, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT), cache: 'no-store' });
}
async function fail(res: Response): Promise<never> {
  let msg = `${res.status} ${res.statusText}`;
  let code: string | undefined;
  try {
    const j = await res.json() as { error?: string | { message?: string; code?: string }; error_description?: string };
    if (typeof j.error === 'string') { code = j.error; msg = j.error_description ?? j.error; }
    else if (j.error) { code = j.error.code; msg = j.error.message ?? msg; }
  } catch { /* not JSON */ }
  throw new ProviderError(res.status, msg.slice(0, 300), code);
}
async function json<T>(url: string, init: Parameters<typeof call>[1] = {}): Promise<T> {
  const res = await call(url, init);
  if (!res.ok) await fail(res);
  return (res.status === 204 ? {} : await res.json()) as T;
}

export interface TokenSet { access_token: string; refresh_token?: string; expires_in?: number; scope?: string }
export interface CalendarInfo { id: string; name: string; primary: boolean; canEdit: boolean }
export interface PullResult { items: Mapped[]; state: Record<string, unknown>; done: boolean }
export interface PushResult { id: string; etag: string | null; updated: string | null }
export interface MailMessage { id: string; receivedAt: string; subject: string | null; sender: string | null }
export interface MailAttachment { key: string; name: string; mime: string | null; size: number | null; inline: boolean; load: () => Promise<Buffer> }

export interface Adapter {
  provider: Provider;
  configured(): boolean;
  scopeParam(scopes: string[]): string;
  authUrl(p: { state: string; challenge: string; redirectUri: string; scopes: string[] }): string;
  exchange(code: string, verifier: string, redirectUri: string, scopes: string[]): Promise<TokenSet>;
  refresh(refreshToken: string, scopes: string[]): Promise<TokenSet>;
  email(token: string): Promise<string>;
  revoke(token: string): Promise<boolean>;
  defaultCalendar: string;
  calendars(token: string): Promise<CalendarInfo[]>;
  /** One batch of changes since the last call. `pages` bounds the work per run. */
  pull(token: string, calendarId: string, state: Record<string, unknown>, tz: string, pages: number): Promise<PullResult>;
  create(token: string, calendarId: string, e: LocalEvent, tz: string): Promise<PushResult>;
  /** 'gone' = deleted there; 'conflict' = changed there since we last saw it. */
  update(token: string, calendarId: string, externalId: string, e: LocalEvent, tz: string, etag: string | null): Promise<PushResult | 'gone' | 'conflict'>;
  remove(token: string, calendarId: string, externalId: string): Promise<void>;
  /** Messages with attachments received after `afterMs`, oldest first. */
  messages(token: string, afterMs: number, max: number): Promise<MailMessage[]>;
  attachments(token: string, messageId: string): Promise<MailAttachment[]>;
}

const env = (k: string) => process.env[k]?.trim() || '';
const PAST_DAYS = 60;

// ───────────────────────── Google ─────────────────────────
const GCAL = 'https://www.googleapis.com/calendar/v3';
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me';

const google: Adapter = {
  provider: 'google',
  configured: () => Boolean(env('GOOGLE_CLIENT_ID') && env('GOOGLE_CLIENT_SECRET')),
  scopeParam: (s) => s.join(' '),
  authUrl({ state, challenge, redirectUri, scopes }) {
    const q = new URLSearchParams({
      client_id: env('GOOGLE_CLIENT_ID'), redirect_uri: redirectUri, response_type: 'code', scope: scopes.join(' '),
      access_type: 'offline', prompt: 'consent', include_granted_scopes: 'false', state, code_challenge: challenge, code_challenge_method: 'S256',
    });
    return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
  },
  exchange: (code, verifier, redirectUri) => json<TokenSet>('https://oauth2.googleapis.com/token', {
    method: 'POST', form: { code, code_verifier: verifier, redirect_uri: redirectUri, grant_type: 'authorization_code', client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET') },
  }),
  refresh: (rt) => json<TokenSet>('https://oauth2.googleapis.com/token', {
    method: 'POST', form: { refresh_token: rt, grant_type: 'refresh_token', client_id: env('GOOGLE_CLIENT_ID'), client_secret: env('GOOGLE_CLIENT_SECRET') },
  }),
  async email(token) {
    const u = await json<{ email?: string; email_verified?: boolean }>('https://openidconnect.googleapis.com/v1/userinfo', { token });
    if (!u.email) throw new ProviderError(400, 'Google did not share the account e-mail', 'reconnect');
    return u.email.toLowerCase();
  },
  async revoke(token) {
    const res = await call('https://oauth2.googleapis.com/revoke', { method: 'POST', form: { token } }).catch(() => null);
    return Boolean(res?.ok);
  },
  defaultCalendar: 'primary',
  async calendars(token) {
    const r = await json<{ items?: { id: string; summary?: string; summaryOverride?: string; primary?: boolean; accessRole?: string }[] }>(`${GCAL}/users/me/calendarList?minAccessRole=reader&maxResults=100`, { token });
    return (r.items ?? []).map((c) => ({ id: c.primary ? 'primary' : c.id, name: c.summaryOverride ?? c.summary ?? c.id, primary: Boolean(c.primary), canEdit: c.accessRole === 'owner' || c.accessRole === 'writer' }));
  },
  /**
   * First run: events from 60 days ago onwards (series included once). Then only what changed since the previous
   * listing (updatedMin, deletions included). A listing can span several runs (page_token).
   */
  async pull(token, calendarId, state, tz, pages) {
    const items: Mapped[] = [];
    const s = { ...state } as { updated_min?: string; page_token?: string; listing_started?: string };
    if (!s.page_token) s.listing_started = new Date().toISOString();
    let pageToken = s.page_token;
    for (let i = 0; i < pages; i++) {
      const q = new URLSearchParams({ maxResults: '250', singleEvents: 'false' });
      if (s.updated_min) { q.set('updatedMin', s.updated_min); q.set('showDeleted', 'true'); }
      else q.set('timeMin', new Date(Date.now() - PAST_DAYS * 86_400_000).toISOString());
      if (pageToken) q.set('pageToken', pageToken);
      const r = await json<{ items?: GoogleEvent[]; nextPageToken?: string }>(`${GCAL}/calendars/${encodeURIComponent(calendarId)}/events?${q}`, { token });
      for (const e of r.items ?? []) items.push(fromGoogle(e, tz));
      pageToken = r.nextPageToken;
      if (!pageToken) {
        // next listing starts a little before this one began, so nothing changed in between is missed
        return { items, done: true, state: { updated_min: new Date(new Date(s.listing_started!).getTime() - 120_000).toISOString() } };
      }
    }
    return { items, done: false, state: { ...s, page_token: pageToken } };
  },
  async create(token, cal, e, tz) {
    const url = `${GCAL}/calendars/${encodeURIComponent(cal)}/events`;
    const res = await call(url, { method: 'POST', token, json: toGoogle(e, tz, true) });
    if (res.status === 409) {           // created by an earlier, interrupted run (we choose the id) → update it instead
      const u = await google.update(token, cal, (toGoogle(e, tz, true).id as string), e, tz, null);
      if (typeof u === 'string') throw new ProviderError(409, `Could not create the event (${u})`);
      return u;
    }
    if (!res.ok) await fail(res);
    const r = await res.json() as GoogleEvent;
    return { id: r.id, etag: r.etag ?? null, updated: r.updated ?? null };
  },
  async update(token, cal, id, e, tz, etag) {
    const headers: Record<string, string> = etag ? { 'if-match': etag } : {};
    const res = await call(`${GCAL}/calendars/${encodeURIComponent(cal)}/events/${encodeURIComponent(id)}`, { method: 'PATCH', token, headers, json: toGoogle(e, tz) });
    if (res.status === 404 || res.status === 410) return 'gone';
    if (res.status === 412) return 'conflict';
    if (!res.ok) await fail(res);
    const r = await res.json() as GoogleEvent;
    if (r.status === 'cancelled') return 'gone';
    return { id: r.id, etag: r.etag ?? null, updated: r.updated ?? null };
  },
  async remove(token, cal, id) {
    const res = await call(`${GCAL}/calendars/${encodeURIComponent(cal)}/events/${encodeURIComponent(id)}`, { method: 'DELETE', token });
    if (!res.ok && res.status !== 404 && res.status !== 410) await fail(res);
  },
  async messages(token, afterMs, max) {
    const ids: string[] = [];
    let page: string | undefined;
    const q = `has:attachment -in:sent -in:drafts -in:spam -in:trash after:${Math.floor(afterMs / 1000)}`;
    for (let i = 0; i < 5; i++) {   // newest first → collect, then take the oldest ones
      const p = new URLSearchParams({ q, maxResults: '100' });
      if (page) p.set('pageToken', page);
      const r = await json<{ messages?: { id: string }[]; nextPageToken?: string }>(`${GMAIL}/messages?${p}`, { token });
      ids.push(...(r.messages ?? []).map((m) => m.id));
      page = r.nextPageToken;
      if (!page) break;
    }
    const out: MailMessage[] = [];
    for (const id of ids.reverse().slice(0, max)) {
      const m = await json<{ id: string; internalDate?: string; payload?: { headers?: { name: string; value: string }[] } }>(`${GMAIL}/messages/${id}?format=metadata&metadataHeaders=Subject&metadataHeaders=From`, { token });
      const h = (n: string) => m.payload?.headers?.find((x) => x.name.toLowerCase() === n)?.value ?? null;
      out.push({ id, receivedAt: new Date(Number(m.internalDate ?? Date.now())).toISOString(), subject: h('subject'), sender: h('from') });
    }
    return out.sort((a, b) => a.receivedAt.localeCompare(b.receivedAt));
  },
  async attachments(token, messageId) {
    type Part = { partId?: string; filename?: string; mimeType?: string; headers?: { name: string; value: string }[]; body?: { attachmentId?: string; size?: number }; parts?: Part[] };
    const m = await json<{ payload?: Part }>(`${GMAIL}/messages/${messageId}?format=full`, { token });
    const out: MailAttachment[] = [];
    const walk = (p?: Part) => {
      if (!p) return;
      if (p.filename && p.body?.attachmentId) {
        const attId = p.body.attachmentId;
        const disposition = p.headers?.find((h) => h.name.toLowerCase() === 'content-disposition')?.value ?? '';
        out.push({
          key: p.partId ?? p.filename, name: p.filename, mime: p.mimeType ?? null, size: p.body.size ?? null, inline: /^inline/i.test(disposition) && /^image\//.test(p.mimeType ?? ''),
          load: async () => Buffer.from((await json<{ data: string }>(`${GMAIL}/messages/${messageId}/attachments/${attId}`, { token })).data, 'base64url'),
        });
      }
      p.parts?.forEach(walk);
    };
    walk(m.payload);
    return out;
  },
};

// ───────────────────────── Microsoft ─────────────────────────
const GRAPH = 'https://graph.microsoft.com/v1.0';
const tenant = () => env('MICROSOFT_TENANT_ID') || 'common';
const PREFER = 'outlook.timezone="UTC", outlook.body-content-type="text", odata.maxpagesize=100';
const calBase = (cal: string) => (cal ? `${GRAPH}/me/calendars/${encodeURIComponent(cal)}` : `${GRAPH}/me/calendar`);

const microsoft: Adapter = {
  provider: 'microsoft',
  configured: () => Boolean(env('MICROSOFT_CLIENT_ID') && env('MICROSOFT_CLIENT_SECRET')),
  scopeParam: (s) => s.join(' '),
  authUrl({ state, challenge, redirectUri, scopes }) {
    const q = new URLSearchParams({
      client_id: env('MICROSOFT_CLIENT_ID'), response_type: 'code', redirect_uri: redirectUri, response_mode: 'query', scope: scopes.join(' '),
      state, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account',
    });
    return `https://login.microsoftonline.com/${tenant()}/oauth2/v2.0/authorize?${q}`;
  },
  exchange: (code, verifier, redirectUri, scopes) => json<TokenSet>(`https://login.microsoftonline.com/${tenant()}/oauth2/v2.0/token`, {
    method: 'POST', form: { client_id: env('MICROSOFT_CLIENT_ID'), client_secret: env('MICROSOFT_CLIENT_SECRET'), code, code_verifier: verifier, redirect_uri: redirectUri, grant_type: 'authorization_code', scope: scopes.join(' ') },
  }),
  refresh: (rt, scopes) => json<TokenSet>(`https://login.microsoftonline.com/${tenant()}/oauth2/v2.0/token`, {
    method: 'POST', form: { client_id: env('MICROSOFT_CLIENT_ID'), client_secret: env('MICROSOFT_CLIENT_SECRET'), refresh_token: rt, grant_type: 'refresh_token', scope: scopes.join(' ') },
  }),
  async email(token) {
    const u = await json<{ mail?: string | null; userPrincipalName?: string }>(`${GRAPH}/me?$select=mail,userPrincipalName`, { token });
    const e = u.mail ?? u.userPrincipalName;
    if (!e) throw new ProviderError(400, 'Microsoft did not share the account e-mail', 'reconnect');
    return e.toLowerCase();
  },
  // Microsoft has no endpoint to revoke a single app token; the user removes access at myapps.microsoft.com.
  revoke: async () => false,
  defaultCalendar: '',
  async calendars(token) {
    const r = await json<{ value?: { id: string; name?: string; isDefaultCalendar?: boolean; canEdit?: boolean }[] }>(`${GRAPH}/me/calendars?$select=id,name,isDefaultCalendar,canEdit&$top=100`, { token });
    return (r.value ?? []).map((c) => ({ id: c.isDefaultCalendar ? '' : c.id, name: c.name ?? 'Calendar', primary: Boolean(c.isDefaultCalendar), canEdit: c.canEdit !== false }));
  },
  /** Single occurrences from 30 days ago to a year ahead, via delta links. The window is renewed monthly. */
  async pull(token, cal, state, tz, pages) {
    const items: Mapped[] = [];
    const s = { ...state } as { next_link?: string; delta_link?: string; window_start?: string };
    const stale = !s.window_start || Date.now() - new Date(s.window_start).getTime() > 30 * 86_400_000;
    let url: string = s.next_link ?? (!stale ? s.delta_link : undefined) ?? '';
    let windowStart = s.window_start;
    if (!url) {
      const from = new Date(Date.now() - 30 * 86_400_000), to = new Date(Date.now() + 365 * 86_400_000);
      windowStart = new Date().toISOString();
      url = `${calBase(cal)}/calendarView/delta?startDateTime=${from.toISOString()}&endDateTime=${to.toISOString()}`;
    }
    for (let i = 0; i < pages; i++) {
      if (!url.startsWith(`${GRAPH}/`)) throw new ProviderError(400, 'Unexpected link from Microsoft Graph');
      type Page = { value?: GraphEvent[]; '@odata.nextLink'?: string; '@odata.deltaLink'?: string };
      const r: Page = await json<Page>(url, { token, headers: { prefer: PREFER } });
      for (const e of r.value ?? []) items.push(fromGraph(e, tz));
      if (r['@odata.deltaLink']) return { items, done: true, state: { delta_link: r['@odata.deltaLink'], window_start: windowStart } };
      if (!r['@odata.nextLink']) return { items, done: true, state: { window_start: windowStart } };
      url = r['@odata.nextLink'];
    }
    return { items, done: false, state: { next_link: url, window_start: windowStart } };
  },
  async create(token, cal, e) {
    const r = await json<GraphEvent>(`${calBase(cal)}/events`, { method: 'POST', token, json: toGraph(e, 'UTC', true) });
    return { id: r.id, etag: r.changeKey ?? null, updated: r.lastModifiedDateTime ?? null };
  },
  async update(token, _cal, id, e) {
    const res = await call(`${GRAPH}/me/events/${encodeURIComponent(id)}`, { method: 'PATCH', token, json: toGraph(e, 'UTC') });
    if (res.status === 404 || res.status === 410) return 'gone';
    if (!res.ok) await fail(res);
    const r = await res.json() as GraphEvent;
    return { id: r.id, etag: r.changeKey ?? null, updated: r.lastModifiedDateTime ?? null };
  },
  async remove(token, _cal, id) {
    const res = await call(`${GRAPH}/me/events/${encodeURIComponent(id)}`, { method: 'DELETE', token });
    if (!res.ok && res.status !== 404 && res.status !== 410) await fail(res);
  },
  async messages(token, afterMs, max) {
    // $orderby fields must come first in $filter (Graph rule)
    const q = new URLSearchParams({
      $filter: `receivedDateTime gt ${new Date(afterMs).toISOString()} and hasAttachments eq true`, $orderby: 'receivedDateTime asc',
      $top: String(max), $select: 'id,subject,from,receivedDateTime',
    });
    const r = await json<{ value?: { id: string; subject?: string; receivedDateTime: string; from?: { emailAddress?: { name?: string; address?: string } } }[] }>(`${GRAPH}/me/mailFolders/inbox/messages?${q}`, { token });
    return (r.value ?? []).map((m) => ({ id: m.id, receivedAt: m.receivedDateTime, subject: m.subject ?? null, sender: [m.from?.emailAddress?.name, m.from?.emailAddress?.address].filter(Boolean).join(' ') || null }));
  },
  async attachments(token, messageId) {
    const r = await json<{ value?: { '@odata.type'?: string; id: string; name?: string; contentType?: string; size?: number; isInline?: boolean }[] }>(`${GRAPH}/me/messages/${encodeURIComponent(messageId)}/attachments?$select=id,name,contentType,size,isInline`, { token });
    return (r.value ?? []).filter((a) => a['@odata.type'] === '#microsoft.graph.fileAttachment').map((a) => ({
      key: a.id, name: a.name ?? 'attachment', mime: a.contentType ?? null, size: a.size ?? null, inline: Boolean(a.isInline),
      load: async () => {
        const f = await json<{ contentBytes?: string }>(`${GRAPH}/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(a.id)}`, { token });
        if (!f.contentBytes) throw new ProviderError(502, 'Empty attachment');
        return Buffer.from(f.contentBytes, 'base64');
      },
    }));
  },
};

export const ADAPTERS: Record<Provider, Adapter> = { google, microsoft };
export const isProvider = (p: string): p is Provider => p === 'google' || p === 'microsoft';
export const FEATURES: Feature[] = ['calendar', 'mail'];
