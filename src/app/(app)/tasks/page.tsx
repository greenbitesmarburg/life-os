'use client';
import * as React from 'react';
import { Suspense } from 'react';
import dynamic from 'next/dynamic';
import { useRouter, useSearchParams } from 'next/navigation';
import { AnimatePresence } from 'framer-motion';
import { addMonths, endOfMonth, startOfMonth } from 'date-fns';
import { CalendarDays, CheckSquare, Columns3, FolderPlus, List, Plus, Search } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import { completeTask } from '@/lib/actions';
import { buildAgenda } from '@/lib/domain/agenda';
import { daysUntil } from '@/lib/domain/dates';
import type { Priority, Project, Task, TaskStatus } from '@/lib/types';
import { errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input, Select, Field } from '@/components/ui/form';
import { Card, EmptyState, PageHeader, Skeleton, Switch } from '@/components/ui/misc';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { TaskRow } from '@/components/tasks/task-row';
import { Kanban } from '@/components/tasks/kanban';
import { TaskDetail } from '@/components/tasks/task-detail';
import { PRIORITIES } from '@/components/forms/task-form';
import { WorkspaceSelect } from '@/components/forms/common';
import { useQuickAdd } from '@/components/shell/quick-add';

const CalendarView = dynamic(() => import('@/components/calendar-view').then((m) => m.CalendarView), { ssr: false, loading: () => <Skeleton className="h-[500px]" /> });

export default function TasksPage() {
  return <Suspense><Tasks /></Suspense>;
}

type View = 'list' | 'board' | 'calendar';
type Group = 'due' | 'priority' | 'project' | 'none';

