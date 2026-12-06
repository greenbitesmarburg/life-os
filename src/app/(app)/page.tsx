'use client';
import * as React from 'react';
import Link from 'next/link';
import { addDays, endOfDay, format, startOfDay } from 'date-fns';
import { motion } from 'framer-motion';
import { AlertCircle, ArrowRight, CalendarDays, CheckSquare, Inbox, LayoutGrid, PiggyBank, ScanLine, ScrollText, TrendingDown, TrendingUp, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { useApp, useRows } from '@/lib/data';
import { useAgendaSources, useFinanceData } from '@/lib/hooks';
import { buildAgenda } from '@/lib/domain/agenda';
import { budgetVsActual, monthRange, monthlySeries, totals } from '@/lib/domain/finance';
import { contractSchedule } from '@/lib/domain/contracts';
import { fmtMoney } from '@/lib/domain/money';
import { fmtDate, today } from '@/lib/domain/dates';
import { supabase } from '@/lib/supabase/client';
import type { InboxItem } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Badge, Card, CardHeader, Checkbox, Progress, Skeleton, Stat } from '@/components/ui/misc';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { AgendaList } from '@/components/agenda-list';
import { CashflowChart } from '@/components/charts';
import { useQuickAdd } from '@/components/shell/quick-add';
import { ReviewWidget } from '@/components/experience/review';
import { CaptureWidget } from '@/components/experience/capture';
import { isEnabled } from '@/lib/features';

const WIDE = new Set(['agenda', 'cashflow', 'upcoming']);

const WIDGETS: { id: string; label: string }[] = [
  { id: 'agenda', label: "Today's agenda" },
  { id: 'overdue', label: 'Overdue & attention' },
  { id: 'tasks', label: 'Pending tasks' },
  { id: 'money', label: 'This month' },
  { id: 'cashflow', label: 'Cash flow' },
  { id: 'budgets', label: 'Budgets' },
  { id: 'contracts', label: 'Contracts & subscriptions' },
  { id: 'upcoming', label: 'Next 7 days' },
  ...(isEnabled('reviews') ? [{ id: 'review', label: 'Daily review' }] : []),
  ...(isEnabled('pwa') ? [{ id: 'capture', label: 'Quick capture (works offline)' }] : []),
];

