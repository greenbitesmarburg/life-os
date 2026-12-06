'use client';
import * as React from 'react';
import Link from 'next/link';
import { History } from 'lucide-react';
import { useRows } from '@/lib/data';
import { fmtDate } from '@/lib/domain/dates';
import { fmtMoney } from '@/lib/domain/money';
import type { Automation, AutomationRun, RunStatus } from '@/lib/types';
import { cn, errorMessage } from '@/lib/utils';
import { Badge, EmptyState, Skeleton } from '@/components/ui/misc';
import { Select } from '@/components/ui/form';
import { isMissingTable, MigrationNeeded } from '@/components/finance/wealth';
import { AUTOMATION_MIGRATION } from './rules';

const TONE: Record<RunStatus, 'success' | 'danger' | 'default' | 'sky'> = { success: 'success', partial: 'danger', failed: 'danger', retry: 'sky', running: 'default', skipped: 'default' };
const LABEL: Record<RunStatus, string> = { success: 'done', partial: 'partly failed', failed: 'failed', retry: 'will retry', running: 'running', skipped: 'skipped' };
const time = (s: string) => new Date(s).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

/** What each rule did, newest first — one line per event, with each action's outcome. */
export function RunsTab() {
  const [status, setStatus] = React.useState('');
  const runs = useRows<AutomationRun>('automation_runs', { key: status, build: (q) => (status ? q.eq('status', status) : q).order('created_at', { ascending: false }).limit(150) });
  const rules = useRows<Pick<Automation, 'id' | 'name'>>('automations', { select: 'id, name', key: 'names' });
  const name = (id: string) => rules.data?.find((r) => r.id === id)?.name ?? 'Deleted rule';
  const [open, setOpen] = React.useState<number | null>(null);

  if (runs.error) return isMissingTable(runs.error) ? <MigrationNeeded file={AUTOMATION_MIGRATION} /> : <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{errorMessage(runs.error)}</p>;
  if (!runs.data) return <div className="grid gap-2"><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div>;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label="Status" className="w-auto" value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">All runs</option><option value="success">Done</option><option value="retry">Will retry</option><option value="failed">Failed</option><option value="partial">Partly failed</option>
        </Select>
        <p className="text-xs text-muted-foreground">Failed webhook calls are retried automatically (after 15 minutes, then 1 hour) with the next run; only the failed steps are repeated.</p>
      </div>
      {!runs.data.length ? <EmptyState icon={<History />} title="Nothing has run yet" body="When a rule acts, you’ll see it here with the outcome of every step." /> : (
        <ul className="divide-y rounded-lg border">
          {runs.data.map((r) => (
            <li key={r.id} className="text-sm">
              <button className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-left hover:bg-muted/40" onClick={() => setOpen(open === r.id ? null : r.id)} aria-expanded={open === r.id}>
                <Badge tone={TONE[r.status]}>{LABEL[r.status]}</Badge>
                <span className="min-w-0 flex-1 truncate"><span className="font-medium">{name(r.automation_id)}</span> · {r.event.title ?? r.dedupe_key}</span>
                {r.event.amount != null && <span className="tabular-nums text-muted-foreground">{fmtMoney(r.event.amount)}</span>}
                <span className="text-xs text-muted-foreground">{time(r.created_at)}{r.manual ? ' · manual' : ''}</span>
              </button>
              {open === r.id && (
                <div className="grid gap-1.5 bg-muted/30 px-3 py-2.5 text-xs">
                  {r.results.map((x) => (
                    <p key={x.i} className={cn(!x.ok && 'text-destructive')}>{x.ok ? '✓' : '✗'} {x.type.replace(/_/g, ' ')} — {x.detail}</p>
                  ))}
                  {r.status === 'retry' && r.next_retry_at && <p className="text-muted-foreground">Attempt {r.attempts} of 3 · next try after {time(r.next_retry_at)}</p>}
                  {r.event.date && <p className="text-muted-foreground">Event date: {fmtDate(r.event.date)}</p>}
                  {r.event.link && r.event.link !== '/' && <Link href={r.event.link} className="w-fit text-primary hover:underline">Open the record</Link>}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
