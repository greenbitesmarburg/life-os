'use client';
import * as React from 'react';
import { FilePlus2, FileX2, History, PencilLine } from 'lucide-react';
import { useApp, useRows } from '@/lib/data';
import type { AuditEntry } from '@/lib/types';
import { fmtDate } from '@/lib/domain/dates';
import { colorVar, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Card, CardHeader, EmptyState, Skeleton } from '@/components/ui/misc';
import { MigrationNeeded } from '@/components/finance/wealth';

const AREA: Record<string, string> = {
  transactions: 'Payment', recurring_transactions: 'Recurring payment', contracts: 'Contract', documents: 'Document', budgets: 'Budget',
  accounts: 'Account', balance_items: 'Asset / debt', savings_goals: 'Savings goal', goal_contributions: 'Goal deposit', workspace_members: 'Member',
};
const FIELD: Record<string, string> = {
  status: 'status', amount: 'amount', paid_at: 'paid date', due_date: 'due date', booking_date: 'date', counterparty: 'name', category_id: 'category',
  account_id: 'account', description: 'description', title: 'title', notes: 'notes', value: 'value', target_amount: 'target', archived: 'archived',
  tags: 'tags', folder_id: 'folder', end_date: 'end date', active: 'active', role: 'role', name: 'name', invoice_number: 'invoice no.',
};
const VERB = { insert: 'added', update: 'changed', delete: 'deleted' } as const;

/** Settings → Activity: who changed what, newest first. Values themselves aren't stored — only what changed. */
export function ActivityLog() {
  const { profile, workspace, scope } = useApp();
  const [area, setArea] = React.useState('');
  const [limit, setLimit] = React.useState(100);
  const { data, error, isLoading } = useRows<AuditEntry>('audit_log', {
    key: `${area}:${limit}`,
    build: (q) => (area ? q.eq('table_name', area) : q).order('created_at', { ascending: false }).order('id', { ascending: false }).limit(limit),
  });
  if (error) return /does not exist|could not find the table|PGRST205|42P01/i.test(errorMessage(error)) ? <MigrationNeeded file="20261204000005_wealth_goals_audit.sql" /> : <p className="text-sm text-destructive">{errorMessage(error)}</p>;

  const who = (e: AuditEntry) => (!e.user_id ? 'System' : e.user_id === profile?.id ? 'You' : 'Another member');
  const days = new Map<string, AuditEntry[]>();
  for (const e of data ?? []) { const k = e.created_at.slice(0, 10); days.set(k, [...(days.get(k) ?? []), e]); }

  return (
    <Card className="overflow-hidden">
      <CardHeader title="Activity" icon={<History className="size-4" />} subtitle="Changes to money, contracts, documents and goals in your workspaces. Kept until the workspace is deleted."
        action={<Select aria-label="Area" className="h-8 w-auto" value={area} onChange={(e) => { setArea(e.target.value); setLimit(100); }}>
          <option value="">Everything</option>
          {Object.entries(AREA).map(([k, v]) => <option key={k} value={k}>{v}s</option>)}
        </Select>} />
      {isLoading && !data ? <div className="p-4"><Skeleton className="h-40" /></div> : !data?.length ? <div className="p-4"><EmptyState icon={<History />} title="No activity yet" body="From now on, every change is listed here." /></div> : (
        <div className="border-t">
          {[...days.entries()].map(([day, list]) => (
            <section key={day}>
              <h3 className="sticky top-0 bg-muted/80 px-4 py-1.5 text-xs font-medium text-muted-foreground backdrop-blur">{fmtDate(day, 'EEEE, d MMM yyyy')}</h3>
              <ul>
                {list.map((e) => {
                  const Icon = e.action === 'insert' ? FilePlus2 : e.action === 'delete' ? FileX2 : PencilLine;
                  const ws = workspace(e.workspace_id);
                  return (
                    <li key={e.id} className="flex items-start gap-3 border-b px-4 py-2.5 text-sm last:border-0">
                      <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <p className="truncate"><span className="font-medium">{who(e)}</span> {VERB[e.action]} {(AREA[e.table_name] ?? e.table_name).toLowerCase()}{e.label ? <> “{e.label}”</> : null}</p>
                        <p className="text-xs text-muted-foreground">
                          {fmtDate(e.created_at, 'HH:mm')}
                          {e.changed?.length ? ` · ${e.changed.map((c) => FIELD[c] ?? c.replace(/_/g, ' ')).slice(0, 5).join(', ')}` : ''}
                          {scope.length > 1 && ws && <> · <span className="inline-block size-1.5 rounded-full align-middle" style={{ background: colorVar(ws.color) }} /> {ws.name}</>}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ))}
          {data.length >= limit && limit < 1000 && <div className="p-3 text-center"><Button size="sm" variant="ghost" onClick={() => setLimit((l) => l + 100)}>Show older</Button></div>}
        </div>
      )}
    </Card>
  );
}
