import { INTEGRATION_COLUMNS } from '@/lib/domain/integrations';
import { NextResponse } from 'next/server';
import { supabaseServer } from '@/lib/supabase/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const TABLES = [
  'workspaces', 'workspace_members', 'categories', 'accounts', 'projects', 'tasks', 'events', 'contracts',
  'recurring_transactions', 'transactions', 'budgets', 'document_folders', 'documents', 'document_links', 'inbox_items', 'notifications',
  // Phase 2 (migration 005) — skipped if that migration hasn't been run yet
  'balance_items', 'net_worth_snapshots', 'savings_goals', 'goal_contributions', 'audit_log', 'ai_usage',
  // migration 007 (life)
  'life_goals', 'goal_milestones', 'habits', 'habit_logs', 'contacts', 'owned_items', 'focus_sessions',
  // migration 009 (automations)
  'automations', 'automation_runs', 'drafts',
  // migration 010 (integrations) — connection settings and the mail import log; never tokens or sync state
  'integrations', 'mail_imports',
  // migration 011 (business) — invitations without the link hash
  'deals', 'crm_activities', 'kpi_targets', 'workspace_invites',
] as const;
const OPTIONAL = new Set<string>(['balance_items', 'net_worth_snapshots', 'savings_goals', 'goal_contributions', 'audit_log', 'ai_usage',
  'life_goals', 'goal_milestones', 'habits', 'habit_logs', 'contacts', 'owned_items', 'focus_sessions', 'automations', 'automation_runs', 'drafts', 'integrations', 'mail_imports',
  'deals', 'crm_activities', 'kpi_targets', 'workspace_invites']);
const ORDER: Record<string, string> = { net_worth_snapshots: 'month', workspace_members: 'created_at', ai_usage: 'day', habit_logs: 'day' };

/**
 * GDPR data export (Art. 15/20): everything the signed-in user can read, as one JSON file.
 * Runs as the user (RLS applies). Original documents are included as signed links valid for 7 days.
 */
export async function GET() {
  const db = await supabaseServer();
  const { data: { user } } = await db.auth.getUser();
  if (!user) return NextResponse.json({ error: 'Not signed in' }, { status: 401 });

  const out: Record<string, unknown> = {
    exported_at: new Date().toISOString(),
    format: 'life-os-export/1',
    user: { id: user.id, email: user.email, created_at: user.created_at },
  };
  const { data: profile } = await db.from('profiles').select('*').eq('id', user.id).single();
  out.profile = profile;

  // documents: everything except the search index; versions and explanations exist after migration 008
  const DOC_COLS = 'id, workspace_id, folder_id, title, doc_type, storage_path, file_name, mime_type, size_bytes, sha256, tags, document_date, ocr_text, ocr_engine, language, summary, translation, extracted, ai_confidence, ai_provider, created_at, updated_at';
  const docV8 = !(await db.from('documents').select('replaces_id').limit(1)).error;

  tables: for (const t of TABLES) {
    const rows: unknown[] = [];
    // page through in chunks of 1000 (PostgREST default max)
    for (let from = 0; ; from += 1000) {
      // automations: no webhook secrets in an export file
      const sel = t === 'documents' ? (docV8 ? `${DOC_COLS}, replaces_id, superseded_by, version, explanation` : DOC_COLS)
        : t === 'automations' ? 'id, workspace_id, name, enabled, trigger, params, conditions, actions, last_run_at, created_by, created_at, updated_at'
        : t === 'integrations' ? INTEGRATION_COLUMNS
        : t === 'workspace_invites' ? 'id, workspace_id, email, role, access, invited_by, expires_at, accepted_at, accepted_by, created_at' : '*';
      const { data, error } = await db.from(t).select(sel).order(ORDER[t] ?? 'id').range(from, from + 999);
      if (error && OPTIONAL.has(t) && /does not exist|could not find the table/i.test(error.message)) continue tables;
      if (error) return NextResponse.json({ error: `${t}: ${error.message}` }, { status: 500 });
      rows.push(...(data ?? []));
      if (!data || data.length < 1000) break;
    }
    out[t] = rows;
  }

  const docs = out.documents as { storage_path: string }[];
  const links: Record<string, string> = {};
  for (let i = 0; i < docs.length; i += 100) {
    const { data } = await db.storage.from('documents').createSignedUrls(docs.slice(i, i + 100).map((d) => d.storage_path), 7 * 24 * 3600);
    data?.forEach((s) => { if (s.path && s.signedUrl) links[s.path] = s.signedUrl; });
  }
  out.document_files = { note: 'Download links for your original files, valid for 7 days from export.', links };

  return new NextResponse(JSON.stringify(out, null, 2), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-disposition': `attachment; filename="life-os-export-${new Date().toISOString().slice(0, 10)}.json"`,
      'cache-control': 'no-store',
    },
  });
}
