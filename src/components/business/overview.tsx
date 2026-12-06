'use client';
import * as React from 'react';
import { toast } from 'sonner';
import { Target } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import type { Contact, Transaction } from '@/lib/types';
import {
  elapsed, kpis, METRICS, metricInfo, periodLabel, periodRange, periodStart, progress,
  type KpiTarget, type Metric, type Period, type Progress,
} from '@/lib/domain/business';
import { fmtMoney, parseAmount } from '@/lib/domain/money';
import { cn, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Card, EmptyState, Progress as Bar, Skeleton } from '@/components/ui/misc';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Segmented } from '@/components/life/shared';
import { isMissingTable, MigrationNeeded } from '@/components/finance/wealth';
import { BUSINESS_MIGRATION, useDeals } from './shared';

const STATE: Record<Progress['state'], { label: string; cls: string }> = {
  done: { label: 'reached', cls: 'text-success' }, ahead: { label: 'ahead of plan', cls: 'text-success' }, on_track: { label: 'on track', cls: 'text-muted-foreground' },
  behind: { label: 'behind plan', cls: 'text-warning' }, over: { label: 'over the limit', cls: 'text-destructive' }, none: { label: '', cls: '' },
};

function fmt(m: Metric, v: number | null, cur: string) {
  if (v == null) return '—';
  const k = metricInfo(m).kind;
  return k === 'money' ? fmtMoney(v, cur) : k === 'pct' ? `${v.toLocaleString('de-DE', { maximumFractionDigits: 1 })} %` : v.toLocaleString('de-DE');
}

/** KPIs of one workspace for this month / quarter / year, with targets and whether the pace fits. */
export function OverviewTab() {
  const { scope, workspace, workspaces } = useApp();
  const business = workspaces.filter((w) => scope.includes(w.id));
  const [ws, setWs] = React.useState(business.find((w) => w.kind === 'business')?.id ?? business[0]?.id ?? '');
  React.useEffect(() => { if (!business.some((w) => w.id === ws)) setWs(business.find((w) => w.kind === 'business')?.id ?? business[0]?.id ?? ''); }, [business, ws]);
  const [period, setPeriod] = React.useState<Period>('quarter');
  const now = React.useMemo(() => new Date(), []);
  const start = periodStart(now, period);
  const range = periodRange(start, period);
  const prevRange = periodRange(periodStart(new Date(start.getTime() - 86_400_000), period), period);
  const cur = workspace(ws)?.currency ?? 'EUR';

  const txs = useRows<Transaction>('transactions', { key: `kpi:${ws}:${prevRange.from}`, scoped: false, enabled: Boolean(ws), paged: true, build: (q) => q.eq('workspace_id', ws).eq('status', 'paid').or(`paid_at.gte.${prevRange.from},booking_date.gte.${prevRange.from}`) });
  const deals = useDeals();
  const contacts = useRows<Pick<Contact, 'relation' | 'created_at' | 'workspace_id'>>('contacts', { key: 'kpi', select: 'relation, created_at, workspace_id', build: (q) => q.eq('relation', 'customer') });
  const targets = useRows<KpiTarget>('kpi_targets', { key: `${period}:${range.from}`, build: (q) => q.eq('period', period).eq('period_start', range.from) });
  const [edit, setEdit] = React.useState<Metric | null>(null);

  if (targets.error && isMissingTable(targets.error)) return <MigrationNeeded file={BUSINESS_MIGRATION} />;
  if (!ws) return <EmptyState title="No workspace selected" body="Pick a workspace in the switcher." />;
  const input = { transactions: txs.data ?? [], deals: (deals.data ?? []).filter((d) => d.workspace_id === ws), contacts: (contacts.data ?? []).filter((c) => c.workspace_id === ws) };
  const actual = kpis(input, range, cur);
  const before = kpis(input, prevRange, cur);
  const share = elapsed(range, now);
  const target = (m: Metric) => targets.data?.find((t) => t.workspace_id === ws && t.metric === m);
  const loading = !txs.data || !deals.data;

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label="Workspace" className="h-9 w-auto" value={ws} onChange={(e) => setWs(e.target.value)}>{business.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select>
        <Segmented label="Period" value={period} onChange={setPeriod} options={[{ value: 'month', label: 'Month' }, { value: 'quarter', label: 'Quarter' }, { value: 'year', label: 'Year' }]} />
        <p className="text-sm text-muted-foreground">{periodLabel(start, period)} · {Math.round(share * 100)} % of the time has passed</p>
      </div>
      {loading ? <div className="grid gap-3 sm:grid-cols-3"><Skeleton className="h-28" /><Skeleton className="h-28" /><Skeleton className="h-28" /></div> : (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {METRICS.map((m) => {
            const t = target(m.value);
            const p = t ? progress(m.value, actual[m.value], Number(t.target), share) : null;
            const prev = before[m.value];
            const now_ = actual[m.value];
            const delta = prev != null && now_ != null && m.value !== 'pipeline_value' ? now_ - prev : null;
            return (
              <Card key={m.value} className="grid gap-1.5 p-4">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-xs text-muted-foreground" title={m.hint}>{m.label}</p>
                  <button className="text-xs text-primary hover:underline" onClick={() => setEdit(m.value)}>{t ? 'Edit target' : 'Set target'}</button>
                </div>
                <p className="text-xl font-semibold tabular-nums">{fmt(m.value, now_, cur)}</p>
                {delta != null && delta !== 0 && (
                  <p className={cn('text-xs tabular-nums', (m.lowerIsBetter ? delta < 0 : delta > 0) ? 'text-success' : 'text-destructive')}>
                    {delta > 0 ? '▲' : '▼'} {fmt(m.value, Math.abs(delta), cur).replace(/^−/, '')} vs. previous {period}
                  </p>
                )}
                {t && p && (
                  <>
                    <Bar value={Math.min(100, p.pct ?? 0)} tone={p.state === 'over' ? 'danger' : p.state === 'behind' ? 'warn' : 'primary'} label={`${m.label}: ${p.pct ?? 0} % of target`} />
                    <p className="text-xs"><span className="tabular-nums">{p.pct ?? 0} % of {fmt(m.value, Number(t.target), cur)}</span> <span className={STATE[p.state].cls}>· {STATE[p.state].label}</span></p>
                  </>
                )}
              </Card>
            );
          })}
        </div>
      )}
      <p className="text-xs text-muted-foreground">Money is counted when it is paid (cash basis), in {cur}. Deals count when they are won or lost; the open pipeline is today’s value.</p>
      <TargetDialog metric={edit} ws={ws} period={period} start={range.from} existing={edit ? target(edit) : undefined} currency={cur} onClose={() => setEdit(null)} />
    </div>
  );
}

