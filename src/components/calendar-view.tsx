'use client';
import * as React from 'react';
import FullCalendar from '@fullcalendar/react';
import dayGridPlugin from '@fullcalendar/react/daygrid';
import timeGridPlugin from '@fullcalendar/react/timegrid';
import listPlugin from '@fullcalendar/react/list';
import multiMonthPlugin from '@fullcalendar/react/multimonth';
import interactionPlugin from '@fullcalendar/react/interaction';
import classicTheme from '@fullcalendar/react/themes/classic';
import '@fullcalendar/react/skeleton.css';
import '@fullcalendar/react/themes/classic/theme.css';
import type { AgendaItem } from '@/lib/domain/agenda';
import { colorVar } from '@/lib/utils';
import { useApp } from '@/lib/data';

export type CalView = 'dayGridMonth' | 'timeGridWeek' | 'timeGridDay' | 'multiMonthYear' | 'listWeek';

const SOURCE_COLOR: Record<AgendaItem['source'], string> = {
  task: 'var(--c-sage)', event: 'var(--c-sky)', payable: 'var(--c-rose)', receivable: 'var(--c-teal)', payment: 'var(--c-slate)',
  recurring: 'var(--c-amber)', contract_deadline: 'var(--destructive)', contract_end: 'var(--c-lavender)',
};

export interface CalendarViewProps {
  items: AgendaItem[];
  view: CalView;
  date?: Date;
  colorBy?: 'workspace' | 'type';
  onRange: (from: Date, to: Date, title: string) => void;
  onItemClick: (it: AgendaItem) => void;
  onMove?: (it: AgendaItem, start: Date, allDay: boolean, end: Date | null) => Promise<boolean>;
  onDateClick?: (d: Date, allDay: boolean) => void;
  calRef?: React.Ref<{ getApi: () => { prev: () => void; next: () => void; today: () => void; changeView: (v: string, d?: Date) => void; gotoDate: (d: Date) => void } }>;
}

export function CalendarView({ items, view, date, colorBy = 'type', onRange, onItemClick, onMove, onDateClick, calRef }: CalendarViewProps) {
  const { workspace } = useApp();
  const byKey = React.useMemo(() => new Map(items.map((i) => [i.key, i])), [items]);
  const events = React.useMemo(() => items.map((it) => {
    const color = colorBy === 'workspace' ? colorVar(workspace(it.workspace_id)?.color) : SOURCE_COLOR[it.source];
    return {
      id: it.key,
      title: it.title,
      start: it.start,
      end: it.end ?? undefined,
      allDay: it.allDay,
      editable: Boolean(onMove) && it.editable,
      color: it.done ? 'var(--muted)' : color,
      contrastColor: it.done ? 'var(--muted-foreground)' : '#ffffff',
      className: [it.done ? 'line-through opacity-70' : '', it.overdue ? 'outline outline-2 outline-destructive' : ''].filter(Boolean).join(' '),
    };
  }), [items, colorBy, workspace, onMove]);

  return (
    <FullCalendar
      ref={calRef as never}
      plugins={[classicTheme, dayGridPlugin, timeGridPlugin, listPlugin, multiMonthPlugin, interactionPlugin]}
      initialView={view}
      initialDate={date}
      headerToolbar={false}
      firstDay={1}
      height="auto"
      dayMaxEvents={4}
      nowIndicator
      navLinks
      weekNumbers={view === 'dayGridMonth'}
      eventTimeFormat={{ hour: '2-digit', minute: '2-digit', hour12: false }}
      slotHeaderFormat={{ hour: '2-digit', minute: '2-digit', hour12: false }}
      multiMonthMaxColumns={3}
      events={events}
      datesSet={(arg: { start: Date; end: Date; view: { title: string } }) => onRange(arg.start, arg.end, arg.view.title)}
      eventClick={(arg: { event: { id: string }; jsEvent: Event }) => { arg.jsEvent.preventDefault(); const it = byKey.get(arg.event.id); if (it) onItemClick(it); }}
      dateClick={onDateClick ? (arg: { date: Date; allDay: boolean }) => onDateClick(arg.date, arg.allDay) : undefined}
      eventDrop={onMove ? async (arg: { event: { id: string; start: Date | null; end: Date | null; allDay: boolean }; revert: () => void }) => {
        const it = byKey.get(arg.event.id);
        if (!it || !arg.event.start) return arg.revert();
        const ok = await onMove(it, arg.event.start, arg.event.allDay, arg.event.end);
        if (!ok) arg.revert();
      } : undefined}
    />
  );
}
