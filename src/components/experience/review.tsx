'use client';
import * as React from 'react';
import Link from 'next/link';
import { addDays, endOfDay, format, startOfDay } from 'date-fns';
import { toast } from 'sonner';
import { ArrowRight, CalendarClock, Check, Flame, Moon, Sun } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import { useAgendaSources } from '@/lib/hooks';
import { buildAgenda } from '@/lib/domain/agenda';
import { dueToday, moodTrend, moveToTomorrow, reviewKind, streak, suggestPriorities, type DailyReview, type ReviewKind } from '@/lib/domain/experience';
import { completeTask } from '@/lib/actions';
import type { Task } from '@/lib/types';
import { cn, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Textarea } from '@/components/ui/form';
import { Card, CardHeader, Checkbox, Skeleton } from '@/components/ui/misc';
import { AgendaList } from '@/components/agenda-list';
import { Segmented } from '@/components/life/shared';
import { isMissingTable, MigrationNeeded } from '@/components/finance/wealth';

export const EXPERIENCE_MIGRATION = '20261211000012_experience.sql';
const MOODS = ['😞', '🙁', '😐', '🙂', '😄'];
const ENERGY = ['Empty', 'Low', 'OK', 'Good', 'Full'];
const dayKey = (d: Date) => format(d, 'yyyy-MM-dd');

export function useReviews(days = 60) {
  const from = dayKey(addDays(new Date(), -days));
  return useRows<DailyReview>('daily_reviews', { scoped: false, key: `from:${from}`, build: (q) => q.gte('day', from).order('day', { ascending: false }) });
}

/** Open tasks of every workspace plus the ones finished today (so today's priorities can show as done). */
function useReviewTasks(now: Date) {
  const since = startOfDay(now).toISOString();
  return useRows<Task>('tasks', { scoped: false, key: `review:${since}`, paged: true, build: (q) => q.is('parent_id', null).or(`status.neq.done,completed_at.gte.${since}`) });
}

async function saveReview(day: string, kind: ReviewKind, patch: Partial<DailyReview>) {
  const { error } = await supabase().from('daily_reviews').upsert({ day, kind, ...patch }, { onConflict: 'user_id,day,kind' });
  if (error) throw error;
}

function Scale({ value, onChange, labels, name }: { value: number | null; onChange: (v: number) => void; labels: string[]; name: string }) {
  return (
    <div role="radiogroup" aria-label={name} className="flex flex-wrap gap-1.5">
      {labels.map((l, i) => (
        <button key={l} type="button" role="radio" aria-checked={value === i + 1} onClick={() => onChange(i + 1)}
          className={cn('min-w-11 rounded-lg border px-2.5 py-1.5 text-sm', value === i + 1 ? 'border-primary bg-primary/10 font-medium' : 'hover:bg-muted')}>{l}</button>
      ))}
    </div>
  );
}

function TaskPicker({ tasks, picked, onToggle, max = 3 }: { tasks: Task[]; picked: string[]; onToggle: (id: string) => void; max?: number }) {
  const { workspace } = useApp();
  if (!tasks.length) return <p className="text-sm text-muted-foreground">No open tasks. Add one with the + button or in Tasks.</p>;
  return (
    <ul className="grid gap-1">
      {tasks.map((t) => {
        const on = picked.includes(t.id);
        return (
          <li key={t.id} className="flex items-center gap-2 text-sm">
            <Checkbox id={`p-${t.id}`} checked={on} disabled={!on && picked.length >= max} onCheckedChange={() => onToggle(t.id)} />
            <label htmlFor={`p-${t.id}`} className="min-w-0 flex-1 truncate">{t.title}</label>
            <span className="shrink-0 text-xs text-muted-foreground">{t.due_at ? format(new Date(t.due_at), 'd MMM') : ''}{workspace(t.workspace_id) ? ` · ${workspace(t.workspace_id)!.name}` : ''}</span>
          </li>
        );
      })}
    </ul>
  );
}

