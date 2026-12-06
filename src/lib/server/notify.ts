import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { addDays } from 'date-fns';
import { computeNotifications, DEFAULT_PREFS, type NotificationDraft } from '@/lib/domain/notifications';
import { lifeNotifications } from '@/lib/domain/life';
import { materializeDue } from './recurring';
import { memberships } from './access';
import type { AppNotification, CalEvent, Contact, Contract, GoalMilestone, LifeGoal, NotificationPrefs, OwnedItem, RecurringTransaction, Task, Transaction } from '@/lib/types';

/**
 * Computes reminders for one user and stores new ones. Works with the user's own client (RLS) or the
 * service-role client from cron — therefore every query is explicitly limited to the user's workspaces.
 */
export async function syncNotifications(db: SupabaseClient, userId: string): Promise<{ created: AppNotification[]; drafts: NotificationDraft[]; prefs: NotificationPrefs }> {
  const [{ data: profile }, mem] = await Promise.all([
    db.from('profiles').select('notification_prefs').eq('id', userId).single(),
    memberships(db, userId),
  ]);
  const prefs: NotificationPrefs = { ...DEFAULT_PREFS, ...(profile?.notification_prefs ?? {}) };
  const ws = mem.all;
  if (!ws.length) return { created: [], drafts: [], prefs };
  // reminders only from areas the member may see (migration 011 roles); `in('workspace_id', [])` would match nothing
  const none = ['00000000-0000-0000-0000-000000000000'];
  const area = (a: Parameters<typeof mem.can>[0]) => { const l = mem.can(a); return l.length ? l : none; };

  const horizon = addDays(new Date(), 60).toISOString();
  const [tasks, events, txs, contracts, recurring] = await Promise.all([
    db.from('tasks').select('*').in('workspace_id', area('planning')).neq('status', 'done').not('due_at', 'is', null).lte('due_at', horizon),
    db.from('events').select('*').in('workspace_id', area('planning')).or(`recurrence.not.is.null,start_at.gte.${new Date(Date.now() - 86400000).toISOString()}`),
    db.from('transactions').select('*').in('workspace_id', area('finance')).eq('status', 'open'),
    db.from('contracts').select('*').in('workspace_id', area('contracts')).in('status', ['active', 'cancellation_planned']),
    db.from('recurring_transactions').select('*').in('workspace_id', area('finance')).eq('active', true),
  ]);
  // book due recurring payments first so they show up as payables/payments
  await materializeDue(db, (recurring.data ?? []) as RecurringTransaction[]);

  if (!prefs.in_app && !prefs.email && !prefs.browser) return { created: [], drafts: [], prefs };
  const drafts = computeNotifications({
    tasks: (tasks.data ?? []) as Task[], events: (events.data ?? []) as CalEvent[], transactions: (txs.data ?? []) as Transaction[], contracts: (contracts.data ?? []) as Contract[],
  }, prefs);
  drafts.push(...await lifeDrafts(db, ws, area('crm')));
  if (!drafts.length) return { created: [], drafts, prefs };
  const { data: created, error } = await db
    .from('notifications')
    .upsert(drafts.map((d) => ({ ...d, user_id: userId })), { onConflict: 'user_id,dedupe_key', ignoreDuplicates: true })
    .select();
  if (error) throw error;
  return { created: (created ?? []) as AppNotification[], drafts, prefs };
}

/** Birthdays, warranties, maintenance and milestones (migration 007). Returns nothing until that migration has run. */
async function lifeDrafts(db: SupabaseClient, ws: string[], crmWs: string[]): Promise<NotificationDraft[]> {
  const [contacts, items, goals, milestones] = await Promise.all([
    db.from('contacts').select('*').in('workspace_id', crmWs).eq('archived', false).not('birthday_month', 'is', null),
    db.from('owned_items').select('*').in('workspace_id', ws).eq('archived', false),
    db.from('life_goals').select('*').in('workspace_id', ws).eq('status', 'active'),
    db.from('goal_milestones').select('*').in('workspace_id', ws).is('done_at', null).not('due_date', 'is', null),
  ]);
  if (contacts.error || items.error || goals.error || milestones.error) return [];
  return lifeNotifications({ contacts: contacts.data as Contact[], items: items.data as OwnedItem[], goals: goals.data as LifeGoal[], milestones: milestones.data as GoalMilestone[] });
}
