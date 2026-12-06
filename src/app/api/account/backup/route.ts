import { NextResponse, type NextRequest } from 'next/server';
import { gzipSync } from 'node:zlib';
import { supabaseServer } from '@/lib/supabase/server';
import { buildExport } from '@/lib/server/export';
import { backupDue, backupFileName, backupsToPrune, type BackupFrequency } from '@/lib/domain/experience';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Stores a compressed copy of the user's export in the private `backups` bucket (backups/<user id>/…) and keeps the newest N.
 * `{ scheduled: true }` only runs when the user's schedule says a backup is due — the app calls that in the background.
 * Runs as the user, so it contains exactly what the user can read.
 */
export async function POST(req: NextRequest) {
  const db = await supabaseServer();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const body = await req.json().catch(() => ({})) as { scheduled?: boolean };
  const { data: prof, error: pe } = await db.from('profiles').select('backup_frequency, backup_keep, last_backup_at').eq('id', user.id).single();
  if (pe) return NextResponse.json({ error: /backup_/.test(pe.message) ? 'Run migration 20261211000012_experience.sql first.' : pe.message }, { status: 400 });
  const now = new Date();
  if (body.scheduled && !backupDue(prof.backup_frequency as BackupFrequency, prof.last_backup_at, now)) return NextResponse.json({ skipped: true });

  try {
    const data = await buildExport(db, user, { fileLinks: false, kind: 'backup' });
    const file = gzipSync(Buffer.from(JSON.stringify(data)));
    const name = backupFileName(now);
    const up = await db.storage.from('backups').upload(`${user.id}/${name}`, file, { contentType: 'application/gzip', upsert: false });
    if (up.error) throw up.error;
    await db.from('profiles').update({ last_backup_at: now.toISOString() }).eq('id', user.id);
    const { data: list } = await db.storage.from('backups').list(user.id, { limit: 100 });
    const prune = backupsToPrune((list ?? []).map((f) => f.name), prof.backup_keep ?? 6);
    if (prune.length) await db.storage.from('backups').remove(prune.map((n) => `${user.id}/${n}`));
    return NextResponse.json({ ok: true, name, bytes: file.length, removed: prune.length });
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Backup failed' }, { status: 500 });
  }
}
