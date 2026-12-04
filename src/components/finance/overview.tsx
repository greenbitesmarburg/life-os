'use client';
import * as React from 'react';
import { endOfMonth, endOfYear, format, startOfMonth, startOfYear, subMonths } from 'date-fns';
import { useApp } from '@/lib/data';
import { accountBalances, budgetVsActual, byCategory, monthlySeries, totals } from '@/lib/domain/finance';
import { fmtMoney } from '@/lib/domain/money';
import { iso, today } from '@/lib/domain/dates';
import type { Budget, Transaction } from '@/lib/types';
import { Card, CardHeader, Skeleton, Stat } from '@/components/ui/misc';
import { Select } from '@/components/ui/form';
import { BudgetChart, CashflowChart, CategoryDonut } from '@/components/charts';

type Period = 'this_month' | 'last_month' | 'this_year' | 'last_12';

export function FinanceOverview({ txs, budgets }: { txs: Transaction[] | undefined; budgets: Budget[] | undefined }) {
  const { categories, accounts, scope, selected, workspace } = useApp();
  const [period, setPeriod] = React.useState<Period>('this_month');
  if (!txs) return <Skeleton className="h-96" />;
  const now = today();
  const ranges: Record<Period, { from: string; to: string; label: string }> = {
    this_month: { from: iso(startOfMonth(now)), to: iso(endOfMonth(now)), label: format(now, 'MMMM yyyy') },
    last_month: { from: iso(startOfMonth(subMonths(now, 1))), to: iso(endOfMonth(subMonths(now, 1))), label: format(subMonths(now, 1), 'MMMM yyyy') },
    this_year: { from: iso(startOfYear(now)), to: iso(endOfYear(now)), label: String(now.getFullYear()) },
    last_12: { from: iso(startOfMonth(subMonths(now, 11))), to: iso(endOfMonth(now)), label: 'Last 12 months' },
  };
  const r = ranges[period];
  const t = totals(txs, r.from, r.to);
  const series = monthlySeries(txs, 12);
  const expenses = byCategory(txs, categories, 'expense', r.from, r.to);
  const income = byCategory(txs, categories, 'income', r.from, r.to);
  const budgetLines = budgetVsActual(budgets ?? [], txs, categories);
  const balances = accountBalances(accounts.filter((a) => scope.includes(a.workspace_id) && !a.archived), txs);
  const savingsRate = t.income > 0 ? Math.round((t.net / t.income) * 100) : null;

  return (
    <div className="grid gap-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm text-muted-foreground">Paid amounts only · open items count when paid</p>
        <Select value={period} onChange={(e) => setPeriod(e.target.value as Period)} className="w-auto" aria-label="Period">
          <option value="this_month">This month</option><option value="last_month">Last month</option><option value="this_year">This year</option><option value="last_12">Last 12 months</option>
        </Select>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card className="p-4"><Stat label={`Income · ${r.label}`} value={fmtMoney(t.income)} tone="good" /></Card>
        <Card className="p-4"><Stat label="Expenses" value={fmtMoney(t.expense)} /></Card>
        <Card className="p-4"><Stat label="Net cash flow" value={fmtMoney(t.net, 'EUR', { sign: true })} tone={t.net >= 0 ? 'good' : 'bad'} hint={savingsRate != null ? `${savingsRate}% of income kept` : undefined} /></Card>
        <Card className="p-4"><Stat label="Open payables / receivables" value={`${fmtMoney(t.payables, 'EUR', { compact: true })} / ${fmtMoney(t.receivables, 'EUR', { compact: true })}`} hint={t.overduePayables ? `${fmtMoney(t.overduePayables)} overdue` : 'nothing overdue'} tone={t.overduePayables ? 'bad' : 'neutral'} /></Card>
      </div>
      <Card>
        <CardHeader title="Cash flow" subtitle="Last 12 months" />
        <div className="px-2 pb-3"><CashflowChart data={series} height={260} /></div>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Spending by category" subtitle={r.label} />
          <div className="px-4 pb-4">{expenses.length ? <CategoryDonut data={expenses} /> : <p className="text-sm text-muted-foreground">No paid expenses in this period.</p>}</div>
        </Card>
        <Card>
          <CardHeader title="Income by category" subtitle={r.label} />
          <div className="px-4 pb-4">{income.length ? <CategoryDonut data={income.map((x, i) => ({ ...x, color: ['sage', 'teal', 'sky', 'lavender'][i % 4] }))} /> : <p className="text-sm text-muted-foreground">No income in this period.</p>}</div>
        </Card>
      </div>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader title="Budget vs. actual" subtitle="Current month / year" />
          <div className="px-2 pb-3">{budgetLines.length ? <BudgetChart data={budgetLines.map((b) => ({ name: b.name, limit: b.limit, spent: b.spent }))} height={Math.max(160, budgetLines.length * 44)} /> : <p className="px-2 text-sm text-muted-foreground">Create budgets in the Budgets tab.</p>}</div>
        </Card>
        <Card>
          <CardHeader title="Accounts" subtitle="Opening balance + paid transactions" />
          <ul className="divide-y px-4 pb-2">
            {balances.map((b) => (
              <li key={b.account.id} className="flex items-center justify-between py-2.5 text-sm">
                <span>{b.account.name}{selected === 'all' && <span className="text-muted-foreground"> · {workspace(b.account.workspace_id)?.name}</span>}</span>
                <span className={`tabular-nums ${b.balance < 0 ? 'text-destructive' : ''}`}>{fmtMoney(b.balance, b.account.currency)}</span>
              </li>
            ))}
            {balances.length === 0 && <li className="py-3 text-sm text-muted-foreground">No accounts. Add one in Settings → Accounts.</li>}
          </ul>
        </Card>
      </div>
      <Card className="overflow-x-auto">
        <CardHeader title="Monthly report" subtitle="Last 12 months" />
        <table className="w-full min-w-[480px] text-sm">
          <thead><tr className="border-y bg-muted/40 text-left text-xs text-muted-foreground"><th className="px-4 py-2 font-medium">Month</th><th className="px-4 py-2 text-right font-medium">Income</th><th className="px-4 py-2 text-right font-medium">Expenses</th><th className="px-4 py-2 text-right font-medium">Net</th></tr></thead>
          <tbody>
            {[...series].reverse().map((m) => (
              <tr key={m.month} className="border-b last:border-0">
                <td className="px-4 py-2">{m.label}</td>
                <td className="px-4 py-2 text-right tabular-nums">{fmtMoney(m.income)}</td>
                <td className="px-4 py-2 text-right tabular-nums">{fmtMoney(m.expense)}</td>
                <td className={`px-4 py-2 text-right tabular-nums ${m.net < 0 ? 'text-destructive' : 'text-success'}`}>{fmtMoney(m.net, 'EUR', { sign: true })}</td>
              </tr>
            ))}
            <tr className="bg-muted/40 font-medium"><td className="px-4 py-2">Total</td><td className="px-4 py-2 text-right tabular-nums">{fmtMoney(series.reduce((s, m) => s + m.income, 0))}</td><td className="px-4 py-2 text-right tabular-nums">{fmtMoney(series.reduce((s, m) => s + m.expense, 0))}</td><td className="px-4 py-2 text-right tabular-nums">{fmtMoney(series.reduce((s, m) => s + m.net, 0), 'EUR', { sign: true })}</td></tr>
          </tbody>
        </table>
      </Card>
    </div>
  );
}
