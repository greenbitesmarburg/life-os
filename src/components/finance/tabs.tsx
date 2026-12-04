'use client';
import * as React from 'react';
import { Pause, Play, Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import { budgetVsActual } from '@/lib/domain/finance';
import { fmtMoney, parseAmount } from '@/lib/domain/money';
import { daysUntil, fmtDate } from '@/lib/domain/dates';
import { billingDates } from '@/lib/domain/recurrence';
import { FREQUENCY_LABEL, monthlyCost } from '@/lib/domain/contracts';
import type { Budget, RecurringTransaction, Transaction } from '@/lib/types';
import { colorVar, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Select } from '@/components/ui/form';
import { Badge, Card, CardHeader, EmptyState, Progress, Skeleton, Stat } from '@/components/ui/misc';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { CategorySelect, MoneyInput, WorkspaceSelect } from '@/components/forms/common';
import { TxRow, TransactionDetail, useTxActions } from './transactions';
import { addMonths } from 'date-fns';

export function OpenItemsTab({ txs, openId, onOpen }: { txs: Transaction[] | undefined; openId: string | null; onOpen: (id: string | null) => void }) {
  const actions = useTxActions();
  if (!txs) return <Skeleton className="h-96" />;
  const open = txs.filter((t) => t.status === 'open').sort((a, b) => (a.due_date ?? a.booking_date).localeCompare(b.due_date ?? b.booking_date));
  const payables = open.filter((t) => t.kind === 'expense');
  const receivables = open.filter((t) => t.kind === 'income');
  const sum = (l: Transaction[]) => l.reduce((s, t) => s + Number(t.amount), 0);
  const overdue = (l: Transaction[]) => l.filter((t) => daysUntil(t.due_date ?? t.booking_date) < 0);
  const detail = txs.find((t) => t.id === openId) ?? null;
  const Section = ({ title, list, kind }: { title: string; list: Transaction[]; kind: 'payable' | 'receivable' }) => (
    <Card className="overflow-hidden">
      <CardHeader title={title} subtitle={`${list.length} open · ${fmtMoney(sum(list))}${overdue(list).length ? ` · ${overdue(list).length} overdue` : ''}`} />
      {list.length === 0 ? <p className="px-4 pb-4 text-sm text-muted-foreground">{kind === 'payable' ? 'No unpaid bills.' : 'Nobody owes you money right now.'}</p> : (
        <ul className="border-t">{list.map((t) => <TxRow key={t.id} t={t} highlight={t.id === openId} onOpen={() => onOpen(t.id)} onEdit={() => actions.edit(t)} onPaid={() => actions.markPaid(t)} onDelete={() => actions.remove(t)} />)}</ul>
      )}
    </Card>
  );
  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card className="p-4"><Stat label="To pay" value={fmtMoney(sum(payables))} /></Card>
        <Card className="p-4"><Stat label="Overdue payables" value={fmtMoney(sum(overdue(payables)))} tone={overdue(payables).length ? 'bad' : 'neutral'} /></Card>
        <Card className="p-4"><Stat label="To receive" value={fmtMoney(sum(receivables))} /></Card>
        <Card className="p-4"><Stat label="Late receivables" value={fmtMoney(sum(overdue(receivables)))} tone={overdue(receivables).length ? 'bad' : 'neutral'} /></Card>
      </div>
      <Section title="Payables" list={payables} kind="payable" />
      <Section title="Receivables" list={receivables} kind="receivable" />
      <TransactionDetail tx={detail} onClose={() => onOpen(null)} />
    </div>
  );
}

