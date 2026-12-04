'use client';
import * as React from 'react';
import { Cake, Mail, MessageCircle, Pencil, Phone, Plus, Search, Trash2, Users } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import type { Contact, ContactRelation } from '@/lib/types';
import { RELATION_LABEL, nextBirthday, touchDue, upcomingBirthdays } from '@/lib/domain/life';
import { fmtDate, iso, today } from '@/lib/domain/dates';
import { errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Badge, Card, CardHeader, EmptyState, Skeleton } from '@/components/ui/misc';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { WorkspaceSelect } from '@/components/forms/common';
import { LoadError } from './shared';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const whenText = (days: number) => (days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`);

export function PeopleTab({ openId, onOpen }: { openId: string | null; onOpen: (id: string | null) => void }) {
  const { defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const contacts = useRows<Contact>('contacts', { build: (q) => q.eq('archived', false).order('name') });
  const [edit, setEdit] = React.useState<Partial<Contact> | null>(null);
  const [q, setQ] = React.useState('');

  React.useEffect(() => {
    if (openId && contacts.data) { const c = contacts.data.find((x) => x.id === openId); if (c) setEdit(c); }
  }, [openId, contacts.data]);

  if (contacts.error) return <LoadError error={contacts.error} />;
  if (!contacts.data) return <div className="grid gap-3 md:grid-cols-2"><Skeleton className="h-40" /><Skeleton className="h-40" /></div>;

  const now = new Date();
  const birthdays = upcomingBirthdays(contacts.data, now, 45);
  const touch = touchDue(contacts.data, now);
  const list = contacts.data.filter((c) => !q.trim() || `${c.name} ${c.email ?? ''} ${c.phone ?? ''} ${c.notes ?? ''}`.toLowerCase().includes(q.trim().toLowerCase()));
  const newContact = () => setEdit({ workspace_id: defaultWorkspaceId, relation: 'friend' });

  async function contacted(c: Contact) {
    const { error } = await supabase().from('contacts').update({ last_contact_on: iso(today()) }).eq('id', c.id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('contacts'); toast.success(`Noted — you were in touch with ${c.name}`);
  }

  return (
    <div className="grid gap-4">
      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardHeader title="Upcoming birthdays" icon={<Cake className="size-4" />} subtitle="next 45 days · reminders a week before, the day before and on the day" />
          <div className="px-4 pb-4">
            {birthdays.length ? (
              <ul className="divide-y">
                {birthdays.map((b) => (
                  <li key={b.contact.id} className="flex items-center gap-3 py-2 text-sm">
                    <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted text-center text-[10px] leading-tight"><span className="font-semibold">{b.date.getDate()}</span>{MONTHS[b.date.getMonth()]}</span>
                    <button onClick={() => setEdit(b.contact)} className="min-w-0 flex-1 truncate text-left font-medium hover:underline">{b.contact.name}</button>
                    <span className={b.days <= 1 ? 'font-medium text-primary' : 'text-muted-foreground'}>{whenText(b.days)}{b.turning ? ` · turns ${b.turning}` : ''}</span>
                  </li>
                ))}
              </ul>
            ) : <p className="py-3 text-sm text-muted-foreground">No birthdays in the next 45 days{contacts.data.some((c) => c.birthday_month) ? '' : ' — add birthdays to your people below'}.</p>}
          </div>
        </Card>
        <Card>
          <CardHeader title="Stay in touch" icon={<MessageCircle className="size-4" />} subtitle="people you haven't contacted for longer than you planned" />
          <div className="px-4 pb-4">
            {touch.length ? (
              <ul className="divide-y">
                {touch.slice(0, 8).map(({ contact: c, since }) => (
                  <li key={c.id} className="flex items-center gap-3 py-2 text-sm">
                    <button onClick={() => setEdit(c)} className="min-w-0 flex-1 truncate text-left font-medium hover:underline">{c.name}</button>
                    <span className="text-xs text-muted-foreground">{since == null ? 'not yet' : `${since} days ago`}</span>
                    {c.phone && <a href={`tel:${c.phone}`} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" aria-label={`Call ${c.name}`}><Phone className="size-4" /></a>}
                    <Button size="sm" variant="outline" onClick={() => contacted(c)}>Done</Button>
                  </li>
                ))}
              </ul>
            ) : <p className="py-3 text-sm text-muted-foreground">You're up to date. Set “Stay in touch every …” on a person to be reminded here.</p>}
          </div>
        </Card>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-0 flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people" aria-label="Search people" className="h-9 pl-9" />
        </div>
        <Button size="sm" className="ml-auto" onClick={newContact}><Plus />Add person</Button>
      </div>
      {!contacts.data.length ? (
        <EmptyState icon={<Users />} title="No people yet" body="Family, friends and the people you work with — with birthdays, how to reach them and how often you want to be in touch." action={<Button size="sm" onClick={newContact}><Plus />Add person</Button>} />
      ) : (
        <Card className="divide-y">
          {list.map((c) => {
            const b = nextBirthday(c, now);
            return (
              <div key={c.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span className="grid size-9 shrink-0 place-items-center rounded-full bg-muted font-medium">{c.name.trim().charAt(0).toUpperCase()}</span>
                <div className="min-w-0 flex-1">
                  <button onClick={() => setEdit(c)} className="block max-w-full truncate text-left font-medium hover:underline">{c.name}</button>
                  <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                    <span>{RELATION_LABEL[c.relation]}</span>
                    {b && <span>🎂 {b.date.getDate()} {MONTHS[b.date.getMonth()]}{b.turning ? ` (${b.turning})` : ''}</span>}
                    {c.last_contact_on && <span>last contact {fmtDate(c.last_contact_on, 'd MMM')}</span>}
                  </span>
                </div>
                {c.email && <a href={`mailto:${c.email}`} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" aria-label={`E-mail ${c.name}`}><Mail className="size-4" /></a>}
                {c.phone && <a href={`tel:${c.phone}`} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" aria-label={`Call ${c.name}`}><Phone className="size-4" /></a>}
                <button onClick={() => setEdit(c)} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" aria-label={`Edit ${c.name}`}><Pencil className="size-3.5" /></button>
              </div>
            );
          })}
          {!list.length && <p className="px-4 py-6 text-center text-sm text-muted-foreground">Nobody matches “{q}”.</p>}
        </Card>
      )}
      {edit && <ContactDialog initial={edit} onClose={() => { setEdit(null); if (openId) onOpen(null); }} />}
    </div>
  );
}

function ContactDialog({ initial, onClose }: { initial: Partial<Contact>; onClose: () => void }) {
  const invalidate = useInvalidate();
  const editing = Boolean(initial.id);
  const [ws, setWs] = React.useState(initial.workspace_id ?? '');
  const [name, setName] = React.useState(initial.name ?? '');
  const [relation, setRelation] = React.useState<ContactRelation>(initial.relation ?? 'friend');
  const [email, setEmail] = React.useState(initial.email ?? '');
  const [phone, setPhone] = React.useState(initial.phone ?? '');
  const [bDay, setBDay] = React.useState(initial.birthday_day ? String(initial.birthday_day) : '');
  const [bMonth, setBMonth] = React.useState(initial.birthday_month ? String(initial.birthday_month) : '');
  const [bYear, setBYear] = React.useState(initial.birth_year ? String(initial.birth_year) : '');
  const [every, setEvery] = React.useState(initial.keep_in_touch_days ? String(initial.keep_in_touch_days) : '');
  const [last, setLast] = React.useState(initial.last_contact_on ?? '');
  const [notes, setNotes] = React.useState(initial.notes ?? '');
  const [busy, setBusy] = React.useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (Boolean(bDay) !== Boolean(bMonth)) return toast.error('Enter both day and month of the birthday (the year is optional).');
    if (bDay && bMonth) {
      const max = new Date(2024, Number(bMonth), 0).getDate();
      if (Number(bDay) < 1 || Number(bDay) > max) return toast.error('That day doesn’t exist in this month.');
    }
    setBusy(true);
    const row = {
      workspace_id: ws, name: name.trim(), relation, email: email.trim() || null, phone: phone.trim() || null,
      birthday_day: bDay ? Number(bDay) : null, birthday_month: bMonth ? Number(bMonth) : null, birth_year: bYear ? Number(bYear) : null,
      keep_in_touch_days: every ? Number(every) : null, last_contact_on: last || null, notes: notes.trim() || null,
    };
    const { error } = editing ? await supabase().from('contacts').update(row).eq('id', initial.id!) : await supabase().from('contacts').insert(row);
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    void invalidate('contacts');
    toast.success(editing ? 'Saved' : `${row.name} added`);
    onClose();
  }
  async function remove() {
    if (!confirm(`Delete ${initial.name}?`)) return;
    const { error } = await supabase().from('contacts').delete().eq('id', initial.id!);
    if (error) return toast.error(errorMessage(error));
    void invalidate('contacts'); onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={editing ? initial.name ?? 'Edit person' : 'Add person'}>
        <form onSubmit={save} className="grid gap-3">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Name" htmlFor="p-name" className="col-span-2 sm:col-span-1"><Input id="p-name" required maxLength={120} autoFocus={!editing} value={name} onChange={(e) => setName(e.target.value)} /></Field>
            <Field label="Relation" htmlFor="p-rel"><Select id="p-rel" value={relation} onChange={(e) => setRelation(e.target.value as ContactRelation)}>{(Object.keys(RELATION_LABEL) as ContactRelation[]).map((r) => <option key={r} value={r}>{RELATION_LABEL[r]}</option>)}</Select></Field>
            <Field label="E-mail" htmlFor="p-email"><Input id="p-email" type="email" maxLength={200} value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
            <Field label="Phone" htmlFor="p-phone"><Input id="p-phone" type="tel" maxLength={60} value={phone} onChange={(e) => setPhone(e.target.value)} /></Field>
          </div>
          <Field label="Birthday" htmlFor="p-bday" hint="year optional">
            <div className="grid grid-cols-3 gap-2">
              <Input id="p-bday" inputMode="numeric" placeholder="Day" value={bDay} onChange={(e) => setBDay(e.target.value.replace(/\D/g, '').slice(0, 2))} aria-label="Birthday day" />
              <Select value={bMonth} onChange={(e) => setBMonth(e.target.value)} aria-label="Birthday month"><option value="">Month</option>{MONTHS.map((m, i) => <option key={m} value={i + 1}>{m}</option>)}</Select>
              <Input inputMode="numeric" placeholder="Year" value={bYear} onChange={(e) => setBYear(e.target.value.replace(/\D/g, '').slice(0, 4))} aria-label="Birth year" />
            </div>
          </Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Stay in touch every" htmlFor="p-every" hint="optional">
              <Select id="p-every" value={every} onChange={(e) => setEvery(e.target.value)}><option value="">— no reminder —</option>{[[7, 'week'], [14, '2 weeks'], [30, 'month'], [60, '2 months'], [90, '3 months'], [180, '6 months'], [365, 'year']].map(([n, l]) => <option key={n} value={n}>{l}</option>)}</Select>
            </Field>
            <Field label="Last in touch" htmlFor="p-last"><Input id="p-last" type="date" value={last} onChange={(e) => setLast(e.target.value)} /></Field>
          </div>
          <WorkspaceSelect value={ws} onChange={setWs} id="p-ws" />
          <Field label="Notes" htmlFor="p-notes" hint="gift ideas, kids' names, allergies …"><Textarea id="p-notes" rows={3} maxLength={4000} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
          {editing && initial.birthday_month && <p className="text-xs text-muted-foreground"><Badge tone="outline">tip</Badge> Birthday reminders come from here — you don't need a separate calendar entry.</p>}
          <DialogFooter>
            {editing && <Button type="button" variant="ghost" className="mr-auto text-destructive" onClick={remove}><Trash2 />Delete</Button>}
            <Button type="submit" loading={busy}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
