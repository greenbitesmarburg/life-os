import 'server-only';
import { createHash, randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  importable, mailMatches, safeFileName, titleFromFile, validTimeZone, winner,
  type ExternalEvent, type Integration, type IntegrationSettings, type LocalEvent, type Provider,
} from '@/lib/domain/integrations';
import { decrypt, encrypt } from './crypto';
import { areaLevel } from '../access';
import { ADAPTERS, isAuthError, ProviderError, type Adapter, type TokenSet } from './providers';

/**
 * Sync engine. Runs from the daily cron job, the "Sync now" button and a throttled auto-sync when the calendar opens.
 *
 * Per connection and run: pull changes (≤ 5 pages), push queued deletions and local edits (≤ 25 each), add new local
 * appointments if wanted (≤ 25), import mail attachments (≤ 15 messages, ≤ 10 files). Whatever is left continues
 * next time. A lock column makes sure only one run works on a connection at a time.
 */

type Row = Integration & { sync_state: Record<string, unknown> };
export interface SyncResult {
  id: string; provider: Provider; ok: boolean; skipped?: string; error?: string;
  pulled: number; created: number; updated: number; deleted: number; pushed: number; conflicts: number; imported: number; more: boolean;
}

const LOCK_MS = 3 * 60_000;
const PULL_PAGES = 5;
const PUSH_MAX = 25;
const MAIL_MESSAGES = 15;
const MAIL_FILES = 10;
const MAIL_LOOKBACK_DAYS = 14;

export const SYNC_COLUMNS = 'id, user_id, workspace_id, provider, account_email, features, scopes, status, settings, sync_state, last_sync_at, last_error, created_at, updated_at';

export class IntegrationError extends Error {
  constructor(message: string, public reconnect = false) { super(message); }
}

/** Stored scopes are what was granted; they're needed again to refresh a Microsoft token. */
export async function accessToken(db: SupabaseClient, it: Pick<Row, 'id' | 'provider' | 'scopes'>): Promise<string> {
  const { data: sec } = await db.from('integration_secrets').select('access_token, refresh_token, expires_at').eq('integration_id', it.id).maybeSingle();
  if (!sec) throw new IntegrationError('No access token stored — please reconnect.', true);
  if (sec.expires_at && new Date(sec.expires_at).getTime() > Date.now() + 90_000) return decrypt(sec.access_token);
  if (!sec.refresh_token) throw new IntegrationError('Access expired — please reconnect.', true);
  let t: TokenSet;
  try {
    t = await ADAPTERS[it.provider].refresh(decrypt(sec.refresh_token), it.scopes);
  } catch (e) {
    if (e instanceof ProviderError && (e.status === 400 || e.status === 401)) throw new IntegrationError('Access was revoked or has expired — please reconnect.', true);
    throw e;
  }
  await saveTokens(db, it.id, t, true);
  return t.access_token;
}

export async function saveTokens(db: SupabaseClient, id: string, t: TokenSet, keepRefresh: boolean) {
  const row: Record<string, unknown> = {
    integration_id: id, access_token: encrypt(t.access_token), expires_at: new Date(Date.now() + (t.expires_in ?? 3600) * 1000).toISOString(), updated_at: new Date().toISOString(),
  };
  if (t.refresh_token) row.refresh_token = encrypt(t.refresh_token);
  else if (!keepRefresh) row.refresh_token = null;
  const { error } = await db.from('integration_secrets').upsert(row, { onConflict: 'integration_id' });
  if (error) throw new Error(`Could not store tokens: ${error.message}`);
}

async function claim(db: SupabaseClient, id: string): Promise<boolean> {
  const now = new Date();
  const { data } = await db.from('integrations').update({ sync_lock_until: new Date(now.getTime() + LOCK_MS).toISOString() })
    .eq('id', id).or(`sync_lock_until.is.null,sync_lock_until.lt.${now.toISOString()}`).select('id');
  return Boolean(data?.length);
}

/** Calendar sync needs write access to tasks & calendar, mail import to documents (roles of migration 011). */
async function canWrite(db: SupabaseClient, userId: string, ws: string, features: string[]): Promise<boolean> {
  if (features.includes('calendar') && (await areaLevel(db, userId, ws, 'planning')) !== 'write') return false;
  if (features.includes('mail') && (await areaLevel(db, userId, ws, 'documents')) !== 'write') return false;
  return true;
}

