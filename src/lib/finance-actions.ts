'use client';
import { supabase } from './supabase/client';
import type { PaymentMethod, Transaction, TxKind } from './types';
import { iso, today } from './domain/dates';
import { seriesEndDate, type RepeatFrequency, type SeriesEnd } from './domain/recurrence';
import { linkDocument } from './actions';

export interface RepeatChoice { frequency: RepeatFrequency | 'none'; end: SeriesEnd }
export const ONE_TIME: RepeatChoice = { frequency: 'none', end: { mode: 'never' } };

/**
 * Creates the recurring template for a payment series. The series runs on `firstDate` (the deadline of the
 * first bill), and the caller books that first payment itself, so `generated_until` starts there.
 */
export async function createSeries(p: {
  workspace_id: string; kind: Exclude<TxKind, 'transfer'>; amount: number; counterparty: string; description: string | null;
  category_id: string | null; account_id: string | null; payment_method: PaymentMethod | null; contract_id?: string | null;
  firstDate: string; open: boolean; repeat: RepeatChoice;
}): Promise<string> {
  if (p.repeat.frequency === 'none') throw new Error('Not a recurring payment');
  const end = seriesEndDate(p.repeat.frequency, p.firstDate, p.repeat.end);
  if (end && end < p.firstDate) throw new Error('The end date is before the first payment.');
  const { data, error } = await supabase().from('recurring_transactions').insert({
    workspace_id: p.workspace_id, kind: p.kind, counterparty: p.counterparty, description: p.description, amount: p.amount,
    category_id: p.category_id, account_id: p.account_id, payment_method: p.payment_method, contract_id: p.contract_id ?? null,
    frequency: p.repeat.frequency, start_date: p.firstDate, end_date: end, auto_paid: !p.open, generated_until: p.firstDate,
  }).select('id').single();
  if (error) throw error;
  return data.id as string;
}

/** Settles an open bill/receivable (e.g. from a payment receipt) and attaches the receipt document. */
export async function settleWithReceipt(tx: Pick<Transaction, 'id'>, documentId?: string | null, paidOn?: string | null): Promise<void> {
  const { error } = await supabase().from('transactions').update({ status: 'paid', paid_at: paidOn && paidOn <= iso(today()) ? paidOn : iso(today()) }).eq('id', tx.id);
  if (error) throw error;
  if (documentId) await linkDocument(documentId, { transaction_id: tx.id });
}
