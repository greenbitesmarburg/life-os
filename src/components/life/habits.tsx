'use client';
import * as React from 'react';
import { subDays } from 'date-fns';
import { Archive, Check, ChevronDown, Flame, ListChecks, Pencil, Plus, Repeat, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import type { Habit, HabitLog, LifeGoal } from '@/lib/types';
import { habitStats, isDueOn } from '@/lib/domain/life';
import { iso, today } from '@/lib/domain/dates';
import { cn, colorVar, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Badge, Card, EmptyState, Progress, Skeleton } from '@/components/ui/misc';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { WorkspaceSelect } from '@/components/forms/common';
import { ColorPicker, LoadError, Segmented, plural } from './shared';

const SLOTS = [['morning', 'Morning'], ['midday', 'Midday'], ['evening', 'Evening'], ['any', 'Any time']] as const;
const WD = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

export function HabitsTab() {
  const { defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const since = React.useMemo(() => iso(subDays(today(), 400)), []);
  const habits = useRows<Habit>('habits', { build: (q) => q.eq('archived', false).order('position').order('created_at') });
  const logs = useRows<HabitLog>('habit_logs', { key: since, paged: true, build: (q) => q.gte('day', since).order('day').order('habit_id') });
  const goals = useRows<LifeGoal>('life_goals', { build: (q) => q.in('status', ['active', 'paused']) });
  const [edit, setEdit] = React.useState<Partial<Habit> | null>(null);
  const [showOther, setShowOther] = React.useState(false);

  const byHabit = React.useMemo(() => {
    const m = new Map<string, Set<string>>();
    for (const l of logs.data ?? []) { if (!m.has(l.habit_id)) m.set(l.habit_id, new Set()); m.get(l.habit_id)!.add(l.day); }
    return m;
  }, [logs.data]);

  const err = habits.error ?? logs.error;
  if (err) return <LoadError error={err} />;
  if (!habits.data || !logs.data) return <div className="grid gap-3"><Skeleton className="h-24" /><Skeleton className="h-48" /></div>;

  const now = new Date();
  const t = iso(now);
  async function toggle(h: Habit, day: string) {
    const on = byHabit.get(h.id)?.has(day);
    const { error } = on
      ? await supabase().from('habit_logs').delete().eq('habit_id', h.id).eq('day', day)
      : await supabase().from('habit_logs').insert({ habit_id: h.id, workspace_id: h.workspace_id, day });
    if (error) return toast.error(errorMessage(error));
    void invalidate('habit_logs');
  }

  const stats = new Map(habits.data.map((h) => [h.id, habitStats(h, byHabit.get(h.id) ?? [], now)]));
  const dueToday = habits.data.filter((h) => h.frequency === 'daily' ? isDueOn(h, now) : (stats.get(h.id)!.thisWeek < h.per_week || stats.get(h.id)!.doneToday));
  const other = habits.data.filter((h) => !dueToday.includes(h));
  const doneCount = dueToday.filter((h) => stats.get(h.id)!.doneToday).length;
  const newHabit = () => setEdit({ workspace_id: defaultWorkspaceId, kind: 'habit', frequency: 'daily', weekdays: [1, 2, 3, 4, 5, 6, 7], per_week: 3, time_of_day: 'any', steps: [], color: 'sky' });

  if (!habits.data.length) return (
    <>
      <EmptyState icon={<Repeat />} title="No habits yet" body="Small things you want to do regularly — read 20 minutes, stretch, no sugar on weekdays. A routine is a habit with steps, like a morning routine." action={<Button size="sm" onClick={newHabit}><Plus />New habit</Button>} />
      {edit && <HabitDialog initial={edit} goals={goals.data ?? []} onClose={() => setEdit(null)} />}
    </>
  );

  return (
    <div className="grid gap-4">
      <Card className="flex flex-wrap items-center gap-4 p-4">
        <div className="min-w-0 flex-1">
          <p className="text-sm text-muted-foreground">Today</p>
          <p className="text-2xl font-semibold tabular-nums">{doneCount} / {dueToday.length}</p>
        </div>
        <div className="w-full max-w-xs flex-1"><Progress value={dueToday.length ? doneCount / dueToday.length : 0} label="Habits done today" /></div>
        <Button size="sm" onClick={newHabit}><Plus />New habit</Button>
      </Card>

      {SLOTS.map(([slot, label]) => {
        const list = dueToday.filter((h) => h.time_of_day === slot);
        if (!list.length) return null;
        return (
          <section key={slot} className="grid gap-2">
            <h3 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</h3>
            {list.map((h) => <HabitRow key={h.id} h={h} stats={stats.get(h.id)!} days={byHabit.get(h.id) ?? new Set()} today={t} onToggle={toggle} onEdit={() => setEdit(h)} />)}
          </section>
        );
      })}

      {other.length > 0 && (
        <section className="grid gap-2">
          <button onClick={() => setShowOther((s) => !s)} className="flex w-fit items-center gap-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground" aria-expanded={showOther}>
            <ChevronDown className={cn('size-3.5 transition-transform', !showOther && '-rotate-90')} />Not due today ({other.length})
          </button>
          {showOther && other.map((h) => <HabitRow key={h.id} h={h} stats={stats.get(h.id)!} days={byHabit.get(h.id) ?? new Set()} today={t} onToggle={toggle} onEdit={() => setEdit(h)} />)}
        </section>
      )}
      {edit && <HabitDialog initial={edit} goals={goals.data ?? []} onClose={() => setEdit(null)} />}
    </div>
  );
}

function HabitRow({ h, stats, days, today: t, onToggle, onEdit }: { h: Habit; stats: ReturnType<typeof habitStats>; days: Set<string>; today: string; onToggle: (h: Habit, day: string) => void; onEdit: () => void }) {
  const [open, setOpen] = React.useState(false);
  const stepKey = `lifeos.routine.${h.id}.${t}`;
  const [checked, setChecked] = React.useState<number[]>(() => { try { return JSON.parse(localStorage.getItem(stepKey) ?? '[]'); } catch { return []; } });
  const week = Array.from({ length: 7 }, (_, i) => subDays(new Date(), 6 - i));
  const done = stats.doneToday;

  function tickStep(i: number) {
    const next = checked.includes(i) ? checked.filter((x) => x !== i) : [...checked, i];
    setChecked(next);
    try { localStorage.setItem(stepKey, JSON.stringify(next)); } catch { /* private mode */ }
    if (!done && next.length === h.steps.length) onToggle(h, t);   // all steps done → routine done
  }

  return (
    <Card className="p-3">
      <div className="flex items-center gap-3">
        <button onClick={() => onToggle(h, t)} aria-pressed={done} aria-label={done ? `Undo ${h.title} for today` : `Mark ${h.title} done today`}
          className={cn('grid size-10 shrink-0 place-items-center rounded-full border-2 transition-colors', done ? 'border-transparent text-white' : 'hover:bg-muted')}
          style={{ borderColor: done ? undefined : colorVar(h.color), background: done ? colorVar(h.color) : undefined }}>
          {done ? <Check className="size-5" /> : h.kind === 'routine' ? <ListChecks className="size-4 text-muted-foreground" /> : null}
        </button>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className={cn('truncate font-medium', done && 'text-muted-foreground')}>{h.title}</span>
            {h.kind === 'routine' && <button onClick={() => setOpen((o) => !o)} className="text-xs text-primary hover:underline" aria-expanded={open}>{checked.length}/{h.steps.length} steps</button>}
          </div>
          <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {stats.current > 0 && <span className="inline-flex items-center gap-0.5 text-[color:var(--c-amber)]"><Flame className="size-3.5" />{plural(stats.current, stats.unit === 'days' ? 'day' : 'week', stats.unit)}</span>}
            {h.frequency === 'weekly' && <span>{stats.thisWeek}/{h.per_week} this week</span>}
            <span>{Math.round(stats.rate30 * 100)} % last 30 days</span>
            {stats.best > stats.current && <span>best {stats.best}</span>}
          </div>
        </div>
        <div className="hidden gap-1 sm:flex" aria-label="Last 7 days">
          {week.map((day) => {
            const k = iso(day), on = days.has(k), due = isDueOn(h, day);
            return <button key={k} onClick={() => onToggle(h, k)} title={`${WD[(day.getDay() + 6) % 7]} ${k}${on ? ' · done' : ''}`} aria-label={`${k}: ${on ? 'done' : 'not done'}`} aria-pressed={on}
              className={cn('size-5 rounded-md border text-[9px]', !due && !on && 'opacity-40')} style={{ background: on ? colorVar(h.color) : undefined, borderColor: on ? 'transparent' : undefined }} />;
          })}
        </div>
        <button onClick={onEdit} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" aria-label={`Edit ${h.title}`}><Pencil className="size-3.5" /></button>
      </div>
      {open && h.kind === 'routine' && (
        <ol className="ml-[3.25rem] mt-2 grid gap-1">
          {h.steps.map((s, i) => (
            <li key={i}><button onClick={() => tickStep(i)} className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-sm hover:bg-muted" aria-pressed={checked.includes(i)}>
              <span className={cn('grid size-4 place-items-center rounded border', checked.includes(i) && 'border-transparent bg-primary text-primary-foreground')}>{checked.includes(i) && <Check className="size-3" />}</span>
              <span className={cn(checked.includes(i) && 'text-muted-foreground line-through')}>{s}</span>
            </button></li>
          ))}
        </ol>
      )}
    </Card>
  );
}

function HabitDialog({ initial, goals, onClose }: { initial: Partial<Habit>; goals: LifeGoal[]; onClose: () => void }) {
  const invalidate = useInvalidate();
  const editing = Boolean(initial.id);
  const [ws, setWs] = React.useState(initial.workspace_id ?? '');
  const [kind, setKind] = React.useState<Habit['kind']>(initial.kind ?? 'habit');
  const [title, setTitle] = React.useState(initial.title ?? '');
  const [frequency, setFrequency] = React.useState<Habit['frequency']>(initial.frequency ?? 'daily');
  const [weekdays, setWeekdays] = React.useState<number[]>(initial.weekdays ?? [1, 2, 3, 4, 5, 6, 7]);
  const [perWeek, setPerWeek] = React.useState(initial.per_week ?? 3);
  const [slot, setSlot] = React.useState<Habit['time_of_day']>(initial.time_of_day ?? 'any');
  const [steps, setSteps] = React.useState<string[]>(initial.steps?.length ? initial.steps : ['']);
  const [goal, setGoal] = React.useState(initial.goal_id ?? '');
  const [color, setColor] = React.useState(initial.color ?? 'sky');
  const [busy, setBusy] = React.useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const cleanSteps = kind === 'routine' ? steps.map((s) => s.trim()).filter(Boolean).slice(0, 30) : [];
    if (kind === 'routine' && cleanSteps.length < 2) return toast.error('A routine needs at least two steps.');
    if (frequency === 'daily' && !weekdays.length) return toast.error('Pick at least one day.');
    setBusy(true);
    const row = { workspace_id: ws, kind, title: title.trim(), frequency, weekdays: [...weekdays].sort(), per_week: perWeek, time_of_day: slot, steps: cleanSteps, goal_id: goal && goals.find((g) => g.id === goal && g.workspace_id === ws) ? goal : null, color };
    const { error } = editing ? await supabase().from('habits').update(row).eq('id', initial.id!) : await supabase().from('habits').insert(row);
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    void invalidate('habits');
    toast.success(editing ? 'Saved' : kind === 'routine' ? 'Routine created' : 'Habit created');
    onClose();
  }
  async function archive() {
    const { error } = await supabase().from('habits').update({ archived: true }).eq('id', initial.id!);
    if (error) return toast.error(errorMessage(error));
    void invalidate('habits'); toast.success('Archived — its history is kept'); onClose();
  }
  async function remove() {
    if (!confirm(`Delete “${initial.title}” and its whole history?`)) return;
    const { error } = await supabase().from('habits').delete().eq('id', initial.id!);
    if (error) return toast.error(errorMessage(error));
    void invalidate('habits', 'habit_logs'); onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={editing ? `Edit ${kind}` : 'New habit or routine'}>
        <form onSubmit={save} className="grid gap-3">
          <Segmented label="Type" value={kind} onChange={setKind} options={[{ value: 'habit', label: 'Habit' }, { value: 'routine', label: 'Routine (with steps)' }]} />
          <Field label="Name" htmlFor="h-title"><Input id="h-title" required maxLength={120} autoFocus={!editing} value={title} onChange={(e) => setTitle(e.target.value)} placeholder={kind === 'routine' ? 'e.g. Morning routine' : 'e.g. Read 20 minutes'} /></Field>
          {kind === 'routine' && (
            <Field label="Steps" htmlFor="h-step0">
              <div className="grid gap-2">
                {steps.map((s, i) => (
                  <div key={i} className="flex gap-2">
                    <Input id={`h-step${i}`} value={s} maxLength={120} onChange={(e) => setSteps((l) => l.map((x, k) => (k === i ? e.target.value : x)))} placeholder={`Step ${i + 1}`} className="h-9" />
                    <button type="button" onClick={() => setSteps((l) => l.filter((_, k) => k !== i))} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" aria-label={`Remove step ${i + 1}`}><Trash2 className="size-4" /></button>
                  </div>
                ))}
                <Button type="button" size="sm" variant="outline" className="w-fit" onClick={() => setSteps((l) => [...l, ''])}><Plus />Add step</Button>
              </div>
            </Field>
          )}
          <Segmented label="How often" value={frequency} onChange={setFrequency} options={[{ value: 'daily', label: 'On certain days' }, { value: 'weekly', label: 'X times a week' }]} />
          {frequency === 'daily' ? (
            <div className="flex flex-wrap gap-1.5" role="group" aria-label="Days">
              {WD.map((w, i) => { const n = i + 1, on = weekdays.includes(n); return <button key={w} type="button" aria-pressed={on} onClick={() => setWeekdays((l) => (on ? l.filter((x) => x !== n) : [...l, n]))} className={cn('h-8 w-10 rounded-md border text-sm', on ? 'border-transparent bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted')}>{w}</button>; })}
              <button type="button" onClick={() => setWeekdays([1, 2, 3, 4, 5])} className="px-2 text-xs text-primary hover:underline">weekdays</button>
              <button type="button" onClick={() => setWeekdays([1, 2, 3, 4, 5, 6, 7])} className="px-2 text-xs text-primary hover:underline">every day</button>
            </div>
          ) : (
            <Field label="Times per week" htmlFor="h-pw"><Select id="h-pw" value={perWeek} onChange={(e) => setPerWeek(Number(e.target.value))}>{[1, 2, 3, 4, 5, 6, 7].map((n) => <option key={n} value={n}>{n}×</option>)}</Select></Field>
          )}
          <div className="grid grid-cols-2 gap-3">
            <Field label="Time of day" htmlFor="h-slot"><Select id="h-slot" value={slot} onChange={(e) => setSlot(e.target.value as Habit['time_of_day'])}>{SLOTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</Select></Field>
            <WorkspaceSelect value={ws} onChange={setWs} id="h-ws" />
          </div>
          {goals.some((g) => g.workspace_id === ws) && (
            <Field label="Supports goal" htmlFor="h-goal" hint="optional"><Select id="h-goal" value={goal} onChange={(e) => setGoal(e.target.value)}><option value="">— None —</option>{goals.filter((g) => g.workspace_id === ws).map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}</Select></Field>
          )}
          <ColorPicker id="h-color" value={color} onChange={setColor} />
          <DialogFooter>
            {editing && <>
              <Button type="button" variant="ghost" className="text-destructive" onClick={remove}><Trash2 />Delete</Button>
              <Button type="button" variant="ghost" className="mr-auto" onClick={archive}><Archive />Archive</Button>
            </>}
            <Button type="submit" loading={busy}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

