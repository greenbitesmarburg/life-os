'use client';
import * as React from 'react';
import { toast } from 'sonner';
import { addHours, format } from 'date-fns';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate } from '@/lib/data';
import type { CalEvent, EventKind } from '@/lib/types';
import { errorMessage } from '@/lib/utils';
import { REPEAT_OPTIONS, presetToRule, ruleToPreset, type RepeatPreset } from '@/lib/domain/recurrence';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { DialogFooter } from '@/components/ui/dialog';
import { CategorySelect, WorkspaceSelect, joinDateTime, splitDateTime } from './common';
import { AllDayToggle } from './task-form';
import { ScheduleHint } from '@/components/integrations/calendar';

export const EVENT_KINDS: { value: EventKind; label: string }[] = [
  { value: 'appointment', label: 'Appointment' }, { value: 'meeting', label: 'Meeting' }, { value: 'personal', label: 'Personal' },
  { value: 'birthday', label: 'Birthday' }, { value: 'anniversary', label: 'Anniversary' }, { value: 'reminder', label: 'Reminder' },
];
const REMINDERS = [
  { v: '', l: 'Default' }, { v: '0', l: 'At start' }, { v: '15', l: '15 min before' }, { v: '60', l: '1 hour before' },
  { v: '1440', l: '1 day before' }, { v: '10080', l: '1 week before' },
];

