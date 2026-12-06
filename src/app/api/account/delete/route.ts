import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { supabaseAdmin, supabaseServer } from '@/lib/supabase/server';
import { revokeAllFor } from '@/lib/server/integrations/sync';

export const runtime = 'nodejs';

const Body = z.object({ confirm: z.literal('DELETE') });

/**
 * GDPR erasure (Art. 17). Removes every stored file the user owns, then the auth user;
 * all rows cascade from auth.users → profiles / workspaces → everything else.
 */
export async function POST(req: NextRequest) {
  const db = await supabaseServer();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  if (!Body.safeParse(await req.json().catch(() => null)).success) return NextResponse.json({ error: 'Type DELETE to confirm.' }, { status: 400 });

  let admin;
  try { admin = supabaseAdmin(); } catch {
    return NextResponse.json({ error: 'Account deletion is not configured on this server (SUPABASE_SERVICE_ROLE_KEY missing).' }, { status: 500 });
  }

  const { data: paths, error } = await admin.rpc('owned_storage_paths', { uid: user.id });
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const list = (paths ?? []) as string[];
  for (let i = 0; i < list.length; i += 500) {
    const r = await admin.storage.from('documents').remove(list.slice(i, i + 500));
    if (r.error) return NextResponse.json({ error: `Could not remove files: ${r.error.message}` }, { status: 500 });
  }

  // stored backups (migration 012; an unknown bucket just returns nothing)
  for (;;) {
    const { data: bk } = await admin.storage.from('backups').list(user.id, { limit: 100 });
    if (!bk?.length) break;
    const r = await admin.storage.from('backups').remove(bk.map((f) => `${user.id}/${f.name}`));
    if (r.error) return NextResponse.json({ error: `Could not remove backups: ${r.error.message}` }, { status: 500 });
  }
  await revokeAllFor(admin, user.id);   // best effort: withdraw Google access before the tokens are deleted

  const del = await admin.auth.admin.deleteUser(user.id);
  if (del.error) return NextResponse.json({ error: del.error.message }, { status: 500 });
  await db.auth.signOut().catch(() => undefined);
  return NextResponse.json({ ok: true, files_removed: list.length });
}
