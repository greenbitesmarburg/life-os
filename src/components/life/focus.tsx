'use client';
import * as React from 'react';
import Link from 'next/link';
import { addDays, endOfDay, format, startOfDay, startOfWeek } from 'date-fns';
import { CalendarPlus, Pause, Play, Square, Timer, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import { useAgendaSources, useOpenTasks } from '@/lib/hooks';
import type { CalEvent, FocusSession, Task } from '@/lib/types';
import { buildAgenda } from '@/lib/domain/agenda';
import { focusMinutes, freeSlots } from '@/lib/domain/life';
import { iso, today } from '@/lib/domain/dates';
import { cn, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Card, CardHeader, Skeleton, Stat } from '@/components/ui/misc';
import { LoadError, Segmented } from './shared';

const fmtMin = (m: number) => (m >= 60 ? `${Math.floor(m / 60)} h ${m % 60 ? `${m % 60} min` : ''}`.trim() : `${m} min`);

export function FocusTab() {
  const { user, defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const weekStart = React.useMemo(() => startOfWeek(today(), { weekStartsOn: 1 }), []);
  const since = React.useMemo(() => addDays(weekStart, -28).toISOString(), [weekStart]);
  const sessions = useRows<FocusSession>('focus_sessions', { key: since, build: (q) => q.gte('started_at', since).order('started_at', { ascending: false }).limit(500) });
  const tasks = useOpenTasks();
  const [taskId, setTaskId] = React.useState('');
  const [minutes, setMinutes] = React.useState('25');
  const [, tick] = React.useState(0);

  const running = (sessions.data ?? []).find((s) => !s.ended_at && s.user_id === user.id) ?? null;
  React.useEffect(() => {
    if (!running) { document.title = 'Life OS'; return; }
    const i = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(i);
  }, [running]);

  if (sessions.error) return <LoadError error={sessions.error} />;
  if (!sessions.data) return <div className="grid gap-3"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>;

  const mine = sessions.data.filter((s) => s.user_id === user.id);
  const now = new Date();
  const todayMin = focusMinutes(mine, startOfDay(now), endOfDay(now));
  const weekMin = focusMinutes(mine, weekStart, now);
  const lastWeekMin = focusMinutes(mine, addDays(weekStart, -7), weekStart);
  const taskOf = (id: string | null) => (id ? (tasks.data ?? []).find((t) => t.id === id) : undefined);

  async function start() {
    const task = taskOf(taskId || null);
    const { error } = await supabase().from('focus_sessions').insert({ workspace_id: task?.workspace_id ?? defaultWorkspaceId, task_id: task?.id ?? null, planned_minutes: Number(minutes) });
    if (error) return toast.error(errorMessage(error));
    void invalidate('focus_sessions');
    if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission().catch(() => undefined);
  }
  async function stop(discard = false) {
    if (!running) return;
    const { error } = discard ? await supabase().from('focus_sessions').delete().eq('id', running.id) : await supabase().from('focus_sessions').update({ ended_at: new Date().toISOString() }).eq('id', running.id);
    if (error) return toast.error(errorMessage(error));
    document.title = 'Life OS';
    void invalidate('focus_sessions');
    if (!discard) toast.success(`Focused for ${fmtMin(Math.max(1, Math.round((Date.now() - new Date(running.started_at).getTime()) / 60000)))}`);
  }

  // per-task totals this week
  const byTask = new Map<string, number>();
  for (const s of mine) if (s.task_id && s.ended_at && new Date(s.started_at) >= weekStart) byTask.set(s.task_id, (byTask.get(s.task_id) ?? 0) + focusMinutes([s], weekStart, now));

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
      <Card>
        <CardHeader title="Focus session" icon={<Timer className="size-4" />} subtitle="One thing at a time. Notifications in the app don't interrupt you." />
        <div className="px-4 pb-4">
          {running ? <RunningTimer s={running} task={taskOf(running.task_id)} onStop={() => stop()} onDiscard={() => stop(true)} /> : (
            <div className="grid gap-3">
              <Field label="Working on" htmlFor="f-task" hint="optional">
                <Select id="f-task" value={taskId} onChange={(e) => setTaskId(e.target.value)}>
                  <option value="">— no specific task —</option>
                  {(tasks.data ?? []).map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
                </Select>
              </Field>
              <Segmented label="Length" value={minutes} onChange={setMinutes} options={[{ value: '25', label: '25 min' }, { value: '50', label: '50 min' }, { value: '90', label: '90 min' }]} />
              <Button onClick={start} className="w-fit"><Play />Start focus</Button>
            </div>
          )}
        </div>
      </Card>

      <Card>
        <CardHeader title="Your focus time" subtitle="only your own sessions" />
        <div className="grid gap-3 px-4 pb-4">
          <div className="grid grid-cols-3 gap-3">
            <Stat label="Today" value={fmtMin(todayMin)} />
            <Stat label="This week" value={fmtMin(weekMin)} tone={weekMin >= lastWeekMin && weekMin > 0 ? 'good' : 'neutral'} />
            <Stat label="Last week" value={fmtMin(lastWeekMin)} />
          </div>
          {byTask.size > 0 && (
            <ul className="divide-y text-sm">
              {[...byTask.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, m]) => (
                <li key={id} className="flex items-center gap-2 py-1.5"><Link href={`/tasks?open=${id}`} className="min-w-0 flex-1 truncate hover:underline">{taskOf(id)?.title ?? 'Finished task'}</Link><span className="tabular-nums text-muted-foreground">{fmtMin(m)}</span></li>
              ))}
            </ul>
          )}
        </div>
      </Card>

      <div className="lg:col-span-2"><TimeBlocks tasks={tasks.data ?? []} /></div>
    </div>
  );
}

