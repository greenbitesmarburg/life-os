import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { supabaseServer } from '@/lib/supabase/server';
import { AiError } from '@/lib/ai/errors';
import { embed, embedConfig, toPgVector } from '@/lib/ai/embed';
import { errorStatus, searchConsent } from '../_shared';

export const runtime = 'nodejs';
export const maxDuration = 60;

const BATCH = 32;

/** Chunks in workspaces where the user may write that have no embedding for the current model yet. */
async function pending(db: Awaited<ReturnType<typeof supabaseServer>>, userId: string, model: string, limit: number) {
  const { data: ms } = await db.from('workspace_members').select('workspace_id').eq('user_id', userId).in('role', ['owner', 'editor']);
  const ws = (ms ?? []).map((m) => m.workspace_id as string);
  if (!ws.length) return { rows: [] as { id: number; content: string }[], remaining: 0, total: 0 };
  const missing = `embedding.is.null,embedding_model.neq."${model.replace(/"/g, '')}"`;
  const [rows, remaining, total] = await Promise.all([
    db.from('document_chunks').select('id, content').in('workspace_id', ws).or(missing).order('id').limit(limit),
    db.from('document_chunks').select('id', { count: 'exact', head: true }).in('workspace_id', ws).or(missing),
    db.from('document_chunks').select('id', { count: 'exact', head: true }).in('workspace_id', ws),
  ]);
  if (rows.error) throw new Error(rows.error.message);
  return { rows: (rows.data ?? []) as { id: number; content: string }[], remaining: remaining.count ?? 0, total: total.count ?? 0 };
}

async function guard() {
  const db = await supabaseServer();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return { error: NextResponse.json({ error: 'Not signed in' }, { status: 401 }) };
  const cfg = embedConfig();
  return { db, user, cfg };
}

/** Indexing status for the settings page. */
export async function GET() {
  const g = await guard();
  if ('error' in g) return g.error;
  const consent = await searchConsent(g.db, g.user.id);
  if (!g.cfg) return NextResponse.json({ configured: false, consent: consent.smart, model: null, total: null, remaining: null });
  try {
    const p = await pending(g.db, g.user.id, g.cfg.id, 1);
    return NextResponse.json({ configured: true, external: g.cfg.external, consent: consent.smart, model: g.cfg.id, total: p.total, remaining: p.remaining });
  } catch {
    return NextResponse.json({ configured: true, external: g.cfg.external, consent: consent.smart, model: g.cfg.id, total: null, remaining: null, code: 'migration' });
  }
}

const Body = z.object({ batches: z.number().int().min(1).max(4).default(2) });

/**
 * Builds embeddings for chunks that don't have one yet (up to `batches` × 32 per call; the client calls again while
 * `remaining` > 0). Sends the chunk text to the embedding provider, so it needs the separate smart-search consent.
 */
export async function POST(req: NextRequest) {
  const g = await guard();
  if ('error' in g) return g.error;
  const { db, user, cfg } = g;
  const consent = await searchConsent(db, user.id);
  if (!consent.smart) return NextResponse.json({ error: 'Smart search needs your consent (Settings → Privacy & AI).', code: 'consent' }, { status: 403 });
  if (!cfg) return NextResponse.json({ error: 'No embedding provider is configured on the server.', code: 'not_configured' }, { status: 503 });
  const { batches } = Body.parse(await req.json().catch(() => ({})));

  let indexed = 0;
  try {
    const { rows } = await pending(db, user.id, cfg.id, batches * BATCH);
    for (let i = 0; i < rows.length; i += BATCH) {
      const part = rows.slice(i, i + BATCH);
      const { vectors, model } = await embed(user.id, part.map((r) => r.content), 'document');
      const results = await Promise.all(part.map((r, k) => db.from('document_chunks').update({ embedding: toPgVector(vectors[k]), embedding_model: model }).eq('id', r.id)));
      const failed = results.find((r) => r.error);
      if (failed?.error) throw new Error(failed.error.message);
      indexed += part.length;
    }
    const after = await pending(db, user.id, cfg.id, 1);
    return NextResponse.json({ indexed, remaining: after.remaining, total: after.total });
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Indexing failed';
    return NextResponse.json({ error: msg, indexed, code: e instanceof AiError ? e.code : 'error' }, { status: e instanceof AiError ? errorStatus(e) : 500 });
  }
}
