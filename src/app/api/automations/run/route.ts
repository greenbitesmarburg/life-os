import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { supabaseAdmin, supabaseServer } from '@/lib/supabase/server';
import { previewRule, runAutomations } from '@/lib/server/automations';
import type { Rule } from '@/lib/domain/automation';

export const runtime = 'nodejs';
export const maxDuration = 60;

const RuleShape = z.object({
  id: z.string().uuid().optional(),
  workspace_id: z.string().uuid(),
  name: z.string().max(120).default('Preview'),
  trigger: z.enum(['bill_due', 'bill_overdue', 'invoice_overdue', 'contract_deadline', 'task_overdue', 'document_added', 'schedule', 'webhook']),
  params: z.record(z.string(), z.unknown()).default({}),
  conditions: z.array(z.object({ field: z.enum(['amount', 'counterparty', 'title', 'doc_type', 'category', 'priority']), op: z.enum(['gte', 'lte', 'eq', 'contains', 'not_contains']), value: z.union([z.string(), z.number()]) })).max(10).default([]),
  last_run_at: z.string().nullable().default(null),
  created_at: z.string().optional(),
});
const Body = z.object({ ruleId: z.string().uuid().optional(), preview: RuleShape.optional() });

const recent = new Map<string, number[]>();
function allowed(userId: string, max = 6) {
  const now = Date.now();
  const list = (recent.get(userId) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= max) return false;
  list.push(now); recent.set(userId, list);
  return true;
}

/**
 * Preview (dry run, as the user: shows which events would fire) or run the user's rules now. Running needs the
 * service-role key because actions notify all workspace members; it is limited to workspaces the user can edit.
 */
export async function POST(req: NextRequest) {
  const db = await supabaseServer();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });
  const parsed = Body.safeParse(await req.json().catch(() => ({})));
  if (!parsed.success) return NextResponse.json({ error: 'Invalid request' }, { status: 400 });

  if (parsed.data.preview) {
    const p = parsed.data.preview;
    if (p.trigger === 'webhook') return NextResponse.json({ events: [], note: 'Webhook rules run when the webhook is called.' });
    try {
      const events = await previewRule(db, { ...p, enabled: true, actions: [] } as unknown as Rule);
      return NextResponse.json({ events });
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : 'Preview failed' }, { status: 500 });
    }
  }

  if (!allowed(user.id)) return NextResponse.json({ error: 'Too many runs — wait a minute.' }, { status: 429 });
  const { data: mem } = await db.from('workspace_members').select('workspace_id').eq('user_id', user.id).in('role', ['owner', 'editor']);
  const writable = (mem ?? []).map((m) => m.workspace_id as string);
  if (parsed.data.ruleId) {
    const { data: rule } = await db.from('automations').select('id, workspace_id').eq('id', parsed.data.ruleId).maybeSingle();
    if (!rule || !writable.includes(rule.workspace_id)) return NextResponse.json({ error: 'Rule not found' }, { status: 404 });
  }
  if (!writable.length) return NextResponse.json({ error: 'You can’t edit any workspace.' }, { status: 403 });
  let admin;
  try { admin = supabaseAdmin(); } catch { return NextResponse.json({ error: 'Running automations needs SUPABASE_SERVICE_ROLE_KEY on the server (see DEPLOY.md). The daily job uses it too.', code: 'not_configured' }, { status: 503 }); }
  try {
    const summary = await runAutomations(admin, { workspaceIds: writable, ruleIds: parsed.data.ruleId ? [parsed.data.ruleId] : undefined, manual: true });
    if (summary.missing) return NextResponse.json({ error: 'Run the SQL migration 20261208000009_automations.sql first.', code: 'migration' }, { status: 501 });
    return NextResponse.json(summary);
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Run failed' }, { status: 500 });
  }
}
