'use client';
import * as React from 'react';
import { Suspense } from 'react';
import dynamic from 'next/dynamic';
import { useSearchParams } from 'next/navigation';
import { addDays, endOfMonth, startOfMonth } from 'date-fns';
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useInvalidate } from '@/lib/data';
import { useAgendaSources } from '@/lib/hooks';
import { buildAgenda, SOURCE_LABEL, type AgendaItem, type AgendaSource } from '@/lib/domain/agenda';
import { iso } from '@/lib/domain/dates';
import { errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Select } from '@/components/ui/form';
import { Card, PageHeader, Skeleton } from '@/components/ui/misc';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useQuickAdd } from '@/components/shell/quick-add';
import { useOpenAgendaItem } from '@/components/agenda-list';
import type { CalView } from '@/components/calendar-view';
import { CalendarSyncBar } from '@/components/integrations/calendar';

const CalendarView = dynamic(() => import('@/components/calendar-view').then((m) => m.CalendarView), { ssr: false, loading: () => <Skeleton className="h-[600px]" /> });

const VIEWS: { v: CalView; l: string }[] = [
  { v: 'timeGridDay', l: 'Day' }, { v: 'timeGridWeek', l: 'Week' }, { v: 'dayGridMonth', l: 'Month' }, { v: 'multiMonthYear', l: 'Year' }, { v: 'listWeek', l: 'Agenda' },
];
const SOURCES: AgendaSource[] = ['event', 'task', 'payable', 'receivable', 'recurring', 'contract_deadline', 'contract_end'];
const SWATCH: Record<string, string> = { event: 'var(--c-sky)', task: 'var(--c-sage)', payable: 'var(--c-rose)', receivable: 'var(--c-teal)', recurring: 'var(--c-amber)', contract_deadline: 'var(--destructive)', contract_end: 'var(--c-lavender)' };

export default function CalendarPage() {
  return <Suspense><CalendarInner /></Suspense>;
}

type Api = { prev: () => void; next: () => void; today: () => void; changeView: (v: string, d?: Date) => void; gotoDate: (d: Date) => void };

function CalendarInner() {
  const params = useSearchParams();
  const initialDate = params.get('date') ? new Date(params.get('date') + 'T09:00:00') : undefined;
  const quick = useQuickAdd();
  const openItem = useOpenAgendaItem();
  const invalidate = useInvalidate();
  const ref = React.useRef<{ getApi: () => Api }>(null);
  const [view, setView] = React.useState<CalView>(initialDate ? 'timeGridDay' : 'dayGridMonth');
  const [title, setTitle] = React.useState('');
  const [range, setRange] = React.useState({ from: addDays(startOfMonth(new Date()), -7), to: addDays(endOfMonth(new Date()), 7) });
  const [colorBy, setColorBy] = React.useState<'type' | 'workspace'>('type');
  const [hidden, setHidden] = React.useState<Set<AgendaSource>>(new Set());
  const { data, loading, error } = useAgendaSources(range.from, range.to);

  React.useEffect(() => { if (window.matchMedia('(max-width: 640px)').matches && !initialDate) setView('listWeek'); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { if (initialDate) ref.current?.getApi().gotoDate(initialDate); }, [params]); // eslint-disable-line react-hooks/exhaustive-deps

  const items = React.useMemo(() => buildAgenda(data, range.from, range.to).filter((i) => !hidden.has(i.source === 'payment' ? 'payable' : i.source)), [data, range, hidden]);
  const api = () => ref.current?.getApi();

  async function move(it: AgendaItem, start: Date, allDay: boolean, end: Date | null): Promise<boolean> {
    const db = supabase();
    let res;
    if (it.source === 'task') res = await db.from('tasks').update({ due_at: start.toISOString(), due_all_day: allDay }).eq('id', it.id);
    else if (it.source === 'event') res = await db.from('events').update({ start_at: start.toISOString(), end_at: end ? end.toISOString() : null, all_day: allDay }).eq('id', it.id);
    else if (it.source === 'payable' || it.source === 'receivable') res = await db.from('transactions').update({ due_date: iso(start) }).eq('id', it.id);
    else return false;
    if (res.error) { toast.error(errorMessage(res.error)); return false; }
    void invalidate('tasks', 'events', 'transactions');
    toast.success('Moved');
    return true;
  }

  return (
    <div>
      <PageHeader title="Calendar" subtitle="Appointments, tasks, payments and contract deadlines — all in one place." actions={<Button size="sm" onClick={() => quick.openEvent()}><Plus />Appointment</Button>} />
      <Card className="p-3 sm:p-4">
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1">
            <Button size="icon-sm" variant="outline" onClick={() => api()?.prev()} aria-label="Previous"><ChevronLeft /></Button>
            <Button size="sm" variant="outline" onClick={() => api()?.today()}>Today</Button>
            <Button size="icon-sm" variant="outline" onClick={() => api()?.next()} aria-label="Next"><ChevronRight /></Button>
          </div>
          <h2 className="min-w-0 flex-1 truncate text-base font-semibold" aria-live="polite">{title}</h2>
          <Tabs value={view} onValueChange={(v) => { setView(v as CalView); api()?.changeView(v); }}>
            <TabsList>{VIEWS.map((x) => <TabsTrigger key={x.v} value={x.v}>{x.l}</TabsTrigger>)}</TabsList>
          </Tabs>
          <Select value={colorBy} onChange={(e) => setColorBy(e.target.value as 'type' | 'workspace')} className="h-9 w-auto" aria-label="Colour by">
            <option value="type">Colour by type</option><option value="workspace">Colour by workspace</option>
          </Select>
        </div>
        <div className="mb-3 flex flex-wrap gap-1.5" role="group" aria-label="Show item types">
          {SOURCES.map((s) => {
            const on = !hidden.has(s);
            return (
              <button key={s} aria-pressed={on} onClick={() => setHidden((h) => { const n = new Set(h); if (on) n.add(s); else n.delete(s); return n; })}
                className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-opacity ${on ? '' : 'opacity-45'}`}>
                <span className="size-2 rounded-full" style={{ background: SWATCH[s] }} />{SOURCE_LABEL[s]}
              </button>
            );
          })}
        </div>
        <CalendarSyncBar />
        {error && <p className="mb-2 text-sm text-destructive">{errorMessage(error)}</p>}
        <div className={loading ? 'opacity-60 transition-opacity' : 'transition-opacity'}>
          <CalendarView
            calRef={ref as never}
            view={view}
            date={initialDate}
            items={items}
            colorBy={colorBy}
            onRange={(from, to, t) => { setTitle(t); setRange((r) => (r.from.getTime() === from.getTime() && r.to.getTime() === to.getTime() ? r : { from, to })); }}
            onItemClick={openItem}
            onMove={move}
            onDateClick={(d, allDay) => quick.openEvent({ start_at: d.toISOString(), all_day: allDay, end_at: allDay ? null : new Date(d.getTime() + 3600000).toISOString() })}
          />
        </div>
        <p className="mt-3 text-xs text-muted-foreground">Tasks, payments and contract dates are shown from their own records — editing them here updates the original. Drag tasks, appointments and open payments to reschedule.</p>
      </Card>
    </div>
  );
}
