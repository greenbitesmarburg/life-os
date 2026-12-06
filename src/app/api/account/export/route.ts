import { NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase/server';
import { buildExport } from '@/lib/server/export';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * GDPR data export (Art. 15/20): everything the signed-in user can read, as one JSON file.
 * Runs as the user (RLS applies). Original documents are included as signed links valid for 7 days.
 */
export async function GET() {
  const db = await supabaseServer();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  try {
    const out = await buildExport(db, user, { fileLinks: true });
    return new NextResponse(JSON.stringify(out, null, 2), {
      headers: {
        'content-type': 'application/json; charset=utf-8',
        'content-disposition': `attachment; filename="life-os-export-${new Date().toISOString().slice(0, 10)}.json"`,
        'cache-control': 'no-store',
      },
    });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Export failed' }, { status: 500 });
  }
}
