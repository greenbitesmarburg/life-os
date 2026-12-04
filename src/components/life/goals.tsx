'use client';
import * as React from 'react';
import { CheckCircle2, Circle, Flag, Pencil, Plus, Target, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import type { GoalMilestone, Habit, LifeArea, LifeGoal } from '@/lib/types';
import { AREA_LABEL, lifeGoalProgress } from '@/lib/domain/life';
import { fmtDate } from '@/lib/domain/dates';
import { cn, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Badge, Card, EmptyState, Skeleton } from '@/components/ui/misc';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { WorkspaceSelect } from '@/components/forms/common';
import { ColorPicker, LoadError, Ring, Segmented, plural } from './shared';

type Status = LifeGoal['status'];

export function GoalsTab({ openId, onOpen }: { openId: string | null; onOpen: (id: string | null) => void }) {
  const { defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const goals = useRows<LifeGoal>('life_goals', { build: (q) => q.order('position').order('created_at') });
  const milestones = useRows<GoalMilestone>('goal_milestones', { build: (q) => q.order('position').order('created_at') });
  const habits = useRows<Habit>('habits', { build: (q) => q.eq('archived', false) });
  const [filter, setFilter] = React.useState<'active' | 'done' | 'all'>('active');
  const [edit, setEdit] = React.useState<Partial<LifeGoal> | null>(null);

  React.useEffect(() => {
    if (openId && goals.data) { const g = goals.data.find((x) => x.id === openId); if (g) setEdit(g); }
  }, [openId, goals.data]);

  const err = goals.error ?? milestones.error;
  if (err) return <LoadError error={err} />;
  if (!goals.data || !milestones.data) return <div className="grid gap-3 md:grid-cols-2"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>;

  const list = goals.data.filter((g) => filter === 'all' || (filter === 'active' ? g.status === 'active' || g.status === 'paused' : g.status === 'achieved' || g.status === 'dropped'));

  async function toggleMilestone(m: GoalMilestone) {
    const { error } = await supabase().from('goal_milestones').update({ done_at: m.done_at ? null : new Date().toISOString() }).eq('id', m.id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('goal_milestones');
  }

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Show" value={filter} onChange={setFilter} options={[{ value: 'active', label: 'Active' }, { value: 'done', label: 'Achieved & dropped' }, { value: 'all', label: 'All' }]} />
        <Button size="sm" className="ml-auto" onClick={() => setEdit({ workspace_id: defaultWorkspaceId, area: 'personal', status: 'active', color: 'sage' })}><Plus />New goal</Button>
      </div>
      {!list.length ? (
        <EmptyState icon={<Target />} title={filter === 'active' ? 'No active goals yet' : 'Nothing here'} body="A goal is something you want to reach — “Run a half marathon”, “B2 German”, “Open a second shop”. Break it into milestones and link habits that move it forward." action={filter === 'active' ? <Button size="sm" onClick={() => setEdit({ workspace_id: defaultWorkspaceId, area: 'personal', status: 'active', color: 'sage' })}><Plus />New goal</Button> : undefined} />
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {list.map((g) => {
            const p = lifeGoalProgress(g, milestones.data!);
            const ms = milestones.data!.filter((m) => m.goal_id === g.id);
            const linked = (habits.data ?? []).filter((h) => h.goal_id === g.id);
            return (
              <Card key={g.id} className="p-4">
                <div className="flex items-start gap-3">
                  <div className="relative grid place-items-center"><Ring value={p.pct} color={g.color} /><span className="absolute text-[11px] font-semibold tabular-nums">{Math.round(p.pct * 100)}%</span></div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-start gap-2">
                      <h3 className="min-w-0 flex-1 font-medium leading-snug">{g.title}</h3>
                      <button onClick={() => setEdit(g)} className="rounded-md p-1 text-muted-foreground hover:bg-muted" aria-label={`Edit ${g.title}`}><Pencil className="size-3.5" /></button>
                    </div>
                    <div className="mt-1 flex flex-wrap gap-1.5">
                      <Badge>{AREA_LABEL[g.area]}</Badge>
                      {g.status !== 'active' && <Badge tone={g.status === 'achieved' ? 'success' : 'outline'}>{g.status}</Badge>}
                      {g.target_date && g.status === 'active' && <Badge tone={p.daysLeft != null && p.daysLeft < 0 ? 'danger' : 'outline'}>{p.daysLeft != null && p.daysLeft < 0 ? `${-p.daysLeft} days past target` : `by ${fmtDate(g.target_date)}`}</Badge>}
                      {p.onTrack === false && <Badge tone="warn">behind plan</Badge>}
                      {p.overdue > 0 && <Badge tone="danger">{plural(p.overdue, 'milestone overdue', 'milestones overdue')}</Badge>}
                    </div>
                    {g.why && <p className="mt-2 line-clamp-2 text-sm text-muted-foreground">{g.why}</p>}
                  </div>
                </div>
                {ms.length > 0 && (
                  <ul className="mt-3 grid gap-1">
                    {ms.map((m) => (
                      <li key={m.id}>
                        <button onClick={() => toggleMilestone(m)} className="flex w-full items-center gap-2 rounded-md px-1.5 py-1 text-left text-sm hover:bg-muted" aria-pressed={Boolean(m.done_at)}>
                          {m.done_at ? <CheckCircle2 className="size-4 shrink-0 text-success" /> : <Circle className="size-4 shrink-0 text-muted-foreground" />}
                          <span className={cn('min-w-0 flex-1 truncate', m.done_at && 'text-muted-foreground line-through')}>{m.title}</span>
                          {m.due_date && !m.done_at && <span className={cn('text-xs tabular-nums', m.due_date < new Date().toISOString().slice(0, 10) ? 'text-destructive' : 'text-muted-foreground')}>{fmtDate(m.due_date, 'd MMM')}</span>}
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                {linked.length > 0 && <p className="mt-2 text-xs text-muted-foreground">Habits: {linked.map((h) => h.title).join(', ')}</p>}
              </Card>
            );
          })}
        </div>
      )}
      {edit && <GoalDialog initial={edit} milestones={milestones.data.filter((m) => m.goal_id === edit.id)} onClose={() => { setEdit(null); if (openId) onOpen(null); }} />}
    </div>
  );
}

interface DraftMilestone { id?: string; title: string; due_date: string; done_at: string | null }

function GoalDialog({ initial, milestones, onClose }: { initial: Partial<LifeGoal>; milestones: GoalMilestone[]; onClose: () => void }) {
  const invalidate = useInvalidate();
  const editing = Boolean(initial.id);
  const [ws, setWs] = React.useState(initial.workspace_id ?? '');
  const [title, setTitle] = React.useState(initial.title ?? '');
  const [area, setArea] = React.useState<LifeArea>(initial.area ?? 'personal');
  const [why, setWhy] = React.useState(initial.why ?? '');
  const [target, setTarget] = React.useState(initial.target_date ?? '');
  const [status, setStatus] = React.useState<Status>(initial.status ?? 'active');
  const [color, setColor] = React.useState(initial.color ?? 'sage');
  const [ms, setMs] = React.useState<DraftMilestone[]>(() => milestones.map((m) => ({ id: m.id, title: m.title, due_date: m.due_date ?? '', done_at: m.done_at })));
  const [busy, setBusy] = React.useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      const db = supabase();
      const row = { workspace_id: ws, title: title.trim(), area, why: why.trim() || null, target_date: target || null, status, color, achieved_at: status === 'achieved' ? (initial.achieved_at ?? new Date().toISOString().slice(0, 10)) : null };
      let goalId = initial.id;
      if (editing) { const { error } = await db.from('life_goals').update(row).eq('id', goalId!); if (error) throw error; }
      else { const { data, error } = await db.from('life_goals').insert(row).select('id').single(); if (error) throw error; goalId = data.id; }
      // milestones: delete removed, update existing, insert new — keeps the order shown
      const keep = ms.filter((m) => m.title.trim());
      const removed = milestones.filter((m) => !keep.some((k) => k.id === m.id)).map((m) => m.id);
      if (removed.length) { const { error } = await db.from('goal_milestones').delete().in('id', removed); if (error) throw error; }
      for (const [i, m] of keep.entries()) {
        const r = { goal_id: goalId!, workspace_id: ws, title: m.title.trim(), due_date: m.due_date || null, position: i, done_at: m.done_at };
        const { error } = m.id ? await db.from('goal_milestones').update(r).eq('id', m.id) : await db.from('goal_milestones').insert(r);
        if (error) throw error;
      }
      void invalidate('life_goals', 'goal_milestones');
      toast.success(editing ? 'Goal saved' : 'Goal created');
      onClose();
    } catch (err) {
      toast.error(errorMessage(err));
    } finally { setBusy(false); }
  }
  async function remove() {
    if (!confirm(`Delete the goal “${initial.title}” and its milestones? Linked habits are kept.`)) return;
    const { error } = await supabase().from('life_goals').delete().eq('id', initial.id!);
    if (error) return toast.error(errorMessage(error));
    void invalidate('life_goals', 'goal_milestones', 'habits'); onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={editing ? 'Edit goal' : 'New goal'} description="What do you want to reach, and why does it matter?" wide>
        <form onSubmit={save} className="grid gap-3">
          <Field label="Goal" htmlFor="lg-title"><Input id="lg-title" required maxLength={160} autoFocus={!editing} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Run a half marathon" /></Field>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <WorkspaceSelect value={ws} onChange={setWs} id="lg-ws" />
            <Field label="Area" htmlFor="lg-area"><Select id="lg-area" value={area} onChange={(e) => setArea(e.target.value as LifeArea)}>{(Object.keys(AREA_LABEL) as LifeArea[]).map((a) => <option key={a} value={a}>{AREA_LABEL[a]}</option>)}</Select></Field>
            <Field label="Target date" htmlFor="lg-date" hint="optional"><Input id="lg-date" type="date" value={target} onChange={(e) => setTarget(e.target.value)} /></Field>
          </div>
          <Field label="Why it matters" htmlFor="lg-why" hint="optional — helps on hard days"><Textarea id="lg-why" rows={2} maxLength={2000} value={why} onChange={(e) => setWhy(e.target.value)} /></Field>
          <Field label="Milestones" htmlFor="lg-ms0" hint="steps on the way, in order">
            <div className="grid gap-2">
              {ms.map((m, i) => (
                <div key={m.id ?? `n${i}`} className="flex items-center gap-2">
                  <Flag className="size-4 shrink-0 text-muted-foreground" />
                  <Input id={`lg-ms${i}`} value={m.title} maxLength={200} onChange={(e) => setMs((l) => l.map((x, k) => (k === i ? { ...x, title: e.target.value } : x)))} placeholder={`Milestone ${i + 1}`} className="h-9 flex-1" />
                  <Input type="date" value={m.due_date} onChange={(e) => setMs((l) => l.map((x, k) => (k === i ? { ...x, due_date: e.target.value } : x)))} aria-label={`Due date of milestone ${i + 1}`} className="h-9 w-36" />
                  <button type="button" onClick={() => setMs((l) => l.filter((_, k) => k !== i))} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" aria-label={`Remove milestone ${i + 1}`}><Trash2 className="size-4" /></button>
                </div>
              ))}
              <Button type="button" size="sm" variant="outline" className="w-fit" onClick={() => setMs((l) => [...l, { title: '', due_date: '', done_at: null }])}><Plus />Add milestone</Button>
            </div>
          </Field>
          <div className="grid gap-3 sm:grid-cols-2">
            {editing && <Field label="Status" htmlFor="lg-status"><Select id="lg-status" value={status} onChange={(e) => setStatus(e.target.value as Status)}><option value="active">Active</option><option value="paused">Paused</option><option value="achieved">Achieved 🎉</option><option value="dropped">Dropped</option></Select></Field>}
            <ColorPicker id="lg-color" value={color} onChange={setColor} />
          </div>
          <DialogFooter>
            {editing && <Button type="button" variant="ghost" className="mr-auto text-destructive" onClick={remove}><Trash2 />Delete</Button>}
            <Button type="submit" loading={busy}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