/** Best effort, never throws: revoke provider access of all of a user's connections (account deletion). */
export async function revokeAllFor(db: SupabaseClient, userId: string): Promise<void> {
  try {
    const { data } = await db.from('integrations').select('id, provider, integration_secrets(refresh_token, access_token)').eq('user_id', userId);
    for (const it of (data ?? []) as unknown as { provider: Provider; integration_secrets: { refresh_token: string | null; access_token: string } | null }[]) {
      const sec = it.integration_secrets;
      if (sec) await ADAPTERS[it.provider].revoke(decrypt(sec.refresh_token ?? sec.access_token)).catch(() => false);
    }
  } catch { /* migration 010 not run, or nothing to revoke */ }
}

/** Sync the given connections (or all active ones). `deadline` keeps the whole call inside the function time limit. */
export async function syncIntegrations(db: SupabaseClient, opts: { ids?: string[]; deadline?: number } = {}): Promise<SyncResult[]> {
  let q = db.from('integrations').select(SYNC_COLUMNS).eq('status', 'active');
  if (opts.ids) q = q.in('id', opts.ids.length ? opts.ids : ['00000000-0000-0000-0000-000000000000']);
  const { data, error } = await q.order('last_sync_at', { ascending: true, nullsFirst: true }).limit(200);
  if (error) throw new Error(error.message);
  const deadline = opts.deadline ?? Date.now() + 50_000;
  const out: SyncResult[] = [];
  for (const it of (data ?? []) as Row[]) {
    const r: SyncResult = { id: it.id, provider: it.provider, ok: false, pulled: 0, created: 0, updated: 0, deleted: 0, pushed: 0, conflicts: 0, imported: 0, more: false };
    out.push(r);
    if (Date.now() > deadline - 5000) { r.skipped = 'time'; continue; }
    if (!(await claim(db, it.id))) { r.skipped = 'busy'; continue; }
    const state = { ...it.sync_state };
    try {
      if (!(await canWrite(db, it.user_id, it.workspace_id, it.features))) throw new IntegrationError('You can no longer add to the chosen workspace — pick another one in Settings → Integrations.');
      const token = await accessToken(db, it);
      const { data: prof } = await db.from('profiles').select('timezone').eq('id', it.user_id).maybeSingle();
      const tz = validTimeZone(it.settings.time_zone ?? prof?.timezone);
      const ctx: Ctx = { db, it, a: ADAPTERS[it.provider], token, tz, r, state, deadline };
      if (it.features.includes('calendar') && it.settings.sync_calendar !== false) await syncCalendar(ctx);
      if (it.features.includes('mail') && it.settings.import_mail) await importMail(ctx);
      r.ok = true;
      await db.from('integrations').update({ sync_state: state, last_sync_at: new Date().toISOString(), last_error: null, sync_lock_until: null }).eq('id', it.id);
    } catch (e) {
      const reconnect = (e instanceof IntegrationError && e.reconnect) || isAuthError(e);
      r.error = e instanceof Error ? e.message : 'Sync failed';
      await db.from('integrations').update({
        sync_state: state, last_error: r.error.slice(0, 500), sync_lock_until: null, last_sync_at: new Date().toISOString(),
        ...(reconnect ? { status: 'error' } : {}),
      }).eq('id', it.id);
    }
  }
  return out;
}

interface Ctx { db: SupabaseClient; it: Row; a: Adapter; token: string; tz: string; r: SyncResult; state: Record<string, unknown>; deadline: number }
const timeLeft = (c: Ctx) => Date.now() < c.deadline - 4000;

// ───────────────────────── calendar ─────────────────────────

const LOCAL_COLS = 'id, title, description, location, start_at, end_at, all_day, recurrence, updated_at, sync_dirty, external_id, external_etag';
type LocalRow = LocalEvent & { updated_at: string; sync_dirty: boolean; external_id: string | null; external_etag: string | null };

const fields = (e: ExternalEvent) => ({
  title: e.title, description: e.description, location: e.location, start_at: e.start_at, end_at: e.end_at, all_day: e.all_day, recurrence: e.recurrence,
});

