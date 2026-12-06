import { NextResponse, type NextRequest } from 'next/server';
import { supabaseAdmin } from '@/lib/supabase/server';
import { ADAPTERS } from '@/lib/server/integrations/providers';
import { accessToken } from '@/lib/server/integrations/sync';
import { currentUser } from '@/lib/server/integrations/oauth';

export const runtime = 'nodejs';

/** Calendars of the connected account, for the calendar picker. */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { db, user } = await currentUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const { data: it } = await db.from('integrations').select('id, provider, scopes, features').eq('id', (await params).id).maybeSingle();
  if (!it) return NextResponse.json({ error: 'Connection not found' }, { status: 404 });
  if (!it.features.includes('calendar')) return NextResponse.json({ calendars: [] });
  try {
    const token = await accessToken(supabaseAdmin(), it);
    return NextResponse.json({ calendars: await ADAPTERS[it.provider as 'google' | 'microsoft'].calendars(token) });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not load calendars' }, { status: 502 });
  }
}