function TargetDialog({ metric, ws, period, start, existing, currency, onClose }: { metric: Metric | null; ws: string; period: Period; start: string; existing?: KpiTarget; currency: string; onClose: () => void }) {
  const invalidate = useInvalidate();
  const [value, setValue] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => { setValue(existing ? String(existing.target).replace('.', ',') : ''); }, [existing, metric]);
  if (!metric) return null;
  const info = metricInfo(metric);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    const n = parseAmount(value);
    if (n == null) return toast.error('Enter a number.');
    setBusy(true);
    const { error } = await supabase().from('kpi_targets').upsert({ workspace_id: ws, metric, period, period_start: start, target: n }, { onConflict: 'workspace_id,metric,period,period_start' });
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    void invalidate('kpi_targets');
    onClose();
  }
  async function remove() {
    if (!existing) return;
    const { error } = await supabase().from('kpi_targets').delete().eq('id', existing.id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('kpi_targets');
    onClose();
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Target: ${info.label}`} description={`${periodLabel(start, period)}${info.lowerIsBetter ? ' — a ceiling: stay below it' : ''}`}>
        <form onSubmit={save} className="grid gap-3">
          <Field label={info.kind === 'money' ? `Target (${currency})` : info.kind === 'pct' ? 'Target (%)' : 'Target'} htmlFor="kt-v">
            <Input id="kt-v" autoFocus inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} />
          </Field>
          <DialogFooter>
            {existing && <Button type="button" variant="ghost" className="text-destructive" onClick={remove}><Target />Remove</Button>}
            <Button type="submit" loading={busy}>Save target</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

