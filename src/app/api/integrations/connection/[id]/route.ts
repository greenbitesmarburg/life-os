import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { supabaseAdmin } from '@/lib/supabase/server';
import { INTEGRATION_COLUMNS, validTimeZone, type Integration, type IntegrationSettings } from '@/lib/domain/integrations';
import { ADAPTERS } from '@/lib/server/integrations/providers';
import { decrypt } from '@/lib/server/integrations/crypto';
import { currentUser } from '@/lib/server/integrations/oauth';

export const runtime = 'nodejs';

const Patch = z.object({
  workspace_id: z.string().uuid().optional(),
  settings: z.object({
    calendar_id: z.string().max(400).optional(),
    calendar_name: z.string().max(200).optional(),
    sync_calendar: z.boolean().optional(),
    two_way: z.boolean().optional(),
    push_new: z.boolean().optional(),
    import_mail: z.boolean().optional(),
    mail_filter: z.string().max(300).optional(),
    time_zone: z.string().max(64).optional(),
  }).strict().optional(),
});

/** The connection, if it belongs to the signed-in user (RLS: owner only). */
async function own(id: string) {
  const { db, user } = await currentUser();
  if (!user) return { error: NextResponse.json({ error: 'Not signed in' }, { status: 401 }) } as const;
  const { data } = await db.from('integrations').select(INTEGRATION_COLUMNS).eq('id', id).maybeSingle();
  if (!data) return { error: NextResponse.json({ error: 'Connection not found' }, { status: 404 }) } as const;
  return { db, user, it: data as Integration } as const;
}

export async function PATCH(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const o = await own((await params).id);
  if ('error' in o) return o.error;
  const p = Patch.safeParse(await req.json().catch(() => ({})));
  if (!p.success) return NextResponse.json({ error: 'Invalid settings' }, { status: 400 });
  const upd: Record<string, unknown> = {};
  if (p.data.workspace_id && p.data.workspace_id !== o.it.workspace_id) {
    const { data: mem } = await o.db.from('workspace_members').select('role').eq('workspace_id', p.data.workspace_id).eq('user_id', o.user.id).maybeSingle();
    if (!mem || mem.role === 'viewer') return NextResponse.json({ error: 'You can’t add to that workspace.' }, { status: 403 });
    upd.workspace_id = p.data.workspace_id;
  }
  if (p.data.settings) {
    const prev = o.it.settings as IntegrationSettings;
    const next: IntegrationSettings = { ...prev, ...p.data.settings };
    if (next.time_zone) next.time_zone = validTimeZone(next.time_zone);
    if (next.push_new && !prev.push_new) next.push_since = new Date().toISOString();            // never flood the calendar with old entries
    if (next.import_mail && !prev.import_mail && !prev.mail_since) next.mail_since = new Date(Date.now() - 14 * 86_400_000).toISOString();
    if (next.import_mail && !o.it.features.includes('mail')) return NextResponse.json({ error: 'Reconnect and allow mail access first.' }, { status: 400 });
    if (next.sync_calendar && !o.it.features.includes('calendar')) return NextResponse.json({ error: 'Reconnect and allow calendar access first.' }, { status: 400 });
    upd.settings = next;
  }
  if (!Object.keys(upd).length) return NextResponse.json({ ok: true });
  const { data, error } = await supabaseAdmin().from('integrations').update(upd).eq('id', o.it.id).eq('user_id', o.user.id).select(INTEGRATION_COLUMNS).single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json(data);
}

/** Disconnect: revoke access at the provider (Google), optionally remove imported appointments, delete tokens. */
export async function DELETE(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const o = await own((await params).id);
  if ('error' in o) return o.error;
  const admin = supabaseAdmin();
  let revoked = false;
  const { data: sec } = await admin.from('integration_secrets').select('refresh_token, access_token').eq('integration_id', o.it.id).maybeSingle();
  if (sec) {
    try { revoked = await ADAPTERS[o.it.provider].revoke(decrypt(sec.refresh_token ?? sec.access_token)); } catch { revoked = false; }
  }
  let removed = 0;
  if (req.nextUrl.searchParams.get('events') === 'delete') {
    const { count } = await admin.from('events').delete({ count: 'exact' }).eq('integration_id', o.it.id);
    removed = count ?? 0;
  }
  await admin.from('integration_outbox').delete().eq('integration_id', o.it.id);
  const { error } = await admin.from('integrations').delete().eq('id', o.it.id).eq('user_id', o.user.id);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ ok: true, revoked, removed });
}