async function syncCalendar(c: Ctx) {
  const { db, it, a, token, tz, r, state } = c;
  const settings = it.settings as IntegrationSettings;
  const cal = settings.calendar_id ?? a.defaultCalendar;

  // another calendar was picked: drop what came from the old one and start over
  if (state.cal !== undefined && state.cal !== cal) {
    const { count } = await db.from('events').delete({ count: 'exact' }).eq('integration_id', it.id);
    r.deleted += count ?? 0;
    await db.from('integration_outbox').delete().eq('integration_id', it.id);
    for (const k of ['cal', 'cal_state']) delete state[k];
  }
  state.cal = cal;

  // 1 · pull
  let pull;
  try {
    pull = await a.pull(token, cal, (state.cal_state as Record<string, unknown>) ?? {}, tz, PULL_PAGES);
  } catch (e) {
    if (e instanceof ProviderError && (e.status === 410 || (e.status === 400 && /updatedMin|sync|delta/i.test(e.message)))) {
      pull = await a.pull(token, cal, {}, tz, PULL_PAGES);          // token/window expired → full listing again
    } else throw e;
  }
  state.cal_state = pull.state;
  r.more ||= !pull.done;
  r.pulled += pull.items.length;

  const ids = [...new Set(pull.items.map((m) => (m.op === 'upsert' ? m.event.external_id : m.external_id)))];
  const local = new Map<string, LocalRow>();
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await db.from('events').select(LOCAL_COLS).eq('integration_id', it.id).in('external_id', ids.slice(i, i + 100));
    for (const row of (data ?? []) as LocalRow[]) local.set(row.external_id!, row);
  }
  const now = new Date().toISOString();
  for (const m of pull.items) {
    if (m.op === 'skip') continue;
    if (m.op === 'delete') {
      if (!local.has(m.external_id)) continue;
      await db.from('events').delete().eq('integration_id', it.id).eq('external_id', m.external_id);
      local.delete(m.external_id); r.deleted++;
      continue;
    }
    const e = m.event;
    const row = local.get(e.external_id);
    if (!row) {
      const ins = await db.from('events').insert({
        workspace_id: it.workspace_id, kind: e.kind, remind_minutes_before: e.remind_minutes_before, ...fields(e),
        integration_id: it.id, external_id: e.external_id, external_etag: e.etag, external_updated_at: e.updated_at, synced_at: now, sync_dirty: false,
      });
      if (!ins.error) r.created++;
      continue;
    }
    if (row.external_etag && e.etag && row.external_etag === e.etag && !row.sync_dirty) continue;   // unchanged
    if (winner(row, e.updated_at) === 'remote') {
      if (row.sync_dirty) r.conflicts++;
      await db.from('events').update({ ...fields(e), external_etag: e.etag, external_updated_at: e.updated_at, synced_at: now, sync_dirty: false }).eq('id', row.id);
      r.updated++;
    } else {
      r.conflicts++;
      await db.from('events').update({ external_etag: e.etag, external_updated_at: e.updated_at }).eq('id', row.id);   // keep ours; push below
    }
  }

  // 2 · deletions made here
  const { data: outbox } = await db.from('integration_outbox').select('id, external_id').eq('integration_id', it.id).limit(PUSH_MAX);
  if (outbox?.length) {
    if (settings.two_way) {
      for (const o of outbox) {
        if (!timeLeft(c)) break;
        await a.remove(token, cal, o.external_id);
        await db.from('integration_outbox').delete().eq('id', o.id);
        r.pushed++;
      }
    } else {
      await db.from('integration_outbox').delete().eq('integration_id', it.id);
    }
  }
  if (!settings.two_way) return;

  // 3 · edits made here
  const { data: dirty } = await db.from('events').select(LOCAL_COLS).eq('integration_id', it.id).eq('sync_dirty', true).limit(PUSH_MAX);
  for (const row of (dirty ?? []) as LocalRow[]) {
    if (!timeLeft(c)) { r.more = true; break; }
    if (it.provider === 'microsoft' && row.recurrence) {            // Outlook occurrences can't become a series from here
      await db.from('events').update({ sync_dirty: false }).eq('id', row.id).eq('updated_at', row.updated_at);
      continue;
    }
    const res = await a.update(token, cal, row.external_id!, row, tz, row.external_etag);
    if (res === 'conflict') { r.conflicts++; continue; }              // changed there too → next pull decides (later wins)
    if (res === 'gone') {                                              // deleted there: keep the local copy, unlinked
      await db.from('events').update({ integration_id: null, external_id: null, external_etag: null, sync_dirty: false }).eq('id', row.id);
      continue;
    }
    await db.from('events').update({ external_etag: res.etag, external_updated_at: res.updated, synced_at: new Date().toISOString(), sync_dirty: false })
      .eq('id', row.id).eq('updated_at', row.updated_at);              // edited again meanwhile → stays marked
    r.pushed++;
  }

  // 4 · new appointments made here
  if (!settings.push_new) return;
  let q = db.from('events').select(`${LOCAL_COLS}, kind, task_id`).eq('workspace_id', it.workspace_id).is('integration_id', null).neq('kind', 'focus')
    .gte('created_at', settings.push_since ?? it.created_at).order('created_at').limit(PUSH_MAX);
  if (it.provider === 'microsoft') q = q.is('recurrence', null);
  const { data: fresh } = await q;
  for (const row of (fresh ?? []) as (LocalRow & { task_id: string | null })[]) {
    if (!timeLeft(c)) { r.more = true; break; }
    if (row.task_id) continue;
    const res = await a.create(token, cal, row, tz);
    const up = await db.from('events').update({ integration_id: it.id, external_id: res.id, external_etag: res.etag, external_updated_at: res.updated, synced_at: new Date().toISOString(), sync_dirty: false })
      .eq('id', row.id).is('integration_id', null);
    if (up.error) await a.remove(token, cal, res.id).catch(() => undefined);   // another connection took it first
    else r.pushed++;
  }
}

