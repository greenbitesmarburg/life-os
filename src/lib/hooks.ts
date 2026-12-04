'use client';
import { addDays, subMonths } from 'date-fns';
import { useRows } from './data';
import { iso, today } from './domain/dates';
import type { Budget, CalEvent, Contract, RecurringTransaction, Task, Transaction } from './types';

export function useOpenTasks() {
  return useRows<Task>('tasks', { key: 'open', build: (q) => q.neq('status', 'done').is('parent_id', null).order('position') });
}

/** Everything the agenda/calendar needs, for a date window. */
export function useAgendaSources(from: Date, to: Date) {
  const f = from.toISOString();
  const t = to.toISOString();
  const tasks = useRows<Task>('tasks', { key: `due:${f}:${t}`, build: (q) => q.not('due_at', 'is', null).lte('due_at', t).or(`due_at.gte.${f},status.neq.done`) });
  const events = useRows<CalEvent>('events', { key: `range:${f}:${t}`, build: (q) => q.lte('start_at', t).or(`recurrence.not.is.null,end_at.gte.${f},start_at.gte.${f}`) });
  const transactions = useRows<Transaction>('transactions', { key: 'open', build: (q) => q.eq('status', 'open') });
  const recurring = useRows<RecurringTransaction>('recurring_transactions', { build: (q) => q.eq('active', true) });
  const contracts = useRows<Contract>('contracts', { build: (q) => q.in('status', ['active', 'cancellation_planned', 'cancellation_sent']) });
  return {
    loading: !tasks.data || !events.data || !transactions.data || !recurring.data || !contracts.data,
    error: tasks.error ?? events.error ?? transactions.error ?? recurring.error ?? contracts.error,
    data: { tasks: tasks.data ?? [], events: events.data ?? [], transactions: transactions.data ?? [], recurring: recurring.data ?? [], contracts: contracts.data ?? [] },
  };
}

/** Transactions of the last N months plus every open item. */
export function useFinanceData(months = 12) {
  const since = iso(subMonths(today(), months));
  const txs = useRows<Transaction>('transactions', { key: `since:${since}`, build: (q) => q.or(`booking_date.gte.${since},status.eq.open,paid_at.gte.${since}`).order('booking_date', { ascending: false }).limit(5000) });
  const budgets = useRows<Budget>('budgets');
  return { txs, budgets };
}

export function useContracts() {
  return useRows<Contract>('contracts', { build: (q) => q.order('partner') });
}

export const weekAhead = () => ({ from: addDays(today(), -1), to: addDays(today(), 8) });