/** Morning: plan the day. Evening: close it, carry over what's left and reflect. */
export function ReviewPage() {
  const now = React.useMemo(() => new Date(), []);
  const [kind, setKind] = React.useState<ReviewKind>(reviewKind(now));
  const reviews = useReviews();
  const tasks = useReviewTasks(now);

  if (reviews.error && isMissingTable(reviews.error)) return <MigrationNeeded file={EXPERIENCE_MIGRATION} />;
  const list = reviews.data ?? [];
  const today = dayKey(now);
  const s = streak(list, now);
  const trend = moodTrend(list, now, 14);

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <Segmented label="Review" value={kind} onChange={setKind} options={[{ value: 'morning', label: 'Morning' }, { value: 'evening', label: 'Evening' }]} />
        <p className="flex items-center gap-1.5 text-sm text-muted-foreground"><Flame className={cn('size-4', s > 0 && 'text-warning')} />{s ? `${s}-day streak` : 'Start a streak today'}</p>
        {trend.mood != null && <p className="text-sm text-muted-foreground">· mood {trend.mood}/5 over 14 days</p>}
      </div>
      {!reviews.data || !tasks.data ? <div className="grid gap-3"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>
        : kind === 'morning'
          ? <Morning key={`m-${today}`} now={now} tasks={tasks.data} review={list.find((r) => r.day === today && r.kind === 'morning')} />
          : <Evening key={`e-${today}`} now={now} tasks={tasks.data} morning={list.find((r) => r.day === today && r.kind === 'morning')} review={list.find((r) => r.day === today && r.kind === 'evening')} tomorrow={list.find((r) => r.day === dayKey(addDays(now, 1)) && r.kind === 'morning')} />}
      {trend.count > 0 && (
        <Card>
          <CardHeader title="Last 14 days" subtitle={`Mood ${trend.mood ?? '—'} · energy ${trend.energy ?? '—'} (1–5)`} />
          <div className="flex items-end gap-1 px-4 pb-4" aria-label="Mood per day">
            {trend.series.map((p) => (
              <div key={p.day} className="flex flex-1 flex-col items-center gap-1" title={`${p.day}: ${p.mood ? MOODS[p.mood - 1] : 'no review'}`}>
                <div className="w-full rounded-sm bg-primary/70" style={{ height: `${(p.mood ?? 0) * 10}px`, opacity: p.mood ? 1 : 0.15, minHeight: 3 }} />
                <span className="text-[10px] text-muted-foreground">{format(new Date(p.day + 'T12:00:00'), 'EEEEE')}</span>
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}

function Morning({ now, tasks, review }: { now: Date; tasks: Task[]; review?: DailyReview }) {
  const invalidate = useInvalidate();
  const range = React.useMemo(() => ({ from: startOfDay(now), to: endOfDay(now) }), [now]);
  const agenda = useAgendaSources(range.from, range.to);
  const items = React.useMemo(() => buildAgenda(agenda.data, range.from, range.to, now).filter((i) => !i.overdue), [agenda.data, range, now]);
  const open = tasks.filter((t) => t.status !== 'done');
  const candidates = [...dueToday(open, now), ...open.filter((t) => !dueToday(open, now).includes(t)).sort((a, b) => (a.due_at ?? '9').localeCompare(b.due_at ?? '9'))].slice(0, 25);
  const [picked, setPicked] = React.useState<string[]>(review?.priorities.length ? review.priorities : suggestPriorities(open, now));
  const [intention, setIntention] = React.useState(review?.intention ?? '');
  const [energy, setEnergy] = React.useState<number | null>(review?.energy ?? null);
  const [busy, setBusy] = React.useState(false);

  async function save() {
    setBusy(true);
    try {
      await saveReview(dayKey(now), 'morning', { priorities: picked, intention: intention.trim() || null, energy, completed_at: new Date().toISOString() });
      toast.success('Have a good day ☀️');
      void invalidate('daily_reviews');
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader icon={<Sun />} title="Today" subtitle={format(now, 'EEEE, d MMMM')} />
        <div className="px-3 pb-3">{agenda.loading ? <Skeleton className="h-24" /> : <AgendaList items={items} empty="Nothing scheduled — a day for deep work." />}</div>
      </Card>
      <Card>
        <CardHeader title="Your top three" subtitle="What would make today a good day? Suggested from overdue, today’s and important tasks." />
        <div className="px-4 pb-4"><TaskPicker tasks={candidates} picked={picked} onToggle={(id) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))} /></div>
      </Card>
      <Card className="grid gap-3 p-4 lg:col-span-2">
        <Field label="Intention for today (optional)" htmlFor="rv-int"><Textarea id="rv-int" rows={2} maxLength={500} value={intention} onChange={(e) => setIntention(e.target.value)} placeholder="e.g. Finish the VAT return before lunch, no meetings after 4" /></Field>
        <div><p className="mb-1.5 text-sm font-medium">Energy</p><Scale name="Energy" value={energy} onChange={setEnergy} labels={ENERGY} /></div>
        <div className="flex items-center gap-2"><Button onClick={save} loading={busy}><Check />{review?.completed_at ? 'Update plan' : 'Start the day'}</Button>{review?.completed_at && <span className="text-xs text-muted-foreground">Done at {format(new Date(review.completed_at), 'HH:mm')}</span>}</div>
      </Card>
    </div>
  );
}

function Evening({ now, tasks, morning, review, tomorrow }: { now: Date; tasks: Task[]; morning?: DailyReview; review?: DailyReview; tomorrow?: DailyReview }) {
  const invalidate = useInvalidate();
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const priorities = (morning?.priorities ?? []).map((id) => byId.get(id)).filter((t): t is Task => Boolean(t));
  const open = tasks.filter((t) => t.status !== 'done');
  const left = dueToday(open, now).filter((t) => !morning?.priorities.includes(t.id));
  const [mood, setMood] = React.useState<number | null>(review?.mood ?? null);
  const [energy, setEnergy] = React.useState<number | null>(review?.energy ?? null);
  const [wins, setWins] = React.useState(review?.wins ?? '');
  const [lessons, setLessons] = React.useState(review?.lessons ?? '');
  const [notes, setNotes] = React.useState(review?.notes ?? '');
  const [next, setNext] = React.useState<string[]>(tomorrow?.priorities ?? []);
  const [busy, setBusy] = React.useState(false);

  async function done(t: Task) {
    try { await completeTask(t, t.status !== 'done'); void invalidate('tasks'); } catch (e) { toast.error(errorMessage(e)); }
  }
  async function later(t: Task) {
    const { error } = await supabase().from('tasks').update({ due_at: moveToTomorrow(t, now) }).eq('id', t.id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('tasks');
  }
  async function laterAll() {
    for (const t of left) await later(t);
    toast.success(`${left.length} task${left.length > 1 ? 's' : ''} moved to tomorrow`);
  }
  async function save() {
    setBusy(true);
    try {
      await saveReview(dayKey(now), 'evening', { mood, energy, wins: wins.trim() || null, lessons: lessons.trim() || null, notes: notes.trim() || null, completed_at: new Date().toISOString() });
      // tomorrow's top three are kept as tomorrow morning's draft; the morning review starts from them
      if (next.length || tomorrow) await saveReview(dayKey(addDays(now, 1)), 'morning', { priorities: next });
      toast.success('Day closed. Rest well 🌙');
      void invalidate('daily_reviews');
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }

  const row = (t: Task) => (
    <li key={t.id} className="flex items-center gap-2 text-sm">
      <Checkbox id={`ev-${t.id}`} checked={t.status === 'done'} onCheckedChange={() => done(t)} aria-label={`Done: ${t.title}`} />
      <label htmlFor={`ev-${t.id}`} className={cn('min-w-0 flex-1 truncate', t.status === 'done' && 'text-muted-foreground line-through')}>{t.title}</label>
      {t.status !== 'done' && <Button size="sm" variant="ghost" onClick={() => later(t)}><CalendarClock />Tomorrow</Button>}
    </li>
  );

  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader icon={<Moon />} title="This morning’s top three" subtitle={morning?.intention ?? undefined} />
        <div className="px-4 pb-4">
          {priorities.length ? <ul className="grid gap-1.5">{priorities.map(row)}</ul> : <p className="text-sm text-muted-foreground">No priorities set this morning.</p>}
        </div>
      </Card>
      <Card>
        <CardHeader title="Still open today" subtitle={left.length ? 'Tick what’s done, move the rest.' : 'Nothing left over 🎉'} action={left.length > 1 ? <Button size="sm" variant="ghost" onClick={laterAll}>All to tomorrow</Button> : undefined} />
        <div className="px-4 pb-4">{left.length > 0 && <ul className="grid gap-1.5">{left.slice(0, 15).map(row)}</ul>}</div>
      </Card>
      <Card className="grid gap-3 p-4">
        <div><p className="mb-1.5 text-sm font-medium">How was the day?</p><Scale name="Mood" value={mood} onChange={setMood} labels={MOODS} /></div>
        <div><p className="mb-1.5 text-sm font-medium">Energy</p><Scale name="Energy" value={energy} onChange={setEnergy} labels={ENERGY} /></div>
        <Field label="What went well?" htmlFor="rv-wins"><Textarea id="rv-wins" rows={2} maxLength={2000} value={wins} onChange={(e) => setWins(e.target.value)} /></Field>
        <Field label="What would you do differently?" htmlFor="rv-less"><Textarea id="rv-less" rows={2} maxLength={2000} value={lessons} onChange={(e) => setLessons(e.target.value)} /></Field>
        <Field label="Notes (private)" htmlFor="rv-notes"><Textarea id="rv-notes" rows={2} maxLength={4000} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      </Card>
      <Card>
        <CardHeader title="Tomorrow’s top three" subtitle="Optional — tomorrow morning starts from these." />
        <div className="grid gap-3 px-4 pb-4">
          <TaskPicker tasks={open.slice().sort((a, b) => (a.due_at ?? '9').localeCompare(b.due_at ?? '9')).slice(0, 25)} picked={next} onToggle={(id) => setNext((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]))} />
          <div className="flex items-center gap-2"><Button onClick={save} loading={busy}><Check />{review?.completed_at ? 'Update review' : 'Close the day'}</Button>{review?.completed_at && <span className="text-xs text-muted-foreground">Done at {format(new Date(review.completed_at), 'HH:mm')}</span>}</div>
        </div>
      </Card>
    </div>
  );
}

/** Dashboard card: invites to the review that fits the time of day, with the streak and today's top three. */
export function ReviewWidget() {
  const now = React.useMemo(() => new Date(), []);
  const reviews = useReviews(30);
  const kind = reviewKind(now);
  if (reviews.error && isMissingTable(reviews.error)) return <Card><CardHeader icon={<Sun />} title="Daily review" /><p className="px-4 pb-4 text-sm text-muted-foreground">Run migration {EXPERIENCE_MIGRATION} to use it.</p></Card>;
  const list = reviews.data ?? [];
  const today = list.find((r) => r.day === dayKey(now) && r.kind === kind);
  const s = streak(list, now);
  return (
    <Card>
      <CardHeader icon={kind === 'morning' ? <Sun /> : <Moon />} title={kind === 'morning' ? 'Morning review' : 'Evening review'} subtitle={s ? `${s}-day streak 🔥` : 'A two-minute check-in'}
        action={<Button asChild size="sm" variant="ghost"><Link href="/review">{today?.completed_at ? 'Open' : 'Start'}<ArrowRight /></Link></Button>} />
      <div className="px-4 pb-4 text-sm">
        {!reviews.data ? <Skeleton className="h-10" /> : today?.completed_at
          ? <p className="text-muted-foreground">Done for {kind === 'morning' ? 'this morning' : 'today'} ✓{today.intention ? ` — “${today.intention}”` : ''}</p>
          : <p className="text-muted-foreground">{kind === 'morning' ? 'Pick your top three and set an intention for the day.' : 'Tick off what’s done, move what’s left, note how it went.'}</p>}
      </div>
    </Card>
  );
}
