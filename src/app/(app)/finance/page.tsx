'use client';
import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeftRight, Plus, ScanLine, TrendingDown, TrendingUp } from 'lucide-react';
import { useFinanceData } from '@/lib/hooks';
import { errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { PageHeader } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import { useQuickAdd } from '@/components/shell/quick-add';
import { FinanceOverview } from '@/components/finance/overview';
import { TransactionsTab } from '@/components/finance/transactions';
import { BudgetsTab, OpenItemsTab, RecurringTab } from '@/components/finance/tabs';
import { CsvImport } from '@/components/finance/csv-import';
import { InsightsTab } from '@/components/finance/insights';
import { WealthTab } from '@/components/finance/wealth';
import { isEnabled } from '@/lib/features';

const INSIGHTS = isEnabled('financeInsights');
const WEALTH = isEnabled('netWorth');
const TABS = ['overview', ...(INSIGHTS ? ['insights'] : []), ...(WEALTH ? ['wealth'] : []), 'transactions', 'open', 'recurring', 'budgets', 'import'] as const;

export default function FinancePage() {
  return <Suspense><Finance /></Suspense>;
}

function Finance() {
  const params = useSearchParams();
  const router = useRouter();
  const quick = useQuickAdd();
  const tab = (TABS as readonly string[]).includes(params.get('tab') ?? '') ? params.get('tab')! : params.get('open') ? 'transactions' : 'overview';
  const openId = params.get('open');
  const { txs, budgets } = useFinanceData(24);
  const setTab = (t: string) => router.replace(`/finance?tab=${t}`, { scroll: false });
  const setOpen = (id: string | null) => router.replace(`/finance?tab=${tab}${id ? `&open=${id}` : ''}`, { scroll: false });

  return (
    <div>
      <PageHeader
        title="Finance"
        subtitle="Income, expenses, bills and budgets — EUR by default."
        actions={<>
          <Button size="sm" variant="outline" onClick={() => quick.openScan()}><ScanLine />Scan invoice</Button>
          <Menu>
            <MenuTrigger asChild><Button size="sm"><Plus />Add</Button></MenuTrigger>
            <MenuContent>
              <MenuItem onSelect={() => quick.openTransaction({ kind: 'expense' })}><TrendingDown />Expense</MenuItem>
              <MenuItem onSelect={() => quick.openTransaction({ kind: 'income' })}><TrendingUp />Income</MenuItem>
              <MenuItem onSelect={() => quick.openTransaction({ kind: 'expense', status: 'open' })}><TrendingDown />Bill to pay (payable)</MenuItem>
              <MenuItem onSelect={() => quick.openTransaction({ kind: 'income', status: 'open' })}><TrendingUp />Invoice sent (receivable)</MenuItem>
              <MenuItem onSelect={() => quick.openTransaction({ kind: 'transfer' })}><ArrowLeftRight />Transfer</MenuItem>
            </MenuContent>
          </Menu>
        </>}
      />
      {txs.error && <p className="mb-3 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{errorMessage(txs.error)}</p>}
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="w-full justify-start sm:w-auto">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          {INSIGHTS && <TabsTrigger value="insights">Insights</TabsTrigger>}
          {WEALTH && <TabsTrigger value="wealth">Wealth & goals</TabsTrigger>}
          <TabsTrigger value="transactions">Transactions</TabsTrigger>
          <TabsTrigger value="open">Payables & receivables</TabsTrigger>
          <TabsTrigger value="recurring">Recurring</TabsTrigger>
          <TabsTrigger value="budgets">Budgets</TabsTrigger>
          <TabsTrigger value="import">Import</TabsTrigger>
        </TabsList>
        <TabsContent value="overview"><FinanceOverview txs={txs.data} budgets={budgets.data} /></TabsContent>
        {INSIGHTS && <TabsContent value="insights"><InsightsTab txs={txs.data} budgets={budgets.data} onOpenTx={(id) => router.replace(`/finance?tab=transactions&open=${id}`, { scroll: false })} /></TabsContent>}
        {WEALTH && <TabsContent value="wealth"><WealthTab txs={txs.data} /></TabsContent>}
        <TabsContent value="transactions"><TransactionsTab txs={txs.data} openId={openId} onOpen={setOpen} /></TabsContent>
        <TabsContent value="open"><OpenItemsTab txs={txs.data} openId={openId} onOpen={setOpen} /></TabsContent>
        <TabsContent value="recurring"><RecurringTab /></TabsContent>
        <TabsContent value="budgets"><BudgetsTab txs={txs.data} /></TabsContent>
        <TabsContent value="import"><CsvImport /></TabsContent>
      </Tabs>
    </div>
  );
}
