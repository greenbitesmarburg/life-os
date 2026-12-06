import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { supabaseAdmin } from '@/lib/supabase/server';
import { syncIntegrations } from '@/lib/server/integrations/sync';
import { allowed, currentUser, isMissing, MIGRATION_FILE } from '@/lib/server/integrations/oauth';

export const runtime = 'nodejs';
export const maxDuration = 60;

const Body = z.object({ id: z.string().uuid().optional(), auto: z.boolean().optional() });
const AUTO_EVERY_MS = 10 * 60_000;

/** Sync the signed-in user's connections now ("Sync now"), or — with auto — only those not synced for 10 minutes. */
export async function POST(req: NextRequest) {
  const started = Date.now();
  const { db, user } = await currentUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const p = Body.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  let q = db.from('integrations').select('id, last_sync_at').eq('status', 'active');
  if (p.data.id) q = q.eq('id', p.data.id);
  const { data, error } = await q;
  if (error) return NextResponse.json(isMissing(error) ? { error: `Run the SQL migration ${MIGRATION_FILE} first.`, code: 'migration' } : { error: error.message }, { status: isMissing(error) ? 501 : 500 });
  const ids = (data ?? []).filter((r) => !p.data.auto || !r.last_sync_at || started - new Date(r.last_sync_at).getTime() > AUTO_EVERY_MS).map((r) => r.id as string);
  if (!ids.length) return NextResponse.json({ results: [] });
  if (!allowed(`sync:${user.id}`, p.data.auto ? 3 : 6)) return NextResponse.json({ error: 'Syncing a lot — wait a minute.' }, { status: 429 });
  try {
    const results = await syncIntegrations(supabaseAdmin(), { ids, deadline: started + 50_000 });
    return NextResponse.json({ results });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Sync failed' }, { status: 500 });
  }
}