export function EventForm({ initial, onDone }: { initial?: Partial<CalEvent>; onDone: (e: CalEvent) => void }) {
  const { defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const editing = Boolean(initial?.id);
  const startDefault = initial?.start_at ?? (() => { const n = new Date(); n.setMinutes(0, 0, 0); return addHours(n, 1).toISOString(); })();
  const s = splitDateTime(startDefault);
  const e0 = splitDateTime(initial?.end_at ?? (initial?.start_at ? null : addHours(new Date(startDefault), 1).toISOString()));
  const [ws, setWs] = React.useState(initial?.workspace_id ?? defaultWorkspaceId);
  const [title, setTitle] = React.useState(initial?.title ?? '');
  const [kind, setKind] = React.useState<EventKind>(initial?.kind ?? 'appointment');
  const [allDay, setAllDay] = React.useState(initial?.all_day ?? false);
  const [date, setDate] = React.useState(s.date);
  const [start, setStart] = React.useState(s.time);
  const [endDate, setEndDate] = React.useState(e0.date || s.date);
  const [end, setEnd] = React.useState(e0.time);
  const [location, setLocation] = React.useState(initial?.location ?? '');
  const [description, setDescription] = React.useState(initial?.description ?? '');
  const [repeat, setRepeat] = React.useState<RepeatPreset>(ruleToPreset(initial?.recurrence));
  const [remind, setRemind] = React.useState(initial?.remind_minutes_before != null ? String(initial.remind_minutes_before) : '');
  const [category, setCategory] = React.useState<string | null>(initial?.category_id ?? null);
  const [busy, setBusy] = React.useState(false);

  const startD = !allDay && date && start ? new Date(joinDateTime(date, start)!) : null;
  const endD = !allDay && end ? new Date(joinDateTime(endDate || date, end)!) : null;
  function pick(a: Date, b: Date) {
    setDate(format(a, 'yyyy-MM-dd')); setStart(format(a, 'HH:mm')); setEndDate(format(b, 'yyyy-MM-dd')); setEnd(format(b, 'HH:mm'));
  }

  function changeKind(k: EventKind) {
    setKind(k);
    if ((k === 'birthday' || k === 'anniversary') && !editing) { setAllDay(true); setRepeat('yearly'); if (!remind) setRemind('1440'); }
  }

  async function submit(ev: React.FormEvent) {
    ev.preventDefault();
    const startAt = joinDateTime(date, allDay ? null : start);
    let endAt = allDay ? (endDate && endDate !== date ? joinDateTime(endDate, null) : null) : end ? joinDateTime(endDate || date, end) : null;
    if (endAt && startAt && new Date(endAt) < new Date(startAt)) return toast.error('The end must be after the start.');
    if (!allDay && endAt === startAt) endAt = null;
    setBusy(true);
    const row = {
      workspace_id: ws, title: title.trim(), kind, all_day: allDay, start_at: startAt, end_at: endAt, location: location.trim() || null,
      description: description.trim() || null, recurrence: presetToRule(repeat), remind_minutes_before: remind === '' ? null : Number(remind), category_id: category,
    };
    const q = editing ? supabase().from('events').update(row).eq('id', initial!.id!) : supabase().from('events').insert(row);
    const { data, error } = await q.select().single();
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    void invalidate('events');
    toast.success(editing ? 'Saved' : `Added to calendar · ${format(new Date(startAt!), 'EEE d MMM')}`);
    onDone(data as CalEvent);
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <Field label="Title" htmlFor="e-title"><Input id="e-title" autoFocus required value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Dentist check-up" /></Field>
      <div className="grid grid-cols-2 gap-3">
        <WorkspaceSelect value={ws} onChange={setWs} id="e-ws" />
        <Field label="Type" htmlFor="e-kind">
          <Select id="e-kind" value={kind} onChange={(e) => changeKind(e.target.value as EventKind)}>
            {EVENT_KINDS.map((k) => <option key={k.value} value={k.value}>{k.label}</option>)}
            {initial?.kind === 'focus' && <option value="focus">Focus block</option>}
          </Select>
        </Field>
      </div>
      {initial?.integration_id && <p className="rounded-md bg-muted/60 px-2.5 py-1.5 text-xs text-muted-foreground">Imported from a connected calendar. Changes here are sent back when “Send changes back” is on (Settings → Integrations).</p>}
      <AllDayToggle checked={allDay} onChange={setAllDay} />
      <div className="grid grid-cols-2 gap-3">
        <Field label={allDay ? 'Date' : 'Start date'} htmlFor="e-date"><Input id="e-date" type="date" required value={date} onChange={(e) => { setDate(e.target.value); if (!endDate || endDate < e.target.value) setEndDate(e.target.value); }} /></Field>
        {!allDay ? <Field label="Start time" htmlFor="e-start"><Input id="e-start" type="time" required value={start} onChange={(e) => setStart(e.target.value)} /></Field> : <Field label="Until (optional)" htmlFor="e-end-date"><Input id="e-end-date" type="date" min={date} value={endDate} onChange={(e) => setEndDate(e.target.value)} /></Field>}
        {!allDay && <>
          <Field label="End date" htmlFor="e-end-date2"><Input id="e-end-date2" type="date" min={date} value={endDate} onChange={(e) => setEndDate(e.target.value)} /></Field>
          <Field label="End time" htmlFor="e-end"><Input id="e-end" type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        </>}
        <Field label="Repeat" htmlFor="e-rep">
          <Select id="e-rep" value={repeat} onChange={(e) => setRepeat(e.target.value as RepeatPreset)}>
            {REPEAT_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </Select>
        </Field>
        <Field label="Reminder" htmlFor="e-rem">
          <Select id="e-rem" value={remind} onChange={(e) => setRemind(e.target.value)}>
            {REMINDERS.map((r) => <option key={r.v} value={r.v}>{r.l}</option>)}
          </Select>
        </Field>
        <Field label="Location" htmlFor="e-loc"><Input id="e-loc" value={location} onChange={(e) => setLocation(e.target.value)} /></Field>
        <CategorySelect workspaceId={ws} scope="event" value={category} onChange={setCategory} id="e-cat" />
      </div>
      <ScheduleHint start={startD} end={endD} exceptId={initial?.id} onPick={pick} />
      <Field label="Notes" htmlFor="e-desc"><Textarea id="e-desc" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
      <DialogFooter className="mt-1"><Button type="submit" loading={busy}>{editing ? 'Save changes' : 'Add to calendar'}</Button></DialogFooter>
    </form>
  );
}
