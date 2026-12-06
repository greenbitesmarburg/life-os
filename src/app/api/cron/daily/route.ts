import { NextResponse, type NextRequest } from 'next/server';
import { timingSafeEqual } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase/server';
import { syncNotifications } from '@/lib/server/notify';
import { buildDigest } from '@/lib/domain/notifications';
import { runAutomations } from '@/lib/server/automations';
import { syncIntegrations } from '@/lib/server/integrations/sync';

export const runtime = 'nodejs';
export const maxDuration = 60;

function authorised(req: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const got = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
  const a = Buffer.from(got);
  const b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Daily job (Vercel Cron or n8n): books recurring payments, creates reminders for every user and,
 * if N8N_WEBHOOK_URL is set, posts each opted-in user's digest there (n8n can e-mail it — no paid API needed).
 */
export async function GET(req: NextRequest) {
  if (!authorised(req)) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 });
  const started = Date.now();
  const db = supabaseAdmin();
  const weekly = new Date().getDay() === 1; // Monday → weekly review
  const results: { user: string; created: number; emailed: boolean; error?: string }[] = [];
  let page = 1;
  for (;;) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 200 });
    if (error) return NextResponse.json({ error: error.message }, { status: 500 });
    for (const u of data.users) {
      try {
        const { created, drafts, prefs } = await syncNotifications(db, u.id);
        let emailed = false;
        const hook = process.env.N8N_WEBHOOK_URL;
        if (hook && prefs.email && u.email && (prefs.daily_agenda || (weekly && prefs.weekly_review)) && drafts.length) {
          const res = await fetch(hook, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.CRON_SECRET}` },
            body: JSON.stringify({ type: weekly && prefs.weekly_review ? 'weekly_review' : 'daily_agenda', email: u.email, digest: buildDigest(drafts), items: drafts.map((d) => ({ title: d.title, body: d.body, due_at: d.due_at, link: `${process.env.NEXT_PUBLIC_SITE_URL ?? ''}${d.link}` })) }),
          });
          emailed = res.ok;
          if (res.ok && created.length) await db.from('notifications').update({ emailed_at: new Date().toISOString() }).in('id', created.map((c) => c.id));
        }
        results.push({ user: u.id, created: created.length, emailed });
      } catch (e) {
        results.push({ user: u.id, created: 0, emailed: false, error: e instanceof Error ? e.message : 'failed' });
      }
    }
    if (data.users.length < 200) break;
    page++;
  }
  // automation rules of every workspace, plus due retries (migration 009; skipped when it doesn't exist yet)
  let automations: Awaited<ReturnType<typeof runAutomations>> | { error: string };
  try { automations = await runAutomations(db); } catch (e) { automations = { error: e instanceof Error ? e.message : 'failed' }; }
  // calendar & mail connections with the time that is left (migration 010; skipped when it doesn't exist yet).
  // Vercel Hobby runs cron once a day — the app also syncs when the calendar is opened and with "Sync now".
  let integrations: { synced: number; failed: number } | { error: string };
  try {
    const r = await syncIntegrations(db, { deadline: started + 55_000 });
    integrations = { synced: r.filter((x) => x.ok).length, failed: r.filter((x) => x.error).length };
  } catch (e) { integrations = { error: e instanceof Error ? e.message : 'failed' }; }
  // expired AI responses (table from migration 006; ignored when it doesn't exist yet)
  const purge = await db.from('ai_cache').delete({ count: 'exact' }).lt('expires_at', new Date().toISOString());
  return NextResponse.json({ ok: true, automations, integrations, aiCachePurged: purge.error ? 0 : purge.count ?? 0, users: results.length, created: results.reduce((s, r) => s + r.created, 0), errors: results.filter((r) => r.error).length });
}