function RunningTimer({ s, task, onStop, onDiscard }: { s: FocusSession; task?: Task; onStop: () => void; onDiscard: () => void }) {
  const elapsed = Math.floor((Date.now() - new Date(s.started_at).getTime()) / 1000);
  const total = s.planned_minutes * 60;
  const left = total - elapsed;
  const over = left <= 0;
  const mm = String(Math.floor(Math.abs(left) / 60)).padStart(2, '0'), ss = String(Math.abs(left) % 60).padStart(2, '0');
  const notified = React.useRef(false);
  React.useEffect(() => {
    document.title = over ? '✓ Focus done — Life OS' : `${mm}:${ss} · Focus`;
    if (over && !notified.current) {
      notified.current = true;
      toast.success('Focus session complete — take a short break.');
      try { if ('Notification' in window && Notification.permission === 'granted') new Notification('Focus session complete', { body: task?.title ?? 'Time for a short break.' }); } catch { /* not supported */ }
    }
  });
  return (
    <div className="grid justify-items-center gap-3 py-2 text-center">
      <p className="text-sm text-muted-foreground">{task ? task.title : 'Focus'}</p>
      <p className={cn('font-mono text-5xl font-semibold tabular-nums', over && 'text-success')} aria-live="off">{over ? '+' : ''}{mm}:{ss}</p>
      <div className="h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-muted"><div className="h-full bg-primary transition-[width]" style={{ width: `${Math.min(100, (elapsed / total) * 100)}%` }} /></div>
      <div className="flex gap-2">
        <Button onClick={onStop}>{over ? <Square /> : <Pause />}{over ? 'Finish' : 'Stop & save'}</Button>
        <Button variant="ghost" onClick={onDiscard}><Trash2 />Discard</Button>
      </div>
    </div>
  );
}

