'use client';
import * as React from 'react';
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, TouchSensor, closestCorners, useDroppable, useSensor, useSensors, type DragEndEvent, type DragOverEvent, type DragStartEvent } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { Task, TaskStatus } from '@/lib/types';
import { STATUSES } from '@/components/forms/task-form';
import { TaskCard } from './task-row';

/** Drag cards between status columns; order is stored as a float position (midpoint between neighbours). */
export function Kanban({ tasks, onMove, onOpen, onToggle }: { tasks: Task[]; onMove: (id: string, status: TaskStatus, position: number) => void; onOpen: (t: Task) => void; onToggle: (t: Task) => void }) {
  const [columns, setColumns] = React.useState<Record<TaskStatus, Task[]>>(() => group(tasks));
  const [active, setActive] = React.useState<Task | null>(null);
  React.useEffect(() => { if (!active) setColumns(group(tasks)); }, [tasks, active]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const findCol = (id: string): TaskStatus | null => {
    if ((STATUSES.map((s) => s.value) as string[]).includes(id)) return id as TaskStatus;
    return (Object.keys(columns) as TaskStatus[]).find((k) => columns[k].some((t) => t.id === id)) ?? null;
  };

  function onDragStart(e: DragStartEvent) { setActive(tasks.find((t) => t.id === e.active.id) ?? null); }
  function onDragOver(e: DragOverEvent) {
    const from = findCol(String(e.active.id));
    const to = e.over ? findCol(String(e.over.id)) : null;
    if (!from || !to || from === to) return;
    setColumns((c) => {
      const item = c[from].find((t) => t.id === e.active.id)!;
      const overIdx = c[to].findIndex((t) => t.id === e.over!.id);
      const target = [...c[to]];
      target.splice(overIdx < 0 ? target.length : overIdx, 0, { ...item, status: to });
      return { ...c, [from]: c[from].filter((t) => t.id !== e.active.id), [to]: target };
    });
  }
  function onDragEnd(e: DragEndEvent) {
    const id = String(e.active.id);
    const col = findCol(id);
    setActive(null);
    if (!col || !e.over) return;
    const list = [...columns[col]];
    const oldIdx = list.findIndex((t) => t.id === id);
    let newIdx = list.findIndex((t) => t.id === e.over!.id);
    if (newIdx < 0) newIdx = list.length - 1;
    const [item] = list.splice(oldIdx, 1);
    list.splice(newIdx, 0, item);
    setColumns((c) => ({ ...c, [col]: list }));
    const prev = list[newIdx - 1]?.position;
    const next = list[newIdx + 1]?.position;
    const pos = prev != null && next != null ? (prev + next) / 2 : prev != null ? prev + 1 : next != null ? next - 1 : 0;
    const original = tasks.find((t) => t.id === id);
    if (original && (original.status !== col || original.position !== pos)) onMove(id, col, pos);
  }

  return (
    <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => { setActive(null); setColumns(group(tasks)); }}>
      <div className="-mx-4 flex snap-x gap-3 overflow-x-auto px-4 pb-4 md:mx-0 md:grid md:grid-cols-4 md:overflow-visible md:px-0">
        {STATUSES.map((s) => <Column key={s.value} id={s.value} label={s.label} tasks={columns[s.value]} onOpen={onOpen} onToggle={onToggle} />)}
      </div>
      <DragOverlay>{active ? <TaskCard task={active} dragging /> : null}</DragOverlay>
    </DndContext>
  );
}

function Column({ id, label, tasks, onOpen, onToggle }: { id: TaskStatus; label: string; tasks: Task[]; onOpen: (t: Task) => void; onToggle: (t: Task) => void }) {
  const { setNodeRef, isOver } = useDroppable({ id });
  return (
    <section ref={setNodeRef} aria-label={label} className={`flex w-[78vw] shrink-0 snap-start flex-col rounded-xl bg-muted/50 p-2 transition-colors sm:w-72 md:w-auto ${isOver ? 'bg-accent/60' : ''}`}>
      <h2 className="flex items-center justify-between px-2 py-1.5 text-sm font-medium">{label}<span className="text-xs text-muted-foreground">{tasks.length}</span></h2>
      <SortableContext items={tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
        <ul className="flex min-h-24 flex-1 flex-col gap-2">
          {tasks.map((t) => <SortableCard key={t.id} task={t} onOpen={onOpen} onToggle={onToggle} />)}
        </ul>
      </SortableContext>
    </section>
  );
}

function SortableCard({ task, onOpen, onToggle }: { task: Task; onOpen: (t: Task) => void; onToggle: (t: Task) => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id });
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} className={isDragging ? 'opacity-40' : ''} {...attributes} {...listeners}>
      <TaskCard task={task} onOpen={() => onOpen(task)} onToggle={() => onToggle(task)} />
    </li>
  );
}

function group(tasks: Task[]): Record<TaskStatus, Task[]> {
  const g: Record<TaskStatus, Task[]> = { todo: [], in_progress: [], waiting: [], done: [] };
  for (const t of [...tasks].sort((a, b) => a.position - b.position)) g[t.status].push(t);
  return g;
}
