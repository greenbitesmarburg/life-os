'use client';
import * as React from 'react';
import Papa from 'papaparse';
import useSWR from 'swr';
import { AlertTriangle, CalendarClock, Download, Info, Repeat, Sparkles, TrendingDown, TrendingUp } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import type { Budget, RecurringTransaction, Transaction } from '@/lib/types';
import { fmtMoney } from '@/lib/domain/money';
import { fmtDate, iso, today } from '@/lib/domain/dates';
import { budgetVsActual } from '@/lib/domain/finance';
import { FREQUENCY_LABEL } from '@/lib/domain/contracts';
import { accountantRows, anomalies, detectRecurring, financialHealth, forecast, normName, subscriptionFlags, totalBalance, vatPeriods, vatSummary, type DetectedRecurring } from '@/lib/domain/insights';
import { cn, colorVar, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Badge, Card, CardHeader, EmptyState, Progress, Skeleton, Stat } from '@/components/ui/misc';
import { ForecastChart } from '@/components/charts';

/** Paid amounts per workspace across the whole history (paged, so balances are exact beyond the 1000-row API limit). */
function usePaidTotals() {
  const { scope } = useApp();
  return useSWR(['transactions', scope.join(','), 'paid-totals'], async () => {
    const rows: Pick<Transaction, 'workspace_id' | 'kind' | 'amount' | 'status'>[] = [];
    for (let from = 0; from < 200_000; from += 1000) {
      const { data, error } = await supabase().from('transactions').select('workspace_id, kind, amount, status').in('workspace_id', scope.length ? scope : ['-']).eq('status', 'paid').order('id').range(from, from + 999);
      if (error) throw error;
      rows.push(...(data ?? []) as typeof rows);
      if (!data || data.length < 1000) break;
    }
    return rows;
  });
}

