import { NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase/server';
import { syncNotifications } from '@/lib/server/notify';

export const runtime = 'nodejs';

/** Called by the app on load and every few minutes; idempotent. */
export async function POST() {
  const db = await supabaseServer();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  try {
    const { created } = await syncNotifications(db, user.id);
    return NextResponse.json({ created });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'sync failed' }, { status: 500 });
  }
}