/** Reserve time in the calendar for a task, in a free slot of the chosen day. */
function TimeBlocks({ tasks }: { tasks: Task[] }) {
  const { defaultWorkspaceId, workspace } = useApp();
  const invalidate = useInvalidate();
  const [taskId, setTaskId] = React.useState('');
  const [day, setDay] = React.useState(iso(today()));
  const [len, setLen] = React.useState('60');
  const from = React.useMemo(() => startOfDay(new Date(`${day}T00:00:00`)), [day]);
  const to = React.useMemo(() => endOfDay(from), [from]);
  const src = useAgendaSources(from, to);
  const upcoming = useRows<CalEvent>('events', { key: `focus:${iso(today())}`, build: (q) => q.eq('kind', 'focus').gte('start_at', startOfDay(today()).toISOString()).lte('start_at', addDays(today(), 14).toISOString()).order('start_at') });

  const busy = React.useMemo(() => buildAgenda({ ...src.data, tasks: [], transactions: [], recurring: [], contracts: [] }, from, to).filter((i) => i.source === 'event' && !i.allDay).map((i) => ({ start: i.start, end: i.end ?? new Date(i.start.getTime() + 3600_000) })), [src.data, from, to]);
  const slots = freeSlots(busy, from, { minMinutes: Number(len), now: new Date() });
  const task = tasks.find((t) => t.id === taskId);

  async function block(start: Date) {
    const end = new Date(start.getTime() + Number(len) * 60000);
    const { error } = await supabase().from('events').insert({ workspace_id: task?.workspace_id ?? defaultWorkspaceId, kind: 'focus', title: `Focus: ${task?.title ?? 'deep work'}`, start_at: start.toISOString(), end_at: end.toISOString(), all_day: false, task_id: task?.id ?? null });
    if (error) return toast.error(/invalid input value for enum|task_id/.test(error.message) ? 'Run database migration 007 first (see DEPLOY.md).' : errorMessage(error));
    void invalidate('events');
    toast.success(`Blocked ${format(start, 'EEE HH:mm')}–${format(end, 'HH:mm')} in your calendar`);
  }

  return (
    <Card>
      <CardHeader title="Time blocks" icon={<CalendarPlus className="size-4" />} subtitle="Reserve time in your calendar for a task — free slots between 8:00 and 20:00 are suggested." />
      <div className="grid gap-4 px-4 pb-4 md:grid-cols-2">
        <div className="grid content-start gap-3">
          <Field label="Task" htmlFor="tb-task"><Select id="tb-task" value={taskId} onChange={(e) => setTaskId(e.target.value)}><option value="">— deep work, no task —</option>{tasks.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}</Select></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Day" htmlFor="tb-day"><Input id="tb-day" type="date" min={iso(today())} value={day} onChange={(e) => setDay(e.target.value || iso(today()))} /></Field>
            <Field label="Length" htmlFor="tb-len"><Select id="tb-len" value={len} onChange={(e) => setLen(e.target.value)}>{[30, 60, 90, 120, 180].map((m) => <option key={m} value={m}>{fmtMin(m)}</option>)}</Select></Field>
          </div>
          <div>
            <p className="mb-1.5 text-xs font-medium text-muted-foreground">Free on {format(from, 'EEEE d MMM')}</p>
            {src.loading ? <Skeleton className="h-9" /> : slots.length ? (
              <div className="flex flex-wrap gap-1.5">
                {slots.slice(0, 8).map((s) => (
                  <Button key={s.start.toISOString()} size="sm" variant="outline" onClick={() => block(s.start)} title={`free until ${format(s.end, 'HH:mm')}`}>{format(s.start, 'HH:mm')}</Button>
                ))}
              </div>
            ) : <p className="text-sm text-muted-foreground">No free slot of {fmtMin(Number(len))} that day.</p>}
          </div>
        </div>
        <div>
          <p className="mb-1.5 text-xs font-medium text-muted-foreground">Planned blocks (next 14 days)</p>
          {upcoming.error ? <LoadError error={upcoming.error} /> : (upcoming.data ?? []).length ? (
            <ul className="divide-y rounded-lg border text-sm">
              {upcoming.data!.map((e) => (
                <li key={e.id} className="flex items-center gap-2 px-3 py-2">
                  <span className="w-28 shrink-0 tabular-nums text-muted-foreground">{format(new Date(e.start_at), 'EEE d MMM HH:mm')}</span>
                  <Link href={`/calendar?date=${e.start_at.slice(0, 10)}`} className="min-w-0 flex-1 truncate hover:underline">{e.title.replace(/^Focus: /, '')}</Link>
                  {workspace(e.workspace_id) && <span className="hidden text-xs text-muted-foreground sm:inline">{workspace(e.workspace_id)!.name}</span>}
                </li>
              ))}
            </ul>
          ) : <p className="text-sm text-muted-foreground">No time blocks planned yet.</p>}
        </div>
      </div>
    </Card>
  );
}
