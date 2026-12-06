'use client';
import * as React from 'react';
import { toast } from 'sonner';
import { AlertTriangle, Handshake, Plus } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate } from '@/lib/data';
import { attention, OPEN_STAGES, pipeline, probability, stageLabel, weighted, type Deal, type Stage } from '@/lib/domain/business';
import { fmtDate } from '@/lib/domain/dates';
import { fmtMoney } from '@/lib/domain/money';
import { cn, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Badge, Card, EmptyState, Skeleton } from '@/components/ui/misc';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { Segmented } from '@/components/life/shared';
import { isMissingTable, MigrationNeeded } from '@/components/finance/wealth';
import { BUSINESS_MIGRATION, DealDialog, LogActivity, useActivities, useBizContacts, useDeals, ACTIVITY_LABEL } from './shared';

/** Kanban board of open deals (drag a card, or use its stage menu), plus won and lost. */
export function PipelineTab() {
  const deals = useDeals();
  const contacts = useBizContacts();
  const acts = useActivities();
  const invalidate = useInvalidate();
  const [edit, setEdit] = React.useState<Partial<Deal> | null>(null);
  const [open, setOpen] = React.useState<Deal | null>(null);
  const [closed, setClosed] = React.useState<'open' | 'won' | 'lost'>('open');
  const [drag, setDrag] = React.useState<string | null>(null);
  const [over, setOver] = React.useState<Stage | null>(null);

  if (deals.error) return isMissingTable(deals.error) ? <MigrationNeeded file={BUSINESS_MIGRATION} /> : <p className="text-sm text-destructive">{errorMessage(deals.error)}</p>;
  if (!deals.data) return <div className="grid gap-3 sm:grid-cols-4"><Skeleton className="h-60" /><Skeleton className="h-60" /><Skeleton className="h-60" /><Skeleton className="h-60" /></div>;

  const list = deals.data;
  const currencies = [...new Set(list.map((x) => x.currency))];
  const cur = currencies.length === 1 ? currencies[0] : null;
  const contactName = (id: string | null) => { const c = contacts.data?.find((x) => x.id === id); return c ? c.company || c.name : null; };
  const nudges = attention(list, acts.data ?? [], new Date());
  const sum = pipeline(cur ? list : list.filter((x) => x.currency === (currencies[0] ?? 'EUR')));

  async function move(id: string, stage: Stage) {
    const d = list.find((x) => x.id === id);
    if (!d || d.stage === stage) return;
    const { error } = await supabase().from('deals').update({ stage }).eq('id', id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('deals');
    toast.success(stage === 'won' ? `🎉 Won: ${d.title}` : `Moved to ${stageLabel(stage)}`);
  }

  const card = (x: Deal) => (
    <li key={x.id} draggable onDragStart={() => setDrag(x.id)} onDragEnd={() => { setDrag(null); setOver(null); }}
      className={cn('rounded-lg border bg-card p-2.5 text-sm shadow-sm', drag === x.id && 'opacity-50')}>
      <button className="w-full text-left" onClick={() => setOpen(x)}>
        <p className="font-medium leading-snug">{x.title}</p>
        {contactName(x.contact_id) && <p className="truncate text-xs text-muted-foreground">{contactName(x.contact_id)}</p>}
        <p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs tabular-nums">
          <span className="font-medium">{fmtMoney(x.value, x.currency)}</span>
          {OPEN_STAGES.includes(x.stage) && <span className="text-muted-foreground">{probability(x)} %</span>}
          {x.expected_close && <span className="text-muted-foreground">· {fmtDate(x.expected_close, 'd MMM')}</span>}
        </p>
      </button>
      <Select aria-label={`Stage of ${x.title}`} className="mt-1.5 h-7 text-xs" value={x.stage} onChange={(e) => move(x.id, e.target.value as Stage)}>
        {[...OPEN_STAGES, 'won', 'lost'].map((s) => <option key={s} value={s}>{stageLabel(s as Stage)}</option>)}
      </Select>
    </li>
  );

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented label="Show" value={closed} onChange={setClosed} options={[{ value: 'open', label: 'Open' }, { value: 'won', label: 'Won' }, { value: 'lost', label: 'Lost' }]} />
        <p className="flex-1 text-sm text-muted-foreground">
          {cur ? <>Open: <strong className="text-foreground">{fmtMoney(sum.filter((s) => OPEN_STAGES.includes(s.stage)).reduce((a, s) => a + s.value, 0), cur)}</strong> · weighted {fmtMoney(sum.filter((s) => OPEN_STAGES.includes(s.stage)).reduce((a, s) => a + s.weighted, 0), cur)}</> : 'Deals in several currencies — totals per currency in Reports.'}
        </p>
        <Button size="sm" onClick={() => setEdit({ stage: 'lead' })}><Plus />Deal</Button>
      </div>

      {nudges.length > 0 && closed === 'open' && (
        <Card className="p-3">
          <p className="mb-1.5 flex items-center gap-1.5 text-sm font-medium"><AlertTriangle className="size-4 text-warning" />Needs attention</p>
          <ul className="grid gap-1 text-sm">
            {nudges.slice(0, 5).map((n) => <li key={n.deal.id}><button className="text-left hover:underline" onClick={() => setOpen(n.deal)}>{n.deal.title}</button> <span className="text-muted-foreground">— {n.reason}</span></li>)}
          </ul>
        </Card>
      )}

      {!list.length ? <EmptyState icon={<Handshake />} title="No deals yet" body="Add an opportunity and move it through the stages until it’s won." action={<Button size="sm" onClick={() => setEdit({ stage: 'lead' })}><Plus />Deal</Button>} /> : closed === 'open' ? (
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
          {OPEN_STAGES.map((s) => {
            const col = list.filter((x) => x.stage === s);
            const total = sum.find((x) => x.stage === s)!;
            return (
              <section key={s} aria-label={stageLabel(s)}
                onDragOver={(e) => { e.preventDefault(); setOver(s); }} onDragLeave={() => setOver((o) => (o === s ? null : o))}
                onDrop={(e) => { e.preventDefault(); if (drag) void move(drag, s); setDrag(null); setOver(null); }}
                className={cn('flex min-h-40 flex-col gap-2 rounded-xl bg-muted/40 p-2', over === s && 'ring-2 ring-primary')}>
                <header className="flex items-baseline justify-between px-1">
                  <h3 className="text-sm font-semibold">{stageLabel(s)} <span className="font-normal text-muted-foreground">{col.length}</span></h3>
                  {cur && <span className="text-xs tabular-nums text-muted-foreground">{fmtMoney(total.value, cur, { compact: true })}</span>}
                </header>
                <ul className="grid gap-2">{col.map(card)}</ul>
              </section>
            );
          })}
        </div>
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{list.filter((x) => x.stage === closed).map(card)}</ul>
      )}

      <DealDialog initial={edit} open={Boolean(edit)} onOpenChange={(o) => !o && setEdit(null)} />
      <DealDetail deal={open} onClose={() => setOpen(null)} onEdit={(d) => { setOpen(null); setEdit(d); }} contactName={contactName} />
    </div>
  );
}

