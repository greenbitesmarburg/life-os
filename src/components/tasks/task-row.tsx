'use client';
import * as React from 'react';
import { motion } from 'framer-motion';
import { CalendarClock, Circle, CircleCheck, ListChecks, Repeat } from 'lucide-react';
import type { Task } from '@/lib/types';
import { useApp } from '@/lib/data';
import { cn, colorVar } from '@/lib/utils';
import { daysUntil, fmtDate, relativeLabel } from '@/lib/domain/dates';
import { Badge, type BadgeTone } from '@/components/ui/misc';

export const PRIORITY_TONE: Record<Task['priority'], BadgeTone> = { low: 'outline', medium: 'sky', high: 'warn', urgent: 'danger' };

function DueBadge({ task }: { task: Task }) {
  if (!task.due_at) return null;
  const n = daysUntil(task.due_at);
  const overdue = task.status !== 'done' && n < 0;
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs', overdue ? 'text-destructive' : n === 0 ? 'text-warning' : 'text-muted-foreground')}>
      <CalendarClock className="size-3" />
      {Math.abs(n) <= 6 ? relativeLabel(task.due_at) : fmtDate(task.due_at, 'd MMM')}
      {!task.due_all_day && ' ' + fmtDate(task.due_at, 'HH:mm')}
    </span>
  );
}

export function TaskRow({ task, onOpen, onToggle, subCount }: { task: Task; onOpen: () => void; onToggle: () => void; subCount?: { done: number; total: number } }) {
  const { workspace, categories, selected } = useApp();
  const ws = workspace(task.workspace_id);
  const cat = categories.find((c) => c.id === task.category_id);
  const done = task.status === 'done';
  const checklistDone = task.checklist.filter((c) => c.done).length;
  return (
    <motion.li layout="position" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0, height: 0 }} className="group flex items-start gap-3 border-b px-3 py-2.5 last:border-0 hover:bg-muted/40">
      <motion.button whileTap={{ scale: 0.85 }} onClick={onToggle} className="mt-0.5 text-muted-foreground hover:text-primary" aria-label={done ? `Reopen ${task.title}` : `Complete ${task.title}`}>
        {done ? <CircleCheck className="size-5 text-primary" /> : <Circle className="size-5" />}
      </motion.button>
      <button onClick={onOpen} className="min-w-0 flex-1 text-left">
        <p className={cn('truncate text-sm', done && 'text-muted-foreground line-through')}>{task.title}</p>
        <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          <DueBadge task={task} />
          {task.recurrence && <Repeat className="size-3 text-muted-foreground" aria-label="Repeats" />}
          {task.checklist.length > 0 && <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><ListChecks className="size-3" />{checklistDone}/{task.checklist.length}</span>}
          {subCount && subCount.total > 0 && <span className="text-xs text-muted-foreground">{subCount.done}/{subCount.total} subtasks</span>}
          {cat && <span className="text-xs text-muted-foreground">{cat.name}</span>}
          {selected === 'all' && ws && <span className="inline-flex items-center gap-1 text-xs text-muted-foreground"><span className="size-1.5 rounded-full" style={{ background: colorVar(ws.color) }} />{ws.name}</span>}
        </div>
      </button>
      {task.priority !== 'medium' && <Badge tone={PRIORITY_TONE[task.priority]} className="mt-0.5 capitalize">{task.priority}</Badge>}
    </motion.li>
  );
}

export function TaskCard({ task, onOpen, onToggle, dragging }: { task: Task; onOpen?: () => void; onToggle?: () => void; dragging?: boolean }) {
  const { workspace, selected } = useApp();
  const ws = workspace(task.workspace_id);
  const done = task.status === 'done';
  return (
    <div className={cn('rounded-lg border bg-card p-3 shadow-sm', dragging && 'rotate-2 shadow-lg')}>
      <div className="flex items-start gap-2">
        <button onClick={(e) => { e.stopPropagation(); onToggle?.(); }} onPointerDown={(e) => e.stopPropagation()} className="mt-0.5 text-muted-foreground hover:text-primary" aria-label={done ? 'Reopen' : 'Complete'}>
          {done ? <CircleCheck className="size-4 text-primary" /> : <Circle className="size-4" />}
        </button>
        <button onClick={onOpen} className={cn('min-w-0 flex-1 text-left text-sm', done && 'text-muted-foreground line-through')}>{task.title}</button>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2 pl-6">
        <DueBadge task={task} />
        {task.priority !== 'medium' && <Badge tone={PRIORITY_TONE[task.priority]} className="capitalize">{task.priority}</Badge>}
        {selected === 'all' && ws && <span className="ml-auto size-2 rounded-full" style={{ background: colorVar(ws.color) }} title={ws.name} />}
      </div>
    </div>
  );
}
