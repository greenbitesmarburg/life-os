import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { billingDates } from '@/lib/domain/recurrence';
import { today } from '@/lib/domain/dates';
import type { RecurringTransaction } from '@/lib/types';

/** Server twin of actions.materializeRecurring — idempotent thanks to the (recurring_id, booking_date) unique index. */
export async function materializeDue(db: SupabaseClient, templates: RecurringTransaction[]): Promise<number> {
  let created = 0;
  for (const r of templates) {
    if (!r.active) continue;
    const dates = billingDates(r.frequency, r.start_date, today(), r.end_date, r.generated_until).slice(-36);
    if (!dates.length) continue;
    for (const day of dates) {
      const { error } = await db.from('transactions').insert({
        workspace_id: r.workspace_id, kind: r.kind, status: r.auto_paid ? 'paid' : 'open', amount: r.amount, currency: r.currency,
        booking_date: day, due_date: day, counterparty: r.counterparty, description: r.description, category_id: r.category_id,
        account_id: r.account_id, payment_method: r.payment_method, recurring_id: r.id, contract_id: r.contract_id, source: 'recurring',
      });
      if (!error) created++;
      else if (error.code !== '23505') throw error;
    }
    await db.from('recurring_transactions').update({ generated_until: dates[dates.length - 1] }).eq('id', r.id);
  }
  return created;
}
