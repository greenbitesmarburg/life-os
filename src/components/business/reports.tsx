'use client';
import * as React from 'react';
import { Download, Printer } from 'lucide-react';
import { useApp, useRows } from '@/lib/data';
import type { Contact, Transaction } from '@/lib/types';
import { aging, AGING, byContact, currencies, monthlyPnl, pipeline, OPEN_STAGES, stageLabel, toCsv, type Deal } from '@/lib/domain/business';
import { iso } from '@/lib/domain/dates';
import { fmtMoney } from '@/lib/domain/money';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Card, CardHeader, Skeleton } from '@/components/ui/misc';
import { useBizContacts, useDeals } from './shared';

function download(name: string, csv: string) {
  const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  a.click();
  URL.revokeObjectURL(url);
}

/** One report over every workspace in the switcher: P&L per month and workspace, open items by age, customers, suppliers, pipeline. */
export function ReportsTab() {
  const { scope, workspace } = useApp();
  const [months, setMonths] = React.useState(12);
  const now = React.useMemo(() => new Date(), []);
  const from = iso(new Date(now.getFullYear(), now.getMonth() - months + 1, 1));
  const txs = useRows<Transaction>('transactions', { key: `report:${from}`, paged: true, build: (q) => q.neq('kind', 'transfer').or(`booking_date.gte.${from},paid_at.gte.${from},status.eq.open`) });
  const contacts = useBizContacts();
  const deals = useDeals();
  const list = txs.data ?? [];
  const curs = currencies(list, workspace(scope[0])?.currency ?? 'EUR');
  const [cur, setCur] = React.useState<string | null>(null);
  const c = cur && curs.includes(cur) ? cur : curs[0];
  const wsIds = scope.filter((w) => list.some((t) => t.workspace_id === w && t.currency === c) || workspace(w)?.currency === c);
  const range = { from, to: iso(now) };
  const name = (w: string) => workspace(w)?.name ?? '—';

  if (!txs.data) return <div className="grid gap-3"><Skeleton className="h-64" /><Skeleton className="h-40" /></div>;
  const pnl = monthlyPnl(list, wsIds, months, now, c);
  const age = aging(list, now, c);
  const customers = byContact(list, (contacts.data ?? []) as Contact[], 'income', range, now, c).slice(0, 15);
  const suppliers = byContact(list, (contacts.data ?? []) as Contact[], 'expense', range, now, c).slice(0, 15);
  const sum = (k: 'income' | 'expense' | 'profit', rows = pnl.total) => rows.reduce((a, r) => a + r[k], 0);
  const m = (v: number) => fmtMoney(v, c);

  const pnlCsv = () => toCsv(pnl.months.flatMap((mo, i) => [
    ...wsIds.map((w) => ({ month: mo, workspace: name(w), income: pnl.rows[w][i].income, expenses: pnl.rows[w][i].expense, profit: pnl.rows[w][i].profit, currency: c })),
    { month: mo, workspace: 'TOTAL', income: pnl.total[i].income, expenses: pnl.total[i].expense, profit: pnl.total[i].profit, currency: c },
  ]));
  const contactCsv = (rows: typeof customers) => toCsv(rows.map((r) => ({ name: r.name, paid: r.paid, open: r.open, overdue: r.overdue, payments: r.count, currency: c })));

  return (
    <div className="grid gap-4 print:gap-2">
      <div className="flex flex-wrap items-center gap-2 print:hidden">
        <Select aria-label="Period" className="h-9 w-auto" value={months} onChange={(e) => setMonths(Number(e.target.value))}>
          <option value={3}>Last 3 months</option><option value={6}>Last 6 months</option><option value={12}>Last 12 months</option><option value={24}>Last 24 months</option>
        </Select>
        {curs.length > 1 && <Select aria-label="Currency" className="h-9 w-auto" value={c} onChange={(e) => setCur(e.target.value)}>{curs.map((x) => <option key={x}>{x}</option>)}</Select>}
        <p className="flex-1 text-xs text-muted-foreground">{scope.length > 1 ? `${wsIds.length} workspaces combined` : name(scope[0])} · paid amounts (cash basis) in {c}{curs.length > 1 ? '; other currencies are reported separately' : ''}.</p>
        <Button size="sm" variant="outline" onClick={() => window.print()}><Printer />Print / PDF</Button>
      </div>
      <h2 className="hidden text-lg font-semibold print:block">Business report · {wsIds.map(name).join(', ')} · {from} – {range.to} · {c}</h2>

      <Card>
        <CardHeader title="Profit & loss by month" subtitle={`Revenue ${m(sum('income'))} · expenses ${m(sum('expense'))} · profit ${m(sum('profit'))}`}
          action={<Button size="sm" variant="ghost" className="print:hidden" onClick={() => download(`pnl-${from}.csv`, pnlCsv())}><Download />CSV</Button>} />
        <div className="overflow-x-auto px-4 pb-4">
          <table className="w-full min-w-[560px] text-right text-xs tabular-nums">
            <thead className="text-muted-foreground">
              <tr><th className="py-1.5 text-left font-medium">Month</th>{wsIds.length > 1 && wsIds.map((w) => <th key={w} className="px-2 font-medium">{name(w)}</th>)}<th className="px-2 font-medium">Revenue</th><th className="px-2 font-medium">Expenses</th><th className="pl-2 font-medium">Profit</th></tr>
            </thead>
            <tbody className="divide-y">
              {pnl.total.map((r, i) => (
                <tr key={r.month}>
                  <td className="py-1.5 text-left">{r.label}</td>
                  {wsIds.length > 1 && wsIds.map((w) => <td key={w} className={cn('px-2', pnl.rows[w][i].profit < 0 && 'text-destructive')}>{m(pnl.rows[w][i].profit)}</td>)}
                  <td className="px-2">{m(r.income)}</td><td className="px-2">{m(r.expense)}</td><td className={cn('pl-2 font-medium', r.profit < 0 && 'text-destructive')}>{m(r.profit)}</td>
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="py-1.5 text-left">Total</td>
                {wsIds.length > 1 && wsIds.map((w) => <td key={w} className="px-2">{m(sum('profit', pnl.rows[w]))}</td>)}
                <td className="px-2">{m(sum('income'))}</td><td className="px-2">{m(sum('expense'))}</td><td className="pl-2">{m(sum('profit'))}</td>
              </tr>
            </tbody>
          </table>
          {wsIds.length > 1 && <p className="mt-1 text-xs text-muted-foreground">Workspace columns show profit. Transfers between workspaces are not counted.</p>}
        </div>
      </Card>

      <Card>
        <CardHeader title="Open items by age" subtitle={`Receivables ${m(age.receivable.reduce((a, b) => a + b, 0))} · payables ${m(age.payable.reduce((a, b) => a + b, 0))}`} />
        <div className="overflow-x-auto px-4 pb-4">
          <table className="w-full min-w-[480px] text-right text-xs tabular-nums">
            <thead className="text-muted-foreground"><tr><th className="py-1.5 text-left font-medium" />{AGING.map((a) => <th key={a} className="px-2 font-medium">{a}</th>)}</tr></thead>
            <tbody className="divide-y">
              <tr><td className="py-1.5 text-left">Customers owe you</td>{age.receivable.map((v, i) => <td key={i} className={cn('px-2', i >= 2 && v > 0 && 'text-destructive')}>{m(v)}</td>)}</tr>
              <tr><td className="py-1.5 text-left">You owe</td>{age.payable.map((v, i) => <td key={i} className={cn('px-2', i >= 2 && v > 0 && 'text-destructive')}>{m(v)}</td>)}</tr>
            </tbody>
          </table>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        <ContactTable title="Top customers" rows={customers} m={m} onCsv={() => download(`customers-${from}.csv`, contactCsv(customers))} />
        <ContactTable title="Top suppliers" rows={suppliers} m={m} onCsv={() => download(`suppliers-${from}.csv`, contactCsv(suppliers))} />
      </div>

      <PipelineReport deals={(deals.data ?? []).filter((d) => scope.includes(d.workspace_id) && d.currency === c)} m={m} />
    </div>
  );
}

function ContactTable({ title, rows, m, onCsv }: { title: string; rows: ReturnType<typeof byContact>; m: (v: number) => string; onCsv: () => void }) {
  return (
    <Card>
      <CardHeader title={title} action={<Button size="sm" variant="ghost" className="print:hidden" onClick={onCsv}><Download />CSV</Button>} />
      <div className="px-4 pb-4">
        {!rows.length ? <p className="text-xs text-muted-foreground">Nothing in this period.</p> : (
          <table className="w-full text-xs tabular-nums">
            <thead className="text-muted-foreground"><tr><th className="py-1.5 text-left font-medium">Name</th><th className="text-right font-medium">Paid</th><th className="text-right font-medium">Open</th></tr></thead>
            <tbody className="divide-y">
              {rows.map((r) => (
                <tr key={r.contactId ?? r.name}><td className="max-w-0 truncate py-1.5">{r.name}{!r.contactId && <span className="text-muted-foreground"> · no contact</span>}</td><td className="text-right">{m(r.paid)}</td><td className={cn('text-right', r.overdue > 0 && 'text-destructive')}>{r.open ? m(r.open) : '—'}</td></tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Card>
  );
}

function PipelineReport({ deals, m }: { deals: Deal[]; m: (v: number) => string }) {
  if (!deals.length) return null;
  const p = pipeline(deals);
  return (
    <Card>
      <CardHeader title="Sales pipeline" subtitle={`Open ${m(p.filter((s) => OPEN_STAGES.includes(s.stage)).reduce((a, s) => a + s.value, 0))} · weighted ${m(p.filter((s) => OPEN_STAGES.includes(s.stage)).reduce((a, s) => a + s.weighted, 0))}`} />
      <div className="overflow-x-auto px-4 pb-4">
        <table className="w-full min-w-[420px] text-right text-xs tabular-nums">
          <thead className="text-muted-foreground"><tr><th className="py-1.5 text-left font-medium">Stage</th><th className="font-medium">Deals</th><th className="font-medium">Value</th><th className="font-medium">Weighted</th></tr></thead>
          <tbody className="divide-y">{p.map((s) => <tr key={s.stage}><td className="py-1.5 text-left">{stageLabel(s.stage)}</td><td>{s.count}</td><td>{m(s.value)}</td><td>{m(s.weighted)}</td></tr>)}</tbody>
        </table>
      </div>
    </Card>
  );
}
