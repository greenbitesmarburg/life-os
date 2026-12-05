import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase/server';
import { retrieve, searchConsent } from '../_shared';

export const runtime = 'nodejs';

const Body = z.object({
  q: z.string().trim().min(2).max(500),
  workspaceIds: z.array(z.string().uuid()).max(50).nullable().optional(),
  docId: z.string().uuid().nullable().optional(),
  limit: z.number().int().min(1).max(50).default(30),
});

/** Full-text search across the text of all documents the user can read, with meaning-based ranking when enabled. */
export async function POST(req: NextRequest) {
  const db = await supabaseServer();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const parsed = Body.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });
  try {
    const consent = await searchConsent(db, user.id);
    const r = await retrieve(db, user.id, { ...parsed.data, smart: consent.smart });
    return NextResponse.json(r);
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Search failed';
    if (/match_document_chunks|document_chunks/.test(msg)) return NextResponse.json({ error: 'Run the SQL migration 20261207000008_doc_intelligence.sql to enable document search.', code: 'migration' }, { status: 501 });
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
