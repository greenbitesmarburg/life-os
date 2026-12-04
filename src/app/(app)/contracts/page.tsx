'use client';
import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import useSWR from 'swr';
import { addDays } from 'date-fns';
import { motion } from 'framer-motion';
import { AlertTriangle, CalendarClock, CheckCircle2, ListPlus, Pencil, Plus, ScrollText, Send, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate } from '@/lib/data';
import { useContracts } from '@/lib/hooks';
import { contractSchedule, FREQUENCY_LABEL, type ContractSchedule } from '@/lib/domain/contracts';
import { d, fmtDate, iso, today } from '@/lib/domain/dates';
import { fmtMoney } from '@/lib/domain/money';
import type { Contract, ContractStatus, Transaction } from '@/lib/types';
import { cn, colorVar, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Badge, Card, EmptyState, PageHeader, Skeleton, Stat, type BadgeTone } from '@/components/ui/misc';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { ContractForm, CONTRACT_STATUS } from '@/components/forms/contract-form';
import { Attachments } from '@/components/documents/attachments';
import { useQuickAdd } from '@/components/shell/quick-add';

export default function ContractsPage() {
  return <Suspense><Contracts /></Suspense>;
}

const STATE_TONE: Record<ContractSchedule['state'], BadgeTone> = { ok: 'sage', soon: 'warn', urgent: 'danger', missed: 'danger', none: 'default', done: 'outline' };

function DeadlineBadge({ s, c }: { s: ContractSchedule; c: Contract }) {
  if (c.status === 'cancelled') return <Badge tone="outline">Cancelled</Badge>;
  if (c.status === 'expired') return <Badge tone="outline">Expired</Badge>;
  if (c.status === 'cancellation_sent') return <Badge tone="lavender"><Send />Ends {fmtDate(s.termEnd, 'd MMM yy')}</Badge>;
  if (s.cancellationDeadline) return <Badge tone={STATE_TONE[s.state]}>{s.daysToDeadline === 0 ? 'Cancel today' : `Cancel within ${s.daysToDeadline} d`}</Badge>;
  if (s.termEnd) return <Badge tone="default">Ends {fmtDate(s.termEnd, 'd MMM yy')}</Badge>;
  return <Badge tone="default">Any time</Badge>;
}

