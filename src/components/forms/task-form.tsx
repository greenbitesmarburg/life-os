'use client';
import * as React from 'react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import type { Priority, Project, Task, TaskStatus } from '@/lib/types';
import { errorMessage } from '@/lib/utils';
import { REPEAT_OPTIONS, presetToRule, ruleToPreset, type RepeatPreset } from '@/lib/domain/recurrence';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Switch } from '@/components/ui/misc';
import { DialogFooter } from '@/components/ui/dialog';
import { CategorySelect, WorkspaceSelect, joinDateTime, splitDateTime } from './common';

export const PRIORITIES: { value: Priority; label: string }[] = [
  { value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }, { value: 'urgent', label: 'Urgent' },
];
export const STATUSES: { value: TaskStatus; label: string }[] = [
  { value: 'todo', label: 'To do' }, { value: 'in_progress', label: 'In progress' }, { value: 'waiting', label: 'Waiting' }, { value: 'done', label: 'Done' },
];

export function TaskForm({ initial, onDone }: { initial?: Partial<Task>; onDone: (t: Task) => void }) {
  const { defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const editing = Boolean(initial?.id);
  const dt = splitDateTime(initial?.due_at);
  const [ws, setWs] = React.useState(initial?.workspace_id ?? defaultWorkspaceId);
  const [title, setTitle] = React.useState(initial?.title ?? '');
  const [notes, setNotes] = React.useState(initial?.notes ?? '');
  const [priority, setPriority] = React.useState<Priority>(initial?.priority ?? 'medium');
  const [status, setStatus] = React.useState<TaskStatus>(initial?.status ?? 'todo');
  const [date, setDate] = React.useState(dt.date);
  const [time, setTime] = React.useState(initial?.due_all_day === false ? dt.time : '');
  const [repeat, setRepeat] = React.useState<RepeatPreset>(ruleToPreset(initial?.recurrence));
  const [category, setCategory] = React.useState<string | null>(initial?.category_id ?? null);
  const [project, setProject] = React.useState<string | null>(initial?.project_id ?? null);
  const [busy, setBusy] = React.useState(false);
  const { data: projects } = useRows<Project>('projects', { build: (q) => q.neq('status', 'archived').order('name') });

  React.useEffect(() => { if (ws !== initial?.workspace_id) { setCategory(null); setProject(null); } }, [ws, initial?.workspace_id]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (repeat !== 'none' && !date) return toast.error('A repeating task needs a due date.');
    setBusy(true);
    const row = {
      workspace_id: ws, title: title.trim(), notes: notes.trim() || null, priority, status,
      due_at: joinDateTime(date, time || null), due_all_day: !time, recurrence: presetToRule(repeat), category_id: category, project_id: project,
      ...(editing ? {} : { parent_id: initial?.parent_id ?? null, position: Date.now() / 1000 }),
    };
    const q = editing ? supabase().from('tasks').update(row).eq('id', initial!.id!) : supabase().from('tasks').insert(row);
    const { data, error } = await q.select().single();
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    void invalidate('tasks');
    toast.success(editing ? 'Task updated' : 'Task added');
    onDone(data as Task);
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <Field label="Title" htmlFor="t-title">
        <Input id="t-title" autoFocus required maxLength={300} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Renew passport" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <WorkspaceSelect value={ws} onChange={setWs} id="t-ws" />
        <Field label="Priority" htmlFor="t-prio">
          <Select id="t-prio" value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
            {PRIORITIES.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
          </Select>
        </Field>
        <Field label="Due date" htmlFor="t-date"><Input id="t-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        <Field label="Time (optional)" htmlFor="t-time"><Input id="t-time" type="time" value={time} disabled={!date} onChange={(e) => setTime(e.target.value)} /></Field>
        <Field label="Repeat" htmlFor="t-rep">
          <Select id="t-rep" value={repeat} onChange={(e) => setRepeat(e.target.value as RepeatPreset)}>
            {REPEAT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        </Field>
        <Field label="Status" htmlFor="t-status">
          <Select id="t-status" value={status} onChange={(e) => setStatus(e.target.value as TaskStatus)}>
            {STATUSES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </Select>
        </Field>
        <CategorySelect workspaceId={ws} scope="task" value={category} onChange={setCategory} id="t-cat" />
        <Field label="Project" htmlFor="t-proj">
          <Select id="t-proj" value={project ?? ''} onChange={(e) => setProject(e.target.value || null)}>
            <option value="">— None —</option>
            {(projects ?? []).filter((p) => p.workspace_id === ws).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
      </div>
      <Field label="Notes" htmlFor="t-notes"><Textarea id="t-notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={3} /></Field>
      <DialogFooter className="mt-1">
        <Button type="submit" loading={busy}>{editing ? 'Save changes' : 'Add task'}</Button>
      </DialogFooter>
    </form>
  );
}

export function AllDayToggle({ checked, onChange }: { checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label className="flex items-center gap-2 text-sm">
      <Switch checked={checked} onCheckedChange={onChange} aria-label="All day" /> All day
    </label>
  );
}