function Tasks() {
  const params = useSearchParams();
  const router = useRouter();
  const invalidate = useInvalidate();
  const { openTask } = useQuickAdd();
  const [view, setView] = React.useState<View>('list');
  const [q, setQ] = React.useState('');
  const [priority, setPriority] = React.useState<Priority | ''>('');
  const [project, setProject] = React.useState('');
  const [showDone, setShowDone] = React.useState(false);
  const [groupBy, setGroupBy] = React.useState<Group>('due');
  const [projectOpen, setProjectOpen] = React.useState(false);
  const openId = params.get('open');

  React.useEffect(() => { try { const v = localStorage.getItem('lifeos.tasks.view') as View | null; if (v) setView(v); } catch { /* ignore */ } }, []);
  const changeView = (v: View) => { setView(v); try { localStorage.setItem('lifeos.tasks.view', v); } catch { /* ignore */ } };

  const { data: tasks, error, isLoading } = useRows<Task>('tasks', { key: `all:${showDone || view === 'board'}`, paged: true, build: (b) => { let x = b.order('position').order('id'); if (!showDone && view !== 'board') x = x.neq('status', 'done'); return x; } });
  const { data: projects } = useRows<Project>('projects', { build: (b) => b.neq('status', 'archived').order('name') });

  const roots = (tasks ?? []).filter((t) => !t.parent_id);
  const subs = React.useMemo(() => {
    const m = new Map<string, { done: number; total: number }>();
    for (const t of tasks ?? []) if (t.parent_id) { const c = m.get(t.parent_id) ?? { done: 0, total: 0 }; c.total++; if (t.status === 'done') c.done++; m.set(t.parent_id, c); }
    return m;
  }, [tasks]);
  const filtered = roots.filter((t) =>
    (!q || t.title.toLowerCase().includes(q.toLowerCase()) || (t.notes ?? '').toLowerCase().includes(q.toLowerCase())) &&
    (!priority || t.priority === priority) && (!project || t.project_id === project) && (view !== 'board' || showDone || t.status !== 'done' || (t.completed_at && daysUntil(t.completed_at) > -7)),
  );

  async function toggle(t: Task) {
    try {
      const r = await completeTask(t, t.status !== 'done');
      void invalidate('tasks');
      if (t.status !== 'done') toast.success(r.next ? 'Done — next occurrence scheduled' : 'Nice, done!', { action: { label: 'Undo', onClick: async () => { await supabase().from('tasks').update({ status: t.status }).eq('id', t.id); if (r.next) await supabase().from('tasks').delete().eq('id', r.next.id); void invalidate('tasks'); } } });
    } catch (e) { toast.error(errorMessage(e)); }
  }
  async function move(id: string, status: TaskStatus, position: number) {
    const t = tasks?.find((x) => x.id === id);
    if (t && status === 'done' && t.status !== 'done' && t.recurrence) { await toggle(t); await supabase().from('tasks').update({ position }).eq('id', id); return; }
    const { error } = await supabase().from('tasks').update({ status, position }).eq('id', id);
    if (error) toast.error(errorMessage(error));
    void invalidate('tasks');
  }
  const open = (t: Task) => router.push(`/tasks?open=${t.id}`, { scroll: false });

  const groups = React.useMemo(() => groupTasks(filtered, groupBy, projects ?? []), [filtered, groupBy, projects]);

  // calendar view state
  const [range, setRange] = React.useState({ from: startOfMonth(new Date()), to: endOfMonth(addMonths(new Date(), 1)) });
  const calItems = React.useMemo(() => buildAgenda({ tasks: filtered, events: [], transactions: [], recurring: [], contracts: [] }, range.from, range.to), [filtered, range]);

  return (
    <div>
      <PageHeader
        title="Tasks"
        subtitle={tasks ? `${roots.filter((t) => t.status !== 'done').length} open${roots.some((t) => t.status !== 'done' && t.due_at && daysUntil(t.due_at) < 0) ? ` · ${roots.filter((t) => t.status !== 'done' && t.due_at && daysUntil(t.due_at) < 0).length} overdue` : ''}` : ' '}
        actions={<>
          <Button variant="outline" size="sm" onClick={() => setProjectOpen(true)}><FolderPlus />Project</Button>
          <Button size="sm" onClick={() => openTask({ project_id: project || null })}><Plus />New task</Button>
        </>}
      />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Tabs value={view} onValueChange={(v) => changeView(v as View)}>
          <TabsList>
            <TabsTrigger value="list"><List />List</TabsTrigger>
            <TabsTrigger value="board"><Columns3 />Board</TabsTrigger>
            <TabsTrigger value="calendar"><CalendarDays />Calendar</TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="relative min-w-40 flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter tasks" className="h-10 pl-9" aria-label="Filter tasks" />
        </div>
        <Select value={priority} onChange={(e) => setPriority(e.target.value as Priority | '')} className="w-auto" aria-label="Priority filter">
          <option value="">Any priority</option>
          {PRIORITIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
        </Select>
        {(projects?.length ?? 0) > 0 && (
          <Select value={project} onChange={(e) => setProject(e.target.value)} className="w-auto" aria-label="Project filter">
            <option value="">All projects</option>
            {projects!.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        )}
        {view === 'list' && (
          <Select value={groupBy} onChange={(e) => setGroupBy(e.target.value as Group)} className="w-auto" aria-label="Group by">
            <option value="due">Group: due date</option><option value="priority">Group: priority</option><option value="project">Group: project</option><option value="none">No grouping</option>
          </Select>
        )}
        <label className="flex items-center gap-2 text-sm text-muted-foreground"><Switch checked={showDone} onCheckedChange={setShowDone} />Completed</label>
      </div>

      {error && <p className="mb-3 text-sm text-destructive">{errorMessage(error)}</p>}
      {isLoading && !tasks ? <Skeleton className="h-64" /> : roots.length === 0 && !showDone ? (
        <EmptyState icon={<CheckSquare />} title="No open tasks" body="Add what's on your mind — or type it into the Smart Inbox and let Life OS sort it." action={<Button onClick={() => openTask()}><Plus />Add your first task</Button>} />
      ) : view === 'list' ? (
        <div className="space-y-4">
          {groups.map((g) => (
            <Card key={g.label} className="overflow-hidden">
              <h2 className={`border-b bg-muted/40 px-3 py-2 text-xs font-medium uppercase tracking-wide ${'tone' in g && g.tone === 'danger' ? 'text-destructive' : 'text-muted-foreground'}`}>{g.label} · {g.tasks.length}</h2>
              <ul><AnimatePresence initial={false}>{g.tasks.map((t) => <TaskRow key={t.id} task={t} onOpen={() => open(t)} onToggle={() => toggle(t)} subCount={subs.get(t.id)} />)}</AnimatePresence></ul>
            </Card>
          ))}
          {groups.length === 0 && <p className="py-8 text-center text-sm text-muted-foreground">No tasks match these filters.</p>}
        </div>
      ) : view === 'board' ? (
        <Kanban tasks={filtered} onMove={move} onOpen={open} onToggle={toggle} />
      ) : (
        <Card className="p-3">
          <CalendarView
            view="dayGridMonth"
            items={calItems}
            onRange={(from, to) => setRange((r) => (r.from.getTime() === from.getTime() && r.to.getTime() === to.getTime() ? r : { from, to }))}
            onItemClick={(it) => router.push(`/tasks?open=${it.id}`, { scroll: false })}
            onDateClick={(d) => openTask({ due_at: d.toISOString(), due_all_day: true })}
            onMove={async (it, start, allDay) => {
              const { error } = await supabase().from('tasks').update({ due_at: start.toISOString(), due_all_day: allDay }).eq('id', it.id);
              if (error) { toast.error(errorMessage(error)); return false; }
              void invalidate('tasks');
              toast.success('Rescheduled');
              return true;
            }}
          />
          <p className="mt-2 text-xs text-muted-foreground">Drag a task to reschedule it. Tap a day to add a task.</p>
        </Card>
      )}
      <TaskDetail taskId={openId} onClose={() => router.push('/tasks', { scroll: false })} />
      <ProjectDialog open={projectOpen} onOpenChange={setProjectOpen} />
    </div>
  );
}

function groupTasks(tasks: Task[], by: Group, projects: Project[]) {
  const sortFn = (a: Task, b: Task) => (a.due_at ?? '9999').localeCompare(b.due_at ?? '9999') || a.position - b.position;
  if (by === 'none') return tasks.length ? [{ label: 'All tasks', tasks: [...tasks].sort(sortFn) }] : [];
  const buckets = new Map<string, { label: string; tasks: Task[]; order: number; tone?: 'danger' }>();
  const put = (key: string, label: string, order: number, t: Task, tone?: 'danger') => { const b = buckets.get(key) ?? { label, tasks: [], order, tone }; b.tasks.push(t); buckets.set(key, b); };
  for (const t of tasks) {
    if (by === 'priority') { const o = ['urgent', 'high', 'medium', 'low'].indexOf(t.priority); put(t.priority, t.priority[0].toUpperCase() + t.priority.slice(1), o, t); continue; }
    if (by === 'project') { const p = projects.find((x) => x.id === t.project_id); put(p?.id ?? 'none', p?.name ?? 'No project', p ? 0 : 1, t); continue; }
    if (t.status === 'done') { put('done', 'Completed', 9, t); continue; }
    if (!t.due_at) { put('none', 'No date', 8, t); continue; }
    const n = daysUntil(t.due_at);
    if (n < 0) put('overdue', 'Overdue', 0, t, 'danger');
    else if (n === 0) put('today', 'Today', 1, t);
    else if (n === 1) put('tomorrow', 'Tomorrow', 2, t);
    else if (n <= 7) put('week', 'Next 7 days', 3, t);
    else put('later', 'Later', 4, t);
  }
  return [...buckets.values()].sort((a, b) => a.order - b.order).map((b) => ({ ...b, tasks: b.tasks.sort(sortFn) }));
}

function ProjectDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const { defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const [name, setName] = React.useState('');
  const [ws, setWs] = React.useState(defaultWorkspaceId);
  const [busy, setBusy] = React.useState(false);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase().from('projects').insert({ name: name.trim(), workspace_id: ws });
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    void invalidate('projects');
    toast.success('Project created');
    setName('');
    onOpenChange(false);
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="New project" description="Group related tasks, e.g. “Move flat” or “Q1 tax return”.">
        <form onSubmit={save} className="grid gap-3">
          <Field label="Name" htmlFor="p-name"><Input id="p-name" required autoFocus value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <WorkspaceSelect value={ws} onChange={setWs} id="p-ws" />
          <DialogFooter><Button type="submit" loading={busy}>Create project</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
