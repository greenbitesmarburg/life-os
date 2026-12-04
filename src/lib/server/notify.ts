import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { addDays } from 'date-fns';
import { computeNotifications, DEFAULT_PREFS, type NotificationDraft } from '@/lib/domain/notifications';
import { materializeDue } from './recurring';
import type { AppNotification, CalEvent, Contract, NotificationPrefs, RecurringTransaction, Task, Transaction } from '@/lib/types';

/**
 * Computes reminders for one user and stores new ones. Works with the user's own client (RLS) or the
 * service-role client from cron — therefore every query is explicitly limited to the user's workspaces.
 */
export async function syncNotifications(db: SupabaseClient, userId: string): Promise<{ created: AppNotification[]; drafts: NotificationDraft[]; prefs: NotificationPrefs }> {
  const [{ data: profile }, { data: members }] = await Promise.all([
    db.from('profiles').select('notification_prefs').eq('id', userId).single(),
    db.from('workspace_members').select('workspace_id, workspaces!inner(archived)').eq('user_id', userId),
  ]);
  const prefs: NotificationPrefs = { ...DEFAULT_PREFS, ...(profile?.notification_prefs ?? {}) };
  const ws = (members ?? []).filter((m) => !(m as unknown as { workspaces: { archived: boolean } }).workspaces.archived).map((m) => m.workspace_id as string);
  if (!ws.length) return { created: [], drafts: [], prefs };

  const horizon = addDays(new Date(), 60).toISOString();
  const [tasks, events, txs, contracts, recurring] = await Promise.all([
    db.from('tasks').select('*').in('workspace_id', ws).neq('status', 'done').not('due_at', 'is', null).lte('due_at', horizon),
    db.from('events').select('*').in('workspace_id', ws).or(`recurrence.not.is.null,start_at.gte.${new Date(Date.now() - 86400000).toISOString()}`),
    db.from('transactions').select('*').in('workspace_id', ws).eq('status', 'open'),
    db.from('contracts').select('*').in('workspace_id', ws).in('status', ['active', 'cancellation_planned']),
    db.from('recurring_transactions').select('*').in('workspace_id', ws).eq('active', true),
  ]);
  // book due recurring payments first so they show up as payables/payments
  await materializeDue(db, (recurring.data ?? []) as RecurringTransaction[]);

  if (!prefs.in_app && !prefs.email && !prefs.browser) return { created: [], drafts: [], prefs };
  const drafts = computeNotifications({
    tasks: (tasks.data ?? []) as Task[], events: (events.data ?? []) as CalEvent[], transactions: (txs.data ?? []) as Transaction[], contracts: (contracts.data ?? []) as Contract[],
  }, prefs);
  if (!drafts.length) return { created: [], drafts, prefs };
  const { data: created, error } = await db
    .from('notifications')
    .upsert(drafts.map((d) => ({ ...d, user_id: userId })), { onConflict: 'user_id,dedupe_key', ignoreDuplicates: true })
    .select();
  if (error) throw error;
  return { created: (created ?? []) as AppNotification[], drafts, prefs };
}