export function InsightsTab({ txs, budgets, onOpenTx }: { txs: Transaction[] | undefined; budgets: Budget[] | undefined; onOpenTx: (id: string) => void }) {
  const { workspaces, scope, accounts, categories, workspace } = useApp();
  const recurring = useRows<RecurringTransaction>('recurring_transactions');
  const paid = usePaidTotals();
  const [horizon, setHorizon] = React.useState<30 | 60 | 90>(30);

  const wsInScope = workspaces.filter((w) => scope.includes(w.id));
  const balanceOf = React.useCallback((wsIds: string[]) => totalBalance(
    accounts.filter((a) => wsIds.includes(a.workspace_id) && !a.archived).map((a) => Number(a.opening_balance)),
    (paid.data ?? []).filter((t) => wsIds.includes(t.workspace_id)),
  ), [accounts, paid.data]);

  const data = React.useMemo(() => {
    if (!txs || !recurring.data || !paid.data) return null;
    const balance = balanceOf(scope);
    const detected = detectRecurring(txs, recurring.data);
    return {
      balance,
      fc: forecast(balance, txs, recurring.data, horizon),
      detected,
      flags: subscriptionFlags(recurring.data, detected, categories),
      anomalies: anomalies(txs, categories),
      budgetAlerts: budgetVsActual(budgets ?? [], txs, categories).filter((b) => b.state !== 'ok'),
    };
  }, [txs, recurring.data, paid.data, budgets, categories, horizon, scope, balanceOf]);

  if (paid.error || recurring.error) return <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{errorMessage(paid.error ?? recurring.error)}</p>;
  if (!data || !txs) return <div className="grid gap-4"><Skeleton className="h-40" /><Skeleton className="h-72" /><Skeleton className="h-64" /></div>;
  const { fc } = data;
  const subsMonthly = (recurring.data ?? []).filter((r) => r.active && r.kind === 'expense').reduce((s, r) => s + monthlyOf(r), 0) + data.detected.filter((x) => x.kind === 'expense' && !x.stale).reduce((s, x) => s + x.monthly, 0);

  return (
    <div className="grid gap-4">
      {/* financial health per workspace */}
      <div className={cn('grid gap-3', wsInScope.length > 1 && 'md:grid-cols-2')}>
        {wsInScope.map((w) => {
          const wtx = txs.filter((t) => t.workspace_id === w.id);
          const wb = budgetVsActual((budgets ?? []).filter((b) => b.workspace_id === w.id), wtx, categories);
          const h = financialHealth({ txs: wtx, balance: balanceOf([w.id]), business: w.kind === 'business', budgetsOver: wb.filter((b) => b.state === 'over').length, budgetsTotal: wb.length });
          return (
            <Card key={w.id} className="p-4">
              <div className="mb-3 flex items-center gap-3">
                <HealthRing score={h.score} />
                <div className="min-w-0">
                  <p className="flex items-center gap-1.5 text-sm font-medium"><span className="inline-block size-2 rounded-full" style={{ background: colorVar(w.color) }} />{w.name}</p>
                  <p className="text-xs text-muted-foreground">{w.kind === 'business' ? 'Business' : 'Financial'} health · {h.score >= 75 ? 'solid' : h.score >= 50 ? 'okay, with room to improve' : 'needs attention'}</p>
                </div>
              </div>
              <dl className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4">
                {h.metrics.map((m) => (
                  <div key={m.key} title={m.hint}>
                    <dt className="text-[11px] text-muted-foreground">{m.label}</dt>
                    <dd className="text-sm font-medium tabular-nums">{m.value}</dd>
                    <Progress value={m.score / 100} tone={m.score >= 70 ? 'primary' : m.score >= 40 ? 'warn' : 'danger'} label={m.label} className="mt-1 h-1" />
                  </div>
                ))}
              </dl>
            </Card>
          );
        })}
      </div>

      {/* cash-flow forecast */}
      <Card className="overflow-hidden">
        <CardHeader title="Cash-flow forecast" icon={<CalendarClock className="size-4" />} subtitle="Known open items and recurring payments — everyday spending isn't guessed."
          action={<div role="radiogroup" aria-label="Forecast horizon" className="inline-flex rounded-lg bg-muted p-0.5 text-xs">
            {([30, 60, 90] as const).map((h) => <button key={h} role="radio" aria-checked={horizon === h} onClick={() => setHorizon(h)} className={cn('rounded-md px-2.5 py-1', horizon === h ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground')}>{h} days</button>)}
          </div>} />
        <div className="grid grid-cols-2 gap-3 px-4 pb-2 md:grid-cols-4">
          <Stat label="Balance today" value={fmtMoney(fc.start)} />
          <Stat label={`In ${horizon} days`} value={fmtMoney(fc.end)} tone={fc.end < 0 ? 'bad' : fc.end >= fc.start ? 'good' : 'neutral'} />
          <Stat label="Lowest point" value={fmtMoney(fc.lowest.balance)} hint={fmtDate(fc.lowest.date)} tone={fc.lowest.balance < 0 ? 'bad' : 'neutral'} />
          <Stat label="In / out" value={<span className="text-base"><span className="text-success">+{fmtMoney(fc.inflow)}</span> / −{fmtMoney(fc.outflow)}</span>} />
        </div>
        {fc.lowest.balance < 0 && (
          <p className="mx-4 mb-2 flex items-center gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive"><AlertTriangle className="size-4 shrink-0" />Your balance would go below zero on {fmtDate(fc.lowest.date)}. Consider moving a payment or chasing a receivable.</p>
        )}
        <div className="px-2"><ForecastChart data={fc.points} /></div>
        {fc.events.length > 0 && (
          <ul className="border-t text-sm">
            {fc.events.slice(0, 8).map((e, i) => (
              <li key={i} className="flex items-center gap-3 border-b px-4 py-2 last:border-0">
                <span className="w-20 shrink-0 text-xs text-muted-foreground tabular-nums">{fmtDate(e.date, 'd MMM')}</span>
                <span className="min-w-0 flex-1 truncate">{e.label}</span>
                {e.source !== 'open' && <Badge tone={e.source === 'overdue' ? 'danger' : 'lavender'}>{e.source}</Badge>}
                <span className={cn('tabular-nums', e.amount > 0 && 'text-success')}>{fmtMoney(e.amount, 'EUR', { sign: true })}</span>
              </li>
            ))}
            {fc.events.length > 8 && <li className="px-4 py-2 text-xs text-muted-foreground">+ {fc.events.length - 8} more in the next {horizon} days</li>}
          </ul>
        )}
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* alerts: anomalies + budgets */}
        <Card className="overflow-hidden">
          <CardHeader title="Worth a look" icon={<Sparkles className="size-4" />} subtitle="Unusual spending compared with your own history" />
          {data.anomalies.length + data.budgetAlerts.length === 0 ? <p className="px-4 pb-4 text-sm text-muted-foreground">Nothing unusual this month.</p> : (
            <ul className="border-t">
              {data.budgetAlerts.map((b) => (
                <li key={b.budget.id} className="flex items-start gap-3 border-b px-4 py-3 text-sm last:border-0">
                  <AlertTriangle className={cn('mt-0.5 size-4 shrink-0', b.state === 'over' ? 'text-destructive' : 'text-warning')} />
                  <div className="min-w-0"><p className="font-medium">Budget “{b.name}” {b.state === 'over' ? 'exceeded' : `at ${Math.round(b.pct * 100)} %`}</p><p className="text-xs text-muted-foreground">{fmtMoney(b.spent)} of {fmtMoney(b.limit)}</p></div>
                </li>
              ))}
              {data.anomalies.map((a) => (
                <li key={a.id} className="flex items-start gap-3 border-b px-4 py-3 text-sm last:border-0">
                  {a.kind === 'category_spike' ? <TrendingUp className="mt-0.5 size-4 shrink-0 text-warning" /> : <AlertTriangle className="mt-0.5 size-4 shrink-0 text-warning" />}
                  <div className="min-w-0 flex-1"><p className="font-medium">{a.title}</p><p className="text-xs text-muted-foreground">{a.detail}</p></div>
                  {a.tx_id && <Button size="sm" variant="ghost" onClick={() => onOpenTx(a.tx_id!)}>Open</Button>}
                </li>
              ))}
            </ul>
          )}
        </Card>

        {/* subscriptions */}
        <Card className="overflow-hidden">
          <CardHeader title="Subscriptions & regular payments" icon={<Repeat className="size-4" />} subtitle={`About ${fmtMoney(subsMonthly)} / month · ${fmtMoney(subsMonthly * 12)} / year`} />
          {data.flags.length === 0 && data.detected.length === 0 ? <p className="px-4 pb-4 text-sm text-muted-foreground">No price increases or overlapping subscriptions found.</p> : (
            <ul className="border-t">
              {data.flags.map((f) => (
                <li key={f.key} className="flex items-start gap-3 border-b px-4 py-3 text-sm last:border-0">
                  {f.tone === 'warn' ? <TrendingUp className="mt-0.5 size-4 shrink-0 text-warning" /> : <Info className="mt-0.5 size-4 shrink-0 text-muted-foreground" />}
                  <div className="min-w-0 flex-1"><p className="font-medium">{f.label} <span className="font-normal text-muted-foreground">· {fmtMoney(f.monthly)}/mo</span></p><p className="text-xs text-muted-foreground">{f.reason}</p></div>
                </li>
              ))}
              {data.detected.map((x) => <DetectedRow key={x.key} x={x} txs={txs} />)}
            </ul>
          )}
        </Card>
      </div>

      <VatCard txs={txs} workspaceName={(id) => workspace(id)?.name ?? ''} />
    </div>
  );
}

function monthlyOf(r: RecurringTransaction) {
  const f = { weekly: 52 / 12, monthly: 1, quarterly: 1 / 3, half_yearly: 1 / 6, yearly: 1 / 12 }[r.frequency];
  return Number(r.amount) * f;
}

function HealthRing({ score }: { score: number }) {
  const r = 20, c = 2 * Math.PI * r;
  const tone = score >= 75 ? 'var(--c-sage)' : score >= 50 ? 'var(--c-amber)' : 'var(--destructive)';
  return (
    <div className="relative grid size-14 shrink-0 place-items-center" role="img" aria-label={`Health score ${score} of 100`}>
      <svg viewBox="0 0 48 48" className="absolute inset-0 -rotate-90">
        <circle cx="24" cy="24" r={r} fill="none" stroke="var(--muted)" strokeWidth="5" />
        <circle cx="24" cy="24" r={r} fill="none" stroke={tone} strokeWidth="5" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - score / 100)} className="transition-[stroke-dashoffset] duration-700" />
      </svg>
      <span className="text-sm font-semibold tabular-nums">{score}</span>
    </div>
  );
}

/** A regular payment found in the history; one click turns it into a tracked recurring payment and links the past payments. */
function DetectedRow({ x, txs }: { x: DetectedRecurring; txs: Transaction[] }) {
  const invalidate = useInvalidate();
  const [busy, setBusy] = React.useState(false);
  async function track() {
    setBusy(true);
    try {
      const db = supabase();
      const { data, error } = await db.from('recurring_transactions').insert({
        workspace_id: x.workspace_id, kind: x.kind, counterparty: x.counterparty, amount: x.amount, category_id: x.category_id, account_id: x.account_id,
        frequency: x.frequency, start_date: x.lastDate, generated_until: x.lastDate, auto_paid: true,
      }).select('id').single();
      if (error) throw error;
      const ids = txs.filter((t) => !t.recurring_id && t.status === 'paid' && `${t.workspace_id}|${t.kind}|${normName(t.counterparty)}` === x.key).map((t) => t.id);
      if (ids.length) await db.from('transactions').update({ recurring_id: data.id }).in('id', ids);
      void invalidate('recurring_transactions', 'transactions');
      toast.success(`${x.counterparty} is now tracked as a ${FREQUENCY_LABEL[x.frequency].toLowerCase()} payment`);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }
  return (
    <li className={cn('flex items-center gap-3 border-b px-4 py-3 text-sm last:border-0', x.stale && 'opacity-70')}>
      {x.kind === 'income' ? <TrendingUp className="size-4 shrink-0 text-success" /> : <TrendingDown className="size-4 shrink-0 text-muted-foreground" />}
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium">{x.counterparty} <span className="font-normal text-muted-foreground">· {fmtMoney(x.amount)} {FREQUENCY_LABEL[x.frequency].toLowerCase()}</span></p>
        <p className="text-xs text-muted-foreground">{x.stale ? `Looks ended — last paid ${fmtDate(x.lastDate)}.` : `Found ${x.count} payments · next expected ~${fmtDate(x.nextExpected)}`}{x.priceChange ? ` · price ${x.priceChange > 0 ? '+' : ''}${Math.round(x.priceChange * 100)} %` : ''}</p>
      </div>
      {!x.stale && <Button size="sm" variant="outline" loading={busy} onClick={track}>Track</Button>}
    </li>
  );
}

function VatCard({ txs, workspaceName }: { txs: Transaction[]; workspaceName: (id: string) => string }) {
  const { categories, accounts } = useApp();
  const [year, setYear] = React.useState(today().getFullYear());
  const [mode, setMode] = React.useState<'month' | 'quarter'>('quarter');
  const [exporting, setExporting] = React.useState(false);
  const years = [...new Set([today().getFullYear(), ...txs.map((t) => Number(t.booking_date.slice(0, 4)))])].sort((a, b) => b - a);
  const periods = vatPeriods(year, mode).map((p) => ({ ...p, v: vatSummary(txs, p.from, p.to) }));
  const yearSum = vatSummary(txs, `${year}-01-01`, `${year}-12-31`);
  const hasAny = yearSum.output.vat || yearSum.input.vat;

  async function exportYear() {
    setExporting(true);
    try {
      const yearTx = txs.filter((t) => t.booking_date.startsWith(String(year)));
      const ids = yearTx.map((t) => t.id);
      const linked = new Set<string>();
      for (let i = 0; i < ids.length; i += 200) {
        const { data, error } = await supabase().from('document_links').select('transaction_id').in('transaction_id', ids.slice(i, i + 200));
        if (error) throw error;
        (data ?? []).forEach((l) => l.transaction_id && linked.add(l.transaction_id));
      }
      const rows = accountantRows(yearTx, {
        category: (id) => categories.find((c) => c.id === id)?.name ?? '', account: (id) => accounts.find((a) => a.id === id)?.name ?? '',
        workspace: workspaceName, hasDocument: (id) => linked.has(id),
      });
      // German Excel expects ; as separator and , as decimal mark
      const csv = Papa.unparse(rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k, typeof v === 'number' ? v.toFixed(2).replace('.', ',') : v]))), { delimiter: ';' });
      const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
      const a = document.createElement('a'); a.href = url; a.download = `buchhaltung-${year}-${iso(today())}.csv`; a.click(); URL.revokeObjectURL(url);
      toast.success(`${rows.length} bookings exported`);
    } catch (e) { toast.error(errorMessage(e)); } finally { setExporting(false); }
  }

  return (
    <Card className="overflow-hidden">
      <CardHeader title="VAT overview (Germany)" subtitle="Umsatzsteuer on income vs. Vorsteuer on expenses, by invoice date"
        action={<div className="flex gap-2">
          <Select aria-label="Year" className="h-8 w-auto" value={year} onChange={(e) => setYear(Number(e.target.value))}>{years.map((y) => <option key={y} value={y}>{y}</option>)}</Select>
          <Select aria-label="Period" className="h-8 w-auto" value={mode} onChange={(e) => setMode(e.target.value as 'month' | 'quarter')}><option value="quarter">Quarterly</option><option value="month">Monthly</option></Select>
        </div>} />
      {!hasAny ? <div className="px-4 pb-4"><EmptyState title="No VAT recorded yet" body="Fill in the VAT breakdown on invoices (or let the scanner read it) to see Umsatzsteuer and Vorsteuer here." /></div> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[480px] text-sm">
            <thead><tr className="border-y text-left text-xs text-muted-foreground"><th className="px-4 py-2 font-medium">Period</th><th className="px-2 py-2 text-right font-medium">USt (income)</th><th className="px-2 py-2 text-right font-medium">Vorsteuer</th><th className="px-4 py-2 text-right font-medium">Balance</th></tr></thead>
            <tbody>
              {periods.map((p) => (
                <tr key={p.label} className="border-b last:border-0">
                  <td className="px-4 py-2">{p.label}{p.v.missingVat > 0 && <span className="ml-2 text-xs text-warning" title="Expenses without VAT data">{p.v.missingVat} without VAT</span>}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{fmtMoney(p.v.output.vat)}</td>
                  <td className="px-2 py-2 text-right tabular-nums">{fmtMoney(p.v.input.vat)}</td>
                  <td className={cn('px-4 py-2 text-right font-medium tabular-nums', p.v.balance < 0 && 'text-success')}>{p.v.balance === 0 ? '—' : p.v.balance > 0 ? `${fmtMoney(p.v.balance)} to pay` : `${fmtMoney(-p.v.balance)} refund`}</td>
                </tr>
              ))}
              <tr className="bg-muted/50 font-medium"><td className="px-4 py-2">{year}</td><td className="px-2 py-2 text-right tabular-nums">{fmtMoney(yearSum.output.vat)}</td><td className="px-2 py-2 text-right tabular-nums">{fmtMoney(yearSum.input.vat)}</td><td className="px-4 py-2 text-right tabular-nums">{fmtMoney(yearSum.balance)}</td></tr>
            </tbody>
          </table>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-3 border-t px-4 py-3">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">Sums of what you recorded — not a VAT return and not tax advice. Reverse charge, Kleinunternehmer rules and cash vs. accrual accounting aren't considered. Check with your Steuerberater.</p>
        <Button size="sm" variant="outline" onClick={exportYear} loading={exporting}><Download />Accountant export {year}</Button>
      </div>
    </Card>
  );
}