export default function Dashboard() {
  const { profile, user, refreshProfile, workspace, selected } = useApp();
  const quick = useQuickAdd();
  const now = React.useMemo(() => new Date(), []);
  const range = React.useMemo(() => ({ from: startOfDay(addDays(now, -60)), to: endOfDay(addDays(now, 8)) }), [now]);
  const agenda = useAgendaSources(range.from, range.to);
  const { txs, budgets } = useFinanceData(6);
  const { categories } = useApp();
  const inbox = useRows<InboxItem>('inbox_items', { scoped: false, key: 'new', build: (q) => q.eq('status', 'new') });
  const [customise, setCustomise] = React.useState(false);
  const widgets = (profile.dashboard_widgets?.length ? profile.dashboard_widgets : WIDGETS.map((w) => w.id)).filter((id) => WIDGETS.some((w) => w.id === id));

  const items = React.useMemo(() => buildAgenda(agenda.data, range.from, range.to, now), [agenda.data, range, now]);
  const todayItems = items.filter((i) => i.start >= startOfDay(now) && i.start <= endOfDay(now));
  const upcoming = items.filter((i) => i.start > endOfDay(now));
  const overdue = items.filter((i) => i.overdue);
  const openTasks = agenda.data.tasks.filter((t) => t.status !== 'done' && !t.parent_id);

  const t = txs.data ? totals(txs.data, monthRange().from, monthRange().to) : null;
  const series = React.useMemo(() => (txs.data ? monthlySeries(txs.data, 6) : []), [txs.data]);
  const budgetLines = txs.data && budgets.data ? budgetVsActual(budgets.data, txs.data, categories) : [];
  const contractRows = agenda.data.contracts.map((c) => ({ c, s: contractSchedule(c, today()) }));
  const deadlines = contractRows.filter((r) => r.s.cancellationDeadline && r.s.daysToDeadline != null && r.s.daysToDeadline <= 60 && r.c.status !== 'cancellation_sent').sort((a, b) => a.s.daysToDeadline! - b.s.daysToDeadline!);
  const subsMonthly = contractRows.filter((r) => r.c.status !== 'cancelled' && r.c.status !== 'expired').reduce((s, r) => s + r.s.monthly, 0);

  const hour = now.getHours();
  const greeting = hour < 5 ? 'Good night' : hour < 12 ? 'Good morning' : hour < 18 ? 'Good afternoon' : 'Good evening';
  const name = profile.display_name ?? user.email?.split('@')[0];

  async function saveWidgets(ids: string[]) {
    const { error } = await supabase().from('profiles').update({ dashboard_widgets: ids }).eq('id', user.id);
    if (error) return toast.error(error.message);
    await refreshProfile();
    setCustomise(false);
  }

  const cards: Record<string, React.ReactNode> = {
    review: <ReviewWidget />,
    capture: <CaptureWidget />,
    agenda: (
      <Card>
        <CardHeader icon={<CalendarDays />} title="Today" subtitle={format(now, 'EEEE, d MMMM')} action={<Button asChild size="sm" variant="ghost"><Link href="/calendar">Calendar<ArrowRight /></Link></Button>} />
        <div className="px-3 pb-3">{agenda.loading ? <ListSkeleton /> : <AgendaList items={todayItems} empty="Nothing due today. Enjoy the space." />}</div>
      </Card>
    ),
    overdue: (
      <Card className={overdue.length || deadlines.some((d) => d.s.state === 'urgent') ? 'border-destructive/30' : ''}>
        <CardHeader icon={<AlertCircle />} title="Needs attention" subtitle={overdue.length ? `${overdue.length} overdue` : 'Nothing overdue'} />
        <div className="px-3 pb-3">
          {agenda.loading ? <ListSkeleton /> : <AgendaList items={overdue.slice(0, 8)} empty="All caught up ✓" />}
          {(inbox.data?.length ?? 0) > 0 && (
            <Link href="/inbox" className="mt-2 flex items-center gap-2 rounded-lg bg-accent px-3 py-2 text-sm text-accent-foreground"><Inbox className="size-4" />{inbox.data!.length} item{inbox.data!.length > 1 ? 's' : ''} waiting in your inbox<ArrowRight className="ml-auto size-4" /></Link>
          )}
        </div>
      </Card>
    ),
    tasks: (
      <Card>
        <CardHeader icon={<CheckSquare />} title="Pending tasks" subtitle={`${openTasks.length} open`} action={<Button asChild size="sm" variant="ghost"><Link href="/tasks">All<ArrowRight /></Link></Button>} />
        <ul className="px-4 pb-4">
          {agenda.loading ? <ListSkeleton /> : openTasks.length === 0 ? <p className="py-2 text-sm text-muted-foreground">No open tasks with a due date.</p> :
            openTasks.sort((a, b) => (a.due_at ?? '9').localeCompare(b.due_at ?? '9')).slice(0, 6).map((tk) => (
              <li key={tk.id}><Link href={`/tasks?open=${tk.id}`} className="flex items-center gap-2 rounded-md py-1.5 text-sm hover:underline">
                <span className={`size-2 rounded-full ${tk.priority === 'urgent' ? 'bg-destructive' : tk.priority === 'high' ? 'bg-amber' : tk.priority === 'medium' ? 'bg-sky' : 'bg-slate'}`} aria-label={`${tk.priority} priority`} />
                <span className="min-w-0 flex-1 truncate">{tk.title}</span>
                <span className="text-xs text-muted-foreground">{tk.due_at ? fmtDate(tk.due_at, 'd MMM') : ''}</span>
              </Link></li>
            ))}
        </ul>
      </Card>
    ),
    money: (
      <Card>
        <CardHeader icon={<Wallet />} title="This month" subtitle={format(now, 'MMMM yyyy')} action={<Button asChild size="sm" variant="ghost"><Link href="/finance">Finance<ArrowRight /></Link></Button>} />
        {t ? (
          <div className="grid grid-cols-2 gap-4 px-4 pb-4">
            <Stat label="Income" value={fmtMoney(t.income)} tone="good" />
            <Stat label="Expenses" value={fmtMoney(t.expense)} />
            <Stat label="Net cash flow" value={fmtMoney(t.net, 'EUR', { sign: true })} tone={t.net >= 0 ? 'good' : 'bad'} />
            <Stat label="Subscriptions / month" value={fmtMoney(subsMonthly)} />
            <Link href="/finance?tab=open" className="rounded-lg bg-muted/60 p-2.5 hover:bg-muted"><Stat label="To pay (open)" value={fmtMoney(t.payables)} hint={t.overduePayables ? `${fmtMoney(t.overduePayables)} overdue` : 'none overdue'} tone={t.overduePayables ? 'bad' : 'neutral'} /></Link>
            <Link href="/finance?tab=open" className="rounded-lg bg-muted/60 p-2.5 hover:bg-muted"><Stat label="To receive" value={fmtMoney(t.receivables)} hint={t.overdueReceivables ? `${fmtMoney(t.overdueReceivables)} late` : 'none late'} tone={t.overdueReceivables ? 'bad' : 'neutral'} /></Link>
          </div>
        ) : <div className="px-4 pb-4"><ListSkeleton /></div>}
      </Card>
    ),
    cashflow: (
      <Card>
        <CardHeader icon={<TrendingUp />} title="Cash flow" subtitle="Paid income vs. expenses, last 6 months" />
        <div className="px-2 pb-3">{txs.data ? (txs.data.length ? <CashflowChart data={series} /> : <EmptyMoney />) : <Skeleton className="mx-2 h-52" />}</div>
      </Card>
    ),
    budgets: (
      <Card>
        <CardHeader icon={<PiggyBank />} title="Budgets" action={<Button asChild size="sm" variant="ghost"><Link href="/finance?tab=budgets">Manage<ArrowRight /></Link></Button>} />
        <div className="space-y-3 px-4 pb-4">
          {budgetLines.length === 0 && <p className="text-sm text-muted-foreground">No budgets yet. Set one to see spending against it.</p>}
          {budgetLines.slice(0, 5).map((b) => (
            <div key={b.budget.id}>
              <div className="mb-1 flex justify-between text-sm"><span className="truncate">{b.name}{selected === 'all' && <span className="text-muted-foreground"> · {workspace(b.budget.workspace_id)?.name}</span>}</span><span className="tabular-nums text-muted-foreground">{fmtMoney(b.spent)} / {fmtMoney(b.limit)}</span></div>
              <Progress value={b.pct} tone={b.state === 'over' ? 'danger' : b.state === 'warn' ? 'warn' : 'primary'} label={b.name} />
            </div>
          ))}
        </div>
      </Card>
    ),
    contracts: (
      <Card>
        <CardHeader icon={<ScrollText />} title="Cancellation deadlines" subtitle="Next 60 days" action={<Button asChild size="sm" variant="ghost"><Link href="/contracts">All<ArrowRight /></Link></Button>} />
        <ul className="space-y-1 px-4 pb-4">
          {deadlines.length === 0 && <p className="text-sm text-muted-foreground">No deadlines coming up.</p>}
          {deadlines.slice(0, 5).map(({ c, s }) => (
            <li key={c.id}><Link href={`/contracts?open=${c.id}`} className="flex items-center gap-2 py-1 text-sm hover:underline">
              <span className="min-w-0 flex-1 truncate">{c.partner} <span className="text-muted-foreground">· {c.title}</span></span>
              <Badge tone={s.state === 'urgent' ? 'danger' : s.state === 'soon' ? 'warn' : 'default'}>{s.daysToDeadline === 0 ? 'today' : `${s.daysToDeadline} d`}</Badge>
            </Link></li>
          ))}
        </ul>
      </Card>
    ),
    upcoming: (
      <Card>
        <CardHeader icon={<CalendarDays />} title="Next 7 days" />
        <div className="px-3 pb-3">{agenda.loading ? <ListSkeleton /> : <AgendaList items={upcoming} grouped empty="Nothing planned for the coming week." />}</div>
      </Card>
    ),
  };

  return (
    <div>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm text-muted-foreground">{format(now, 'EEEE, d MMMM yyyy')}</p>
          <h1 className="text-2xl font-semibold tracking-tight">{greeting}{name ? `, ${name}` : ''}</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={() => quick.openTask()}><CheckSquare />Task</Button>
          <Button size="sm" variant="outline" onClick={() => quick.openEvent()}><CalendarDays />Appointment</Button>
          <Button size="sm" variant="outline" onClick={() => quick.openTransaction({ kind: 'expense' })}><TrendingDown />Expense</Button>
          <Button size="sm" variant="outline" onClick={() => quick.openScan()}><ScanLine />Scan</Button>
          <Button size="sm" variant="ghost" onClick={() => setCustomise(true)} aria-label="Customise dashboard"><LayoutGrid /></Button>
        </div>
      </div>
      {agenda.error && <p className="mb-4 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">Could not load everything: {String(agenda.error.message ?? agenda.error)}</p>}
      <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-3">
        {widgets.map((id, i) => (
          <motion.div key={id} initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.03 }} className={`min-w-0 [&>*]:h-full ${WIDE.has(id) ? 'md:col-span-2' : ''}`}>
            {cards[id]}
          </motion.div>
        ))}
      </div>
      <CustomiseDialog open={customise} onOpenChange={setCustomise} current={widgets} onSave={saveWidgets} />
    </div>
  );
}

