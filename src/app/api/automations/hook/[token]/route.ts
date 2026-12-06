import { NextResponse, type NextRequest } from 'next/server';
import { createHash } from 'node:crypto';
import { supabaseAdmin } from '@/lib/supabase/server';
import { runWebhookEvent } from '@/lib/server/automations';
import { webhookEvent, type Rule } from '@/lib/domain/automation';

export const runtime = 'nodejs';

const MAX_BODY = 32 * 1024;
const recent = new Map<string, number[]>();
function allowed(key: string, max = 30) {
  const now = Date.now();
  const list = (recent.get(key) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= max) return false;
  list.push(now); recent.set(key, list);
  return true;
}
const notFound = () => NextResponse.json({ error: 'Not found' }, { status: 404 });

/**
 * Incoming webhook for rules with the trigger "A webhook is called" (e.g. from n8n). The secret token in the URL is
 * the only credential; only its SHA-256 is stored. Accepted JSON fields: id (for de-duplication), title, amount,
 * currency, counterparty, date (YYYY-MM-DD), link (an app path), text. Anything else is ignored.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!/^[A-Za-z0-9_-]{32,128}$/.test(token)) return notFound();
  const hash = createHash('sha256').update(token).digest('hex');
  if (!allowed(hash)) return NextResponse.json({ error: 'Too many requests' }, { status: 429 });

  const raw = await req.text();
  if (raw.length > MAX_BODY) return NextResponse.json({ error: 'Body too large' }, { status: 413 });
  let body: Record<string, unknown> = {};
  if (raw.trim()) {
    try { const j = JSON.parse(raw); if (j && typeof j === 'object' && !Array.isArray(j)) body = j; else throw new Error(); } catch { return NextResponse.json({ error: 'Send a JSON object' }, { status: 400 }); }
  }

  let db;
  try { db = supabaseAdmin(); } catch { return NextResponse.json({ error: 'Not configured' }, { status: 503 }); }
  const { data: rule, error } = await db.from('automations').select('*').eq('hook_token_hash', hash).eq('trigger', 'webhook').eq('enabled', true).maybeSingle();
  if (error || !rule) return notFound();

  const fallbackKey = createHash('sha256').update(raw).digest('hex').slice(0, 32);
  const e = webhookEvent(rule.workspace_id, body, fallbackKey, new Date());
  try {
    const r = await runWebhookEvent(db, rule as Rule & { signing_secret: string; created_by: string | null }, e);
    return NextResponse.json({ ok: r.status !== 'failed', status: r.status, run: r.runId });
  } catch {
    return NextResponse.json({ error: 'Run failed' }, { status: 500 });
  }
}
