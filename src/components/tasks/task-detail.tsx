'use client';
import * as React from 'react';
import useSWR from 'swr';
import { toast } from 'sonner';
import { Circle, CircleCheck, Plus, Repeat, Trash2, X } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate } from '@/lib/data';
import { completeTask } from '@/lib/actions';
import type { ChecklistItem, Task } from '@/lib/types';
import { cn, errorMessage, uid } from '@/lib/utils';
import { ruleLabel } from '@/lib/domain/recurrence';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/form';
import { Badge, Checkbox, Progress } from '@/components/ui/misc';
import { TaskForm } from '@/components/forms/task-form';
import { Attachments } from '@/components/documents/attachments';

export function TaskDetail({ taskId, onClose }: { taskId: string | null; onClose: () => void }) {
  const invalidate = useInvalidate();
  const { workspace } = useApp();
  const { data, mutate } = useSWR(taskId ? ['task', taskId] : null, async () => {
    const [t, subs] = await Promise.all([
      supabase().from('tasks').select('*').eq('id', taskId!).single(),
      supabase().from('tasks').select('*').eq('parent_id', taskId!).order('position'),
    ]);
    if (t.error) throw t.error;
    return { task: t.data as Task, subtasks: (subs.data ?? []) as Task[] };
  });
  const task = data?.task;
  const [newSub, setNewSub] = React.useState('');
  const [newItem, setNewItem] = React.useState('');
  const refresh = () => { void mutate(); void invalidate('tasks'); };

  async function setChecklist(list: ChecklistItem[]) {
    if (!task) return;
    void mutate({ ...data!, task: { ...task, checklist: list } }, false);
    const { error } = await supabase().from('tasks').update({ checklist: list }).eq('id', task.id);
    if (error) toast.error(errorMessage(error));
    refresh();
  }
  async function addSub(e: React.FormEvent) {
    e.preventDefault();
    if (!task || !newSub.trim()) return;
    const { error } = await supabase().from('tasks').insert({ workspace_id: task.workspace_id, parent_id: task.id, title: newSub.trim(), position: Date.now() / 1000, priority: task.priority });
    if (error) return toast.error(errorMessage(error));
    setNewSub('');
    refresh();
  }
  async function toggle(t: Task) {
    try {
      const r = await completeTask(t, t.status !== 'done');
      if (r.next) toast.success('Done — next occurrence created');
      refresh();
    } catch (e) { toast.error(errorMessage(e)); }
  }
  async function remove(t: Task) {
    if (!confirm(`Delete “${t.title}”${t.parent_id ? '' : ' and its subtasks'}? This cannot be undone.`)) return;
    const { error } = await supabase().from('tasks').delete().eq('id', t.id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('tasks');
    if (t.id === taskId) { toast.success('Task deleted'); onClose(); } else refresh();
  }

  const doneItems = task?.checklist.filter((c) => c.done).length ?? 0;
  const ws = workspace(task?.workspace_id);

  return (
    <Dialog open={Boolean(taskId)} onOpenChange={(o) => !o && onClose()}>
      <SheetContent title={task?.title ?? 'Task'} description={ws ? `${ws.name}${task?.recurrence ? ' · ' + ruleLabel(task.recurrence) : ''}` : undefined}>
        {!task ? <p className="text-sm text-muted-foreground">Loading…</p> : (
          <div className="grid gap-6">
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant={task.status === 'done' ? 'secondary' : 'default'} onClick={() => toggle(task)}>
                {task.status === 'done' ? <><Circle />Reopen</> : <><CircleCheck />Mark done</>}
              </Button>
              {task.recurrence && <Badge tone="lavender"><Repeat />{ruleLabel(task.recurrence)}</Badge>}
              <Button size="sm" variant="ghost" className="ml-auto text-destructive" onClick={() => remove(task)}><Trash2 />Delete</Button>
            </div>

            <TaskForm key={task.updated_at} initial={task} onDone={() => refresh()} />

            <section>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-sm font-medium">Checklist</h3>
                {task.checklist.length > 0 && <span className="text-xs text-muted-foreground">{doneItems}/{task.checklist.length}</span>}
              </div>
              {task.checklist.length > 0 && <Progress value={doneItems / task.checklist.length} className="mb-2 h-1.5" label="Checklist progress" />}
              <ul className="space-y-1">
                {task.checklist.map((c) => (
                  <li key={c.id} className="group flex items-center gap-2">
                    <Checkbox checked={c.done} onCheckedChange={(v) => setChecklist(task.checklist.map((x) => (x.id === c.id ? { ...x, done: v === true } : x)))} aria-label={c.text} />
                    <span className={cn('flex-1 text-sm', c.done && 'text-muted-foreground line-through')}>{c.text}</span>
                    <button className="opacity-0 group-hover:opacity-100 focus:opacity-100" onClick={() => setChecklist(task.checklist.filter((x) => x.id !== c.id))} aria-label="Remove item"><X className="size-4 text-muted-foreground" /></button>
                  </li>
                ))}
              </ul>
              <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (newItem.trim()) { void setChecklist([...task.checklist, { id: uid(), text: newItem.trim(), done: false }]); setNewItem(''); } }}>
                <Input value={newItem} onChange={(e) => setNewItem(e.target.value)} placeholder="Add checklist item" className="h-9" />
                <Button size="sm" variant="outline" type="submit" aria-label="Add checklist item"><Plus /></Button>
              </form>
            </section>

            {!task.parent_id && (
              <section>
                <h3 className="mb-2 text-sm font-medium">Subtasks</h3>
                <ul className="space-y-1">
                  {data!.subtasks.map((s) => (
                    <li key={s.id} className="group flex items-center gap-2 rounded-md px-1 py-1 hover:bg-muted/60">
                      <button onClick={() => toggle(s)} aria-label={s.status === 'done' ? 'Reopen subtask' : 'Complete subtask'}>{s.status === 'done' ? <CircleCheck className="size-4 text-primary" /> : <Circle className="size-4 text-muted-foreground" />}</button>
                      <span className={cn('flex-1 text-sm', s.status === 'done' && 'text-muted-foreground line-through')}>{s.title}</span>
                      <button className="opacity-0 group-hover:opacity-100 focus:opacity-100" onClick={() => remove(s)} aria-label="Delete subtask"><Trash2 className="size-4 text-muted-foreground" /></button>
                    </li>
                  ))}
                </ul>
                <form className="mt-2 flex gap-2" onSubmit={addSub}>
                  <Input value={newSub} onChange={(e) => setNewSub(e.target.value)} placeholder="Add subtask" className="h-9" />
                  <Button size="sm" variant="outline" type="submit" aria-label="Add subtask"><Plus /></Button>
                </form>
              </section>
            )}

            <Attachments target={{ task_id: task.id }} workspaceId={task.workspace_id} />
          </div>
        )}
      </SheetContent>
    </Dialog>
  );
}