function ListSkeleton() {
  return <div className="space-y-2 py-1"><Skeleton className="h-5 w-4/5" /><Skeleton className="h-5 w-3/5" /><Skeleton className="h-5 w-2/3" /></div>;
}

function EmptyMoney() {
  const quick = useQuickAdd();
  return (
    <div className="grid h-52 place-items-center text-center text-sm text-muted-foreground">
      <div>
        <p>No transactions yet.</p>
        <div className="mt-2 flex justify-center gap-2">
          <Button size="sm" variant="outline" onClick={() => quick.openTransaction({ kind: 'income' })}><TrendingUp />Add income</Button>
          <Button size="sm" variant="outline" asChild><Link href="/finance?tab=import">Import CSV</Link></Button>
        </div>
      </div>
    </div>
  );
}

function CustomiseDialog({ open, onOpenChange, current, onSave }: { open: boolean; onOpenChange: (o: boolean) => void; current: string[]; onSave: (ids: string[]) => void }) {
  const [order, setOrder] = React.useState<string[]>([]);
  const [on, setOn] = React.useState<Set<string>>(new Set());
  React.useEffect(() => {
    if (!open) return;
    setOrder([...current, ...WIDGETS.map((w) => w.id).filter((id) => !current.includes(id))]);
    setOn(new Set(current));
  }, [open, current]);
  const move = (i: number, d: number) => setOrder((o) => { const n = [...o]; const j = i + d; if (j < 0 || j >= n.length) return o; [n[i], n[j]] = [n[j], n[i]]; return n; });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Customise dashboard" description="Choose which widgets to show and in which order.">
        <ul className="space-y-1">
          {order.map((id, i) => (
            <li key={id} className="flex items-center gap-3 rounded-lg border px-3 py-2">
              <Checkbox id={`w-${id}`} checked={on.has(id)} onCheckedChange={(v) => setOn((s) => { const n = new Set(s); if (v) n.add(id); else n.delete(id); return n; })} />
              <label htmlFor={`w-${id}`} className="flex-1 text-sm">{WIDGETS.find((w) => w.id === id)?.label}</label>
              <Button size="icon-sm" variant="ghost" onClick={() => move(i, -1)} aria-label="Move up" disabled={i === 0}>↑</Button>
              <Button size="icon-sm" variant="ghost" onClick={() => move(i, 1)} aria-label="Move down" disabled={i === order.length - 1}>↓</Button>
            </li>
          ))}
        </ul>
        <DialogFooter><Button onClick={() => onSave(order.filter((id) => on.has(id)))}>Save</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