export function RecurringTab() {
  const { workspace, selected, categories } = useApp();
  const invalidate = useInvalidate();
  const { data, isLoading } = useRows<RecurringTransaction>('recurring_transactions', { build: (q) => q.order('counterparty') });
  if (isLoading && !data) return <Skeleton className="h-64" />;
  const list = data ?? [];
  const active = list.filter((r) => r.active);
  const outMonthly = active.filter((r) => r.kind === 'expense').reduce((s, r) => s + monthlyCost(r.amount, r.frequency), 0);
  const inMonthly = active.filter((r) => r.kind === 'income').reduce((s, r) => s + monthlyCost(r.amount, r.frequency), 0);

  async function toggle(r: RecurringTransaction) {
    const { error } = await supabase().from('recurring_transactions').update({ active: !r.active }).eq('id', r.id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('recurring_transactions');
    toast.success(r.active ? 'Paused — no new payments will be booked' : 'Resumed');
  }
  async function remove(r: RecurringTransaction) {
    if (!confirm(`Stop and delete the recurring ${r.kind} “${r.counterparty}”? Already booked payments are kept.`)) return;
    const { error } = await supabase().from('recurring_transactions').delete().eq('id', r.id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('recurring_transactions', 'transactions');
  }

  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
        <Card className="p-4"><Stat label="Recurring expenses / month" value={fmtMoney(outMonthly)} /></Card>
        <Card className="p-4"><Stat label="Recurring income / month" value={fmtMoney(inMonthly)} tone="good" /></Card>
        <Card className="p-4"><Stat label="Structural surplus" value={fmtMoney(inMonthly - outMonthly, 'EUR', { sign: true })} tone={inMonthly - outMonthly >= 0 ? 'good' : 'bad'} /></Card>
      </div>
      {list.length === 0 ? <EmptyState title="No recurring payments" body="When you add a transaction, tick “Repeats” — or add a contract and let it book its payments." /> : (
        <Card className="overflow-hidden">
          <ul>
            {list.map((r) => {
              const next = r.active ? billingDates(r.frequency, r.start_date, addMonths(new Date(), 13), r.end_date, r.generated_until ?? undefined)[0] : null;
              const ws = workspace(r.workspace_id);
              return (
                <li key={r.id} className={`flex items-center gap-3 border-b px-4 py-3 last:border-0 ${r.active ? '' : 'opacity-60'}`}>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm">{r.counterparty}{r.contract_id && <Badge tone="lavender" className="ml-2">contract</Badge>}</p>
                    <p className="text-xs text-muted-foreground">
                      {FREQUENCY_LABEL[r.frequency]} · {categories.find((c) => c.id === r.category_id)?.name ?? 'No category'}
                      {next ? ` · next ${fmtDate(next)}` : r.active ? ' · ended' : ' · paused'}
                      {r.end_date && next ? ` · last ${fmtDate(r.end_date)}` : ''}
                      {!r.auto_paid && ' · booked as open bill'}
                      {selected === 'all' && ws && <> · <span className="inline-block size-1.5 rounded-full align-middle" style={{ background: colorVar(ws.color) }} /> {ws.name}</>}
                    </p>
                  </div>
                  <span className={`text-sm tabular-nums ${r.kind === 'income' ? 'text-success' : ''}`}>{fmtMoney(r.kind === 'income' ? r.amount : -r.amount, r.currency, { sign: true })}</span>
                  <Button size="icon-sm" variant="ghost" onClick={() => toggle(r)} aria-label={r.active ? 'Pause' : 'Resume'}>{r.active ? <Pause /> : <Play />}</Button>
                  <Button size="icon-sm" variant="ghost" onClick={() => remove(r)} aria-label="Delete"><Trash2 /></Button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      <p className="text-xs text-muted-foreground">Payments are booked automatically once per day (or when you open the app), each date only once. Direct debits are booked as paid on their date; bills you pay yourself appear as open in Payables a month before their deadline — add the receipt to mark them paid.</p>
    </div>
  );
}

export function BudgetsTab({ txs }: { txs: Transaction[] | undefined }) {
  const { categories, workspace, selected, defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const { data: budgets } = useRows<Budget>('budgets');
  const [open, setOpen] = React.useState(false);
  const [ws, setWs] = React.useState(defaultWorkspaceId);
  const [cat, setCat] = React.useState<string | null>(null);
  const [amount, setAmount] = React.useState('');
  const [period, setPeriod] = React.useState<'monthly' | 'yearly'>('monthly');
  if (!budgets || !txs) return <Skeleton className="h-64" />;
  const lines = budgetVsActual(budgets, txs, categories);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const amt = parseAmount(amount);
    if (!amt || amt <= 0) return toast.error('Enter a budget amount.');
    const { error } = await supabase().from('budgets').upsert({ workspace_id: ws, category_id: cat, amount: amt, period }, { onConflict: 'workspace_id,category_id,period' });
    if (error) return toast.error(errorMessage(error));
    void invalidate('budgets');
    setOpen(false); setAmount(''); setCat(null);
    toast.success('Budget saved');
  }
  async function remove(id: string) {
    const { error } = await supabase().from('budgets').delete().eq('id', id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('budgets');
  }

  return (
    <div className="grid gap-4">
      <div className="flex justify-end"><Button size="sm" onClick={() => setOpen(true)}><Plus />New budget</Button></div>
      {lines.length === 0 ? <EmptyState title="No budgets" body="Set a monthly limit for groceries, marketing or your total spending and see how you're tracking." /> : (
        <div className="grid gap-3 md:grid-cols-2">
          {lines.map((b) => (
            <Card key={b.budget.id} className="p-4">
              <div className="mb-2 flex items-start justify-between gap-2">
                <div>
                  <p className="text-sm font-medium">{b.name}</p>
                  <p className="text-xs text-muted-foreground">{b.budget.period === 'monthly' ? 'This month' : 'This year'}{selected === 'all' ? ` · ${workspace(b.budget.workspace_id)?.name}` : ''}</p>
                </div>
                <Button size="icon-sm" variant="ghost" onClick={() => remove(b.budget.id)} aria-label={`Delete budget ${b.name}`}><Trash2 /></Button>
              </div>
              <Progress value={b.pct} tone={b.state === 'over' ? 'danger' : b.state === 'warn' ? 'warn' : 'primary'} label={b.name} />
              <div className="mt-2 flex justify-between text-sm">
                <span className="tabular-nums">{fmtMoney(b.spent)} of {fmtMoney(b.limit)}</span>
                <span className={b.state === 'over' ? 'text-destructive' : 'text-muted-foreground'}>{b.state === 'over' ? `${fmtMoney(b.spent - b.limit)} over` : `${fmtMoney(b.limit - b.spent)} left`}</span>
              </div>
            </Card>
          ))}
        </div>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent title="New budget" description="Budgets compare paid expenses against a monthly or yearly limit.">
          <form onSubmit={save} className="grid gap-3">
            <WorkspaceSelect value={ws} onChange={(v) => { setWs(v); setCat(null); }} id="b-ws" />
            <CategorySelect workspaceId={ws} scope="finance" financeKind="expense" value={cat} onChange={setCat} id="b-cat" label="Category (empty = all spending)" />
            <div className="grid grid-cols-2 gap-3">
              <Field label="Limit" htmlFor="b-amt"><MoneyInput id="b-amt" required value={amount} onChange={setAmount} /></Field>
              <Field label="Period" htmlFor="b-per"><Select id="b-per" value={period} onChange={(e) => setPeriod(e.target.value as 'monthly' | 'yearly')}><option value="monthly">Monthly</option><option value="yearly">Yearly</option></Select></Field>
            </div>
            <DialogFooter><Button type="submit">Save budget</Button></DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
