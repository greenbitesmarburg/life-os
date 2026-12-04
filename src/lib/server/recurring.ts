import 'server-only';
import type { SupabaseClient } from '@supabase/supabase-js';
import { billingDates } from '@/lib/domain/recurrence';
import { addDays } from 'date-fns';
import { today } from '@/lib/domain/dates';
import type { RecurringTransaction } from '@/lib/types';

/**
 * Books due instances of recurring payments — idempotent thanks to the (recurring_id, booking_date) unique index.
 * Auto-paid series (direct debits) are booked on their date as paid. Bills that must be paid by hand are booked
 * 31 days ahead as open, so the next one shows up in Payables and reminders before its deadline.
 */
export async function materializeDue(db: SupabaseClient, templates: RecurringTransaction[]): Promise<number> {
  let created = 0;
  for (const r of templates) {
    if (!r.active) continue;
    const dates = billingDates(r.frequency, r.start_date, r.auto_paid ? today() : addDays(today(), 31), r.end_date, r.generated_until).slice(-36);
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