// ───────────────────────── mail ─────────────────────────

async function importMail(c: Ctx) {
  const { db, it, a, token, r, state } = c;
  const settings = it.settings as IntegrationSettings;
  const floor = new Date(settings.mail_since ?? Date.now() - MAIL_LOOKBACK_DAYS * 86_400_000).getTime();
  const cursor = Math.max(floor, state.mail_cursor ? new Date(String(state.mail_cursor)).getTime() : 0);
  const msgs = await a.messages(token, cursor, MAIL_MESSAGES);
  let files = 0;
  for (const m of msgs) {
    if (!timeLeft(c) || files >= MAIL_FILES) { r.more = true; break; }
    let partial = false;
    if (mailMatches(settings.mail_filter, m.subject, m.sender)) {
      const { data: seen } = await db.from('mail_imports').select('attachment_key').eq('integration_id', it.id).eq('message_id', m.id);
      const done = new Set((seen ?? []).map((s) => s.attachment_key));
      for (const att of await a.attachments(token, m.id)) {
        if (done.has(att.key) || att.inline) continue;
        const log = { integration_id: it.id, message_id: m.id, attachment_key: att.key, received_at: m.receivedAt, sender: m.sender?.slice(0, 300) ?? null, subject: m.subject?.slice(0, 300) ?? null, file_name: att.name.slice(0, 200) };
        const ok = importable(att.name, att.mime, att.size);
        if (!ok.ok) { await db.from('mail_imports').insert({ ...log, status: 'skipped', detail: ok.reason }); continue; }
        if (files >= MAIL_FILES || !timeLeft(c)) { partial = true; break; }
        files++;
        try {
          const bytes = await att.load();
          if (bytes.length > 10 * 1024 * 1024) { await db.from('mail_imports').insert({ ...log, status: 'skipped', detail: 'larger than 10 MB' }); continue; }
          const sha256 = createHash('sha256').update(bytes).digest('hex');
          const { data: dup } = await db.from('documents').select('id').eq('workspace_id', it.workspace_id).eq('sha256', sha256).maybeSingle();
          if (dup) { await db.from('mail_imports').insert({ ...log, status: 'duplicate', document_id: dup.id, detail: 'already in Documents' }); continue; }
          const path = `${it.workspace_id}/${randomUUID()}/${safeFileName(att.name)}`;
          const up = await db.storage.from('documents').upload(path, bytes, { contentType: ok.mime, upsert: false });
          if (up.error) throw new Error(up.error.message);
          const ins = await db.from('documents').insert({
            workspace_id: it.workspace_id, uploaded_by: it.user_id, title: titleFromFile(att.name), storage_path: path, file_name: att.name.slice(0, 200),
            mime_type: ok.mime, size_bytes: bytes.length, sha256, tags: ['email', it.provider === 'google' ? 'gmail' : 'outlook'], document_date: m.receivedAt.slice(0, 10),
          }).select('id').single();
          if (ins.error) { await db.storage.from('documents').remove([path]); throw new Error(ins.error.message); }
          await db.from('mail_imports').insert({ ...log, status: 'imported', document_id: ins.data.id });
          r.imported++;
        } catch (e) {
          await db.from('mail_imports').insert({ ...log, status: 'failed', detail: (e instanceof Error ? e.message : 'failed').slice(0, 300) });
        }
      }
    }
    if (partial) { r.more = true; break; }             // rest of this message next time
    state.mail_cursor = m.receivedAt;
  }
}