function Contracts() {
  const params = useSearchParams();
  const router = useRouter();
  const { openContract } = useQuickAdd();
  const { workspace, selected, categories } = useApp();
  const { data, error, isLoading } = useContracts();
  const [q, setQ] = React.useState('');
  const [filter, setFilter] = React.useState<'current' | 'subscriptions' | 'attention' | 'ended' | 'all'>('current');
  const openId = params.get('open');

  const rows = React.useMemo(() => (data ?? []).map((c) => ({ c, s: contractSchedule(c, today()) })), [data]);
  const current = rows.filter((r) => r.c.status !== 'cancelled' && r.c.status !== 'expired');
  const monthly = current.reduce((s, r) => s + r.s.monthly, 0);
  const subsMonthly = current.filter((r) => r.c.is_subscription).reduce((s, r) => s + r.s.monthly, 0);
  const attention = current.filter((r) => r.s.state === 'urgent' || r.s.state === 'soon' || r.c.status === 'cancellation_planned');

  const shown = rows
    .filter((r) => filter === 'all' || (filter === 'current' && current.includes(r)) || (filter === 'subscriptions' && r.c.is_subscription && current.includes(r)) || (filter === 'attention' && attention.includes(r)) || (filter === 'ended' && !current.includes(r)))
    .filter((r) => !q || `${r.c.partner} ${r.c.title} ${r.c.contract_number ?? ''}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (a.s.daysToDeadline ?? 9999) - (b.s.daysToDeadline ?? 9999) || a.c.partner.localeCompare(b.c.partner));

  return (
    <div>
      <PageHeader title="Contracts & subscriptions" subtitle="Know every cancellation deadline before it passes." actions={<Button size="sm" onClick={() => openContract()}><Plus />Add contract</Button>} />
      <div className="mb-4 grid grid-cols-2 gap-3 md:grid-cols-4">
        <Card className="p-4"><Stat label="Active contracts" value={current.length} /></Card>
        <Card className="p-4"><Stat label="Fixed costs / month" value={fmtMoney(monthly)} hint={`${fmtMoney(monthly * 12)} / year`} /></Card>
        <Card className="p-4"><Stat label="Subscriptions / month" value={fmtMoney(subsMonthly)} hint={`${fmtMoney(subsMonthly * 12)} / year`} /></Card>
        <Card className={cn('p-4', attention.length && 'border-warning/50')}><Stat label="Need a decision" value={attention.length} hint="deadline within reminder window" tone={attention.length ? 'bad' : 'neutral'} /></Card>
      </div>
      <div className="mb-3 flex flex-wrap gap-2">
        <Select value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)} className="w-auto" aria-label="Filter">
          <option value="current">Current</option><option value="attention">Needs attention</option><option value="subscriptions">Subscriptions</option><option value="ended">Ended / cancelled</option><option value="all">All</option>
        </Select>
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search partner, contract…" className="max-w-xs" aria-label="Search contracts" />
      </div>
      {error && <p className="text-sm text-destructive">{errorMessage(error)}</p>}
      {isLoading && !data ? <Skeleton className="h-64" /> : rows.length === 0 ? (
        <EmptyState icon={<ScrollText />} title="No contracts yet" body="Add insurance, phone, internet, gym, software or leases. Life OS calculates the cancellation deadline and reminds you in time." action={<Button onClick={() => openContract()}><Plus />Add your first contract</Button>} />
      ) : (
        <Card className="overflow-hidden">
          <ul>
            {shown.map(({ c, s }, i) => {
              const ws = workspace(c.workspace_id);
              const cat = categories.find((x) => x.id === c.category_id);
              return (
                <motion.li key={c.id} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: Math.min(i, 10) * 0.02 }} className="border-b last:border-0">
                  <button onClick={() => router.push(`/contracts?open=${c.id}`, { scroll: false })} className="grid w-full grid-cols-[1fr_auto] items-center gap-x-4 gap-y-1 px-4 py-3 text-left hover:bg-muted/40 md:grid-cols-[2fr_1fr_1fr_auto]">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{c.partner} <span className="font-normal text-muted-foreground">· {c.title}</span></p>
                      <p className="truncate text-xs text-muted-foreground">
                        {selected === 'all' && ws && <><span className="mr-1 inline-block size-1.5 rounded-full align-middle" style={{ background: colorVar(ws.color) }} />{ws.name} · </>}
                        {cat?.name ?? (c.is_subscription ? 'Subscription' : 'Contract')}
                        {c.notice_period_value > 0 && ` · ${c.notice_period_value} ${c.notice_period_unit} notice`}
                      </p>
                    </div>
                    <p className="hidden text-sm tabular-nums md:block">{c.amount > 0 ? <>{fmtMoney(c.amount, c.currency)} <span className="text-xs text-muted-foreground">{FREQUENCY_LABEL[c.billing_frequency].toLowerCase()}</span></> : '—'}</p>
                    <p className="hidden text-sm md:block">{s.cancellationDeadline ? <><span className="text-xs text-muted-foreground">Deadline </span>{fmtDate(s.cancellationDeadline)}</> : s.termEnd ? <><span className="text-xs text-muted-foreground">Ends </span>{fmtDate(s.termEnd)}</> : <span className="text-xs text-muted-foreground">No fixed term</span>}</p>
                    <DeadlineBadge s={s} c={c} />
                  </button>
                </motion.li>
              );
            })}
            {shown.length === 0 && <li className="px-4 py-8 text-center text-sm text-muted-foreground">No contracts match this filter.</li>}
          </ul>
        </Card>
      )}
      <ContractDetail id={openId} onClose={() => router.push('/contracts', { scroll: false })} />
    </div>
  );
}

function ContractDetail({ id, onClose }: { id: string | null; onClose: () => void }) {
  const invalidate = useInvalidate();
  const { openTask } = useQuickAdd();
  const [editing, setEditing] = React.useState(false);
  React.useEffect(() => setEditing(false), [id]);
  const { data, mutate } = useSWR(id ? ['contract', id] : null, async () => {
    const [c, p] = await Promise.all([
      supabase().from('contracts').select('*').eq('id', id!).single(),
      supabase().from('transactions').select('*').eq('contract_id', id!).order('booking_date', { ascending: false }).limit(24),
    ]);
    if (c.error) throw c.error;
    return { c: c.data as Contract, payments: (p.data ?? []) as Transaction[] };
  });
  const c = data?.c;
  const s = c ? contractSchedule(c, today()) : null;

  async function setStatus(status: ContractStatus) {
    if (!c) return;
    const patch: Partial<Contract> = { status };
    if (status === 'cancellation_sent') patch.cancellation_sent_at = iso(today());
    if (status === 'cancelled') { patch.cancellation_confirmed_at = iso(today()); patch.end_date = c.end_date ?? s?.termEnd ?? iso(today()); }
    const { error } = await supabase().from('contracts').update(patch).eq('id', c.id);
    if (error) return toast.error(errorMessage(error));
    // stop future automatic payments once it has ended
    if (status === 'cancelled' || status === 'cancellation_sent') {
      await supabase().from('recurring_transactions').update({ end_date: patch.end_date ?? s?.termEnd ?? null }).eq('contract_id', c.id);
    }
    void mutate(); void invalidate('contracts', 'recurring_transactions');
    toast.success(status === 'cancellation_sent' ? 'Marked as sent — keep the confirmation in Documents.' : 'Status updated');
  }
  async function remove() {
    if (!c || !confirm(`Delete the contract with ${c.partner}? Linked payments stay in Finance. This cannot be undone.`)) return;
    const { error } = await supabase().from('contracts').delete().eq('id', c.id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('contracts');
    toast.success('Contract deleted');
    onClose();
  }

  return (
    <Dialog open={Boolean(id)} onOpenChange={(o) => !o && onClose()}>
      <SheetContent title={c ? `${c.partner} · ${c.title}` : 'Contract'} description={c?.contract_number ? `No. ${c.contract_number}` : undefined}>
        {!c || !s ? <p className="text-sm text-muted-foreground">Loading…</p> : editing ? (
          <ContractForm initial={c} onDone={() => { setEditing(false); void mutate(); }} />
        ) : (
          <div className="grid gap-6">
            <div className={cn('rounded-xl p-4', s.state === 'urgent' ? 'bg-destructive/10' : s.state === 'soon' ? 'bg-warning/10' : 'bg-accent')}>
              <p className="flex items-center gap-2 text-sm font-medium">{s.state === 'urgent' || s.state === 'soon' ? <AlertTriangle className="size-4" /> : c.status === 'cancelled' ? <CheckCircle2 className="size-4" /> : <CalendarClock className="size-4" />}
                {s.cancellationDeadline ? `Cancellation deadline ${fmtDate(s.cancellationDeadline, 'EEEE, d MMMM yyyy')}` : s.label}
              </p>
              {s.cancellationDeadline && <p className="mt-1 text-sm text-muted-foreground">{s.daysToDeadline} days left. If the cancellation arrives in time the contract ends on {fmtDate(s.termEnd)}; otherwise it renews for {c.renewal_term_months} months.</p>}
              {c.status === 'cancellation_sent' && <p className="mt-1 text-sm text-muted-foreground">Cancellation sent on {fmtDate(c.cancellation_sent_at)}. Mark it confirmed once the partner replies.</p>}
            </div>

            <div className="flex flex-wrap gap-2">
              {(c.status === 'active' || c.status === 'cancellation_planned') && <Button size="sm" onClick={() => setStatus('cancellation_sent')}><Send />Cancellation sent</Button>}
              {c.status === 'active' && <Button size="sm" variant="outline" onClick={() => setStatus('cancellation_planned')}>Plan to cancel</Button>}
              {c.status === 'cancellation_sent' && <Button size="sm" onClick={() => setStatus('cancelled')}><CheckCircle2 />Cancellation confirmed</Button>}
              {s.cancellationDeadline && c.status !== 'cancellation_sent' && (
                <Button size="sm" variant="outline" onClick={() => openTask({ title: `Cancel ${c.partner} – ${c.title}`, workspace_id: c.workspace_id, priority: 'high', due_at: addDays(d(s.cancellationDeadline!), -Math.min(7, Math.max(0, s.daysToDeadline! - 1))).toISOString(), due_all_day: true, notes: `Deadline ${s.cancellationDeadline}. Contract no. ${c.contract_number ?? '—'}.` })}><ListPlus />Cancellation task</Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setEditing(true)}><Pencil />Edit</Button>
              <Button size="sm" variant="ghost" className="ml-auto text-destructive" onClick={remove}><Trash2 />Delete</Button>
            </div>

            <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm">
              <Info k="Amount" v={c.amount > 0 ? `${fmtMoney(c.amount, c.currency)} ${FREQUENCY_LABEL[c.billing_frequency].toLowerCase()}` : '—'} />
              <Info k="Cost" v={s.monthly ? `${fmtMoney(s.monthly)} / month · ${fmtMoney(s.yearly)} / year` : '—'} />
              <Info k="Start" v={fmtDate(c.start_date)} />
              <Info k="Minimum term" v={c.initial_term_months ? `${c.initial_term_months} months` : c.end_date ? `until ${fmtDate(c.end_date)}` : 'open-ended'} />
              <Info k="Notice period" v={c.notice_period_value ? `${c.notice_period_value} ${c.notice_period_unit}${c.notice_anytime ? ' (any time after min. term)' : ''}` : 'none'} />
              <Info k="Renewal" v={c.auto_renew ? `automatic, ${c.renewal_term_months} months` : 'no automatic renewal'} />
              <Info k="Reminder" v={`${c.remind_days_before} days before deadline`} />
              <Info k="Status" v={CONTRACT_STATUS.find((x) => x.value === c.status)?.label ?? c.status} />
            </dl>
            {c.notes && <p className="whitespace-pre-wrap rounded-lg bg-muted/60 p-3 text-sm">{c.notes}</p>}

            <section>
              <h3 className="mb-2 text-sm font-medium">Payments</h3>
              {data!.payments.length === 0 ? <p className="text-sm text-muted-foreground">No payments linked yet.</p> : (
                <ul className="divide-y rounded-lg border text-sm">
                  {data!.payments.map((p) => <li key={p.id} className="flex justify-between px-3 py-2"><span>{fmtDate(p.booking_date)} <span className="text-muted-foreground">· {p.status === 'paid' ? 'paid' : 'open'}</span></span><span className="tabular-nums">{fmtMoney(p.amount, p.currency)}</span></li>)}
                </ul>
              )}
            </section>
            <Attachments target={{ contract_id: c.id }} workspaceId={c.workspace_id} />
          </div>
        )}
      </SheetContent>
    </Dialog>
  );
}

function Info({ k, v }: { k: string; v: React.ReactNode }) {
  return <div><dt className="text-xs text-muted-foreground">{k}</dt><dd>{v}</dd></div>;
}