function DealDetail({ deal, onClose, onEdit, contactName }: { deal: Deal | null; onClose: () => void; onEdit: (d: Deal) => void; contactName: (id: string | null) => string | null }) {
  const acts = useActivities(deal ? { deal: deal.id } : undefined);
  const invalidate = useInvalidate();
  const { workspace } = useApp();
  if (!deal) return null;
  async function remove() {
    if (!confirm(`Delete the deal “${deal!.title}” and its activity log?`)) return;
    const { error } = await supabase().from('deals').delete().eq('id', deal!.id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('deals', 'crm_activities');
    onClose();
  }
  return (
    <DealSheet title={deal.title} onClose={onClose}>
      <div className="grid gap-3 text-sm">
        <div className="flex flex-wrap gap-2">
          <Badge tone={deal.stage === 'won' ? 'success' : deal.stage === 'lost' ? 'danger' : 'sky'}>{stageLabel(deal.stage)}</Badge>
          <Badge tone="outline">{workspace(deal.workspace_id)?.name}</Badge>
          {contactName(deal.contact_id) && <Badge tone="lavender">{contactName(deal.contact_id)}</Badge>}
        </div>
        <dl className="grid grid-cols-2 gap-2">
          <div><dt className="text-xs text-muted-foreground">Value</dt><dd className="font-medium tabular-nums">{fmtMoney(deal.value, deal.currency)}</dd></div>
          <div><dt className="text-xs text-muted-foreground">Weighted</dt><dd className="tabular-nums">{fmtMoney(weighted(deal), deal.currency)} ({probability(deal)} %)</dd></div>
          <div><dt className="text-xs text-muted-foreground">Expected close</dt><dd>{deal.expected_close ? fmtDate(deal.expected_close) : '—'}</dd></div>
          <div><dt className="text-xs text-muted-foreground">{deal.closed_at ? 'Closed' : 'Source'}</dt><dd>{deal.closed_at ? fmtDate(deal.closed_at) : deal.source ?? '—'}</dd></div>
        </dl>
        {deal.lost_reason && <p className="text-muted-foreground">Lost because: {deal.lost_reason}</p>}
        {deal.notes && <p className="whitespace-pre-wrap">{deal.notes}</p>}
        <div className="flex gap-2"><Button size="sm" variant="outline" onClick={() => onEdit(deal)}>Edit</Button><Button size="sm" variant="ghost" className="text-destructive" onClick={remove}>Delete</Button></div>
        <h3 className="mt-2 font-medium">Activity</h3>
        <LogActivity workspaceId={deal.workspace_id} dealId={deal.id} contactId={deal.contact_id} label={deal.title} />
        <ActivityList items={acts.data ?? []} />
      </div>
    </DealSheet>
  );
}

export function ActivityList({ items }: { items: { id: string; kind: keyof typeof ACTIVITY_LABEL; summary: string; happened_at: string; task_id: string | null }[] }) {
  if (!items.length) return <p className="text-xs text-muted-foreground">Nothing logged yet.</p>;
  return (
    <ol className="grid gap-2 border-l pl-3">
      {items.map((a) => (
        <li key={a.id} className="text-sm">
          <p className="text-xs text-muted-foreground">{ACTIVITY_LABEL[a.kind]} · {new Date(a.happened_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}{a.task_id ? ' · follow-up task' : ''}</p>
          <p className="whitespace-pre-wrap">{a.summary}</p>
        </li>
      ))}
    </ol>
  );
}

export function DealSheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <SheetContent title={title}>{children}</SheetContent>
    </Dialog>
  );
}
