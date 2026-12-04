'use client';
import * as React from 'react';
import Link from 'next/link';
import { FileText, Package, Pencil, Plus, ShieldCheck, Trash2, Wrench } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import type { ItemCategory, OwnedItem } from '@/lib/types';
import { ITEM_LABEL, nextMaintenance, statutoryWarrantyUntil, warranty } from '@/lib/domain/life';
import { fmtDate, iso, today } from '@/lib/domain/dates';
import { fmtMoney, parseAmount } from '@/lib/domain/money';
import { errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Badge, Card, EmptyState, Skeleton, Stat } from '@/components/ui/misc';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { MoneyInput, WorkspaceSelect } from '@/components/forms/common';
import { LoadError, Segmented, plural } from './shared';

type DocLite = { id: string; workspace_id: string; title: string | null; file_name: string };

export function ThingsTab({ openId, onOpen }: { openId: string | null; onOpen: (id: string | null) => void }) {
  const { defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const items = useRows<OwnedItem>('owned_items', { build: (q) => q.eq('archived', false).order('name') });
  const docs = useRows<DocLite>('documents', { key: 'picker', select: 'id, workspace_id, title, file_name', build: (q) => q.order('created_at', { ascending: false }).limit(300) });
  const [edit, setEdit] = React.useState<Partial<OwnedItem> | null>(null);
  const [filter, setFilter] = React.useState<'all' | 'attention'>('all');

  React.useEffect(() => {
    if (openId && items.data) { const x = items.data.find((i) => i.id === openId); if (x) setEdit(x); }
  }, [openId, items.data]);

  if (items.error) return <LoadError error={items.error} />;
  if (!items.data) return <div className="grid gap-3"><Skeleton className="h-24" /><Skeleton className="h-48" /></div>;

  const now = new Date();
  const rows = items.data.map((it) => ({ it, w: warranty(it, now), m: nextMaintenance(it, now) }));
  const attention = rows.filter((r) => r.w.state === 'expiring' || (r.m && r.m.days <= 30));
  const shown = filter === 'attention' ? attention : rows;
  const inWarranty = rows.filter((r) => r.w.state === 'active' || r.w.state === 'expiring').length;
  const value = items.data.reduce((s, i) => s + Number(i.price ?? 0), 0);
  const newItem = () => setEdit({ workspace_id: defaultWorkspaceId, category: 'electronics', purchased_on: iso(today()) });

  async function maintained(it: OwnedItem) {
    const { error } = await supabase().from('owned_items').update({ last_maintenance_on: iso(today()) }).eq('id', it.id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('owned_items'); toast.success(`Maintenance of ${it.name} recorded`);
  }

  if (!items.data.length) return (
    <>
      <EmptyState icon={<Package />} title="Nothing tracked yet" body="Add the things you own that have a warranty or need regular service — phone, laptop, washing machine, car, boiler, bike. You'll be reminded before the warranty ends and when maintenance is due." action={<Button size="sm" onClick={newItem}><Plus />Add item</Button>} />
      {edit && <ItemDialog initial={edit} docs={docs.data ?? []} onClose={() => setEdit(null)} />}
    </>
  );

  return (
    <div className="grid gap-4">
      <div className="grid grid-cols-3 gap-3">
        <Stat label="Items" value={items.data.length} />
        <Stat label="Under warranty" value={inWarranty} tone="good" />
        <Stat label="Purchase value" value={fmtMoney(value, 'EUR', { compact: true })} />
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Show" value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All' }, { value: 'attention', label: `Needs attention (${attention.length})` }]} />
        <Button size="sm" className="ml-auto" onClick={newItem}><Plus />Add item</Button>
      </div>
      <Card className="divide-y">
        {shown.map(({ it, w, m }) => (
          <div key={it.id} className="flex flex-wrap items-center gap-3 px-4 py-3 text-sm">
            <div className="min-w-0 flex-1">
              <button onClick={() => setEdit(it)} className="block max-w-full truncate text-left font-medium hover:underline">{it.name}</button>
              <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                <span>{ITEM_LABEL[it.category]}</span>
                {it.purchased_on && <span>bought {fmtDate(it.purchased_on)}</span>}
                {it.price != null && <span>{fmtMoney(it.price)}</span>}
                {it.document_id && <Link href={`/documents?open=${it.document_id}`} className="inline-flex items-center gap-0.5 text-primary hover:underline"><FileText className="size-3" />receipt</Link>}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {w.state !== 'none' && <Badge tone={w.state === 'expired' ? 'outline' : w.state === 'expiring' ? 'warn' : 'success'}><ShieldCheck />{w.state === 'expired' ? 'warranty ended' : w.state === 'expiring' ? `warranty ends in ${plural(w.daysLeft!, 'day', 'days')}` : `warranty until ${fmtDate(it.warranty_until!, 'MMM yyyy')}`}</Badge>}
              {m && <Badge tone={m.days < 0 ? 'danger' : m.days <= 30 ? 'warn' : 'default'}><Wrench />{m.days < 0 ? `service overdue ${-m.days} d` : m.days === 0 ? 'service today' : `service ${fmtDate(m.date, 'd MMM yy')}`}</Badge>}
              {m && m.days <= 30 && <Button size="sm" variant="outline" onClick={() => maintained(it)}>Done</Button>}
              <button onClick={() => setEdit(it)} className="rounded-md p-1.5 text-muted-foreground hover:bg-muted" aria-label={`Edit ${it.name}`}><Pencil className="size-3.5" /></button>
            </div>
          </div>
        ))}
        {!shown.length && <p className="px-4 py-6 text-center text-sm text-muted-foreground">Nothing needs attention in the next 30 days.</p>}
      </Card>
      {edit && <ItemDialog initial={edit} docs={docs.data ?? []} onClose={() => { setEdit(null); if (openId) onOpen(null); }} />}
    </div>
  );
}

const str = (n: number | null | undefined) => (n == null ? '' : String(n).replace('.', ','));

function ItemDialog({ initial, docs, onClose }: { initial: Partial<OwnedItem>; docs: DocLite[]; onClose: () => void }) {
  const invalidate = useInvalidate();
  const editing = Boolean(initial.id);
  const [ws, setWs] = React.useState(initial.workspace_id ?? '');
  const [name, setName] = React.useState(initial.name ?? '');
  const [category, setCategory] = React.useState<ItemCategory>(initial.category ?? 'electronics');
  const [bought, setBought] = React.useState(initial.purchased_on ?? '');
  const [price, setPrice] = React.useState(str(initial.price));
  const [seller, setSeller] = React.useState(initial.seller ?? '');
  const [serial, setSerial] = React.useState(initial.serial_number ?? '');
  const [until, setUntil] = React.useState(initial.warranty_until ?? '');
  const [doc, setDoc] = React.useState(initial.document_id ?? '');
  const [every, setEvery] = React.useState(initial.maintenance_every_months ? String(initial.maintenance_every_months) : '');
  const [lastService, setLastService] = React.useState(initial.last_maintenance_on ?? '');
  const [serviceNote, setServiceNote] = React.useState(initial.maintenance_note ?? '');
  const [notes, setNotes] = React.useState(initial.notes ?? '');
  const [busy, setBusy] = React.useState(false);
  const wsDocs = docs.filter((x) => x.workspace_id === ws);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const row = {
      workspace_id: ws, name: name.trim(), category, purchased_on: bought || null, price: parseAmount(price), seller: seller.trim() || null, serial_number: serial.trim() || null,
      warranty_until: until || null, document_id: doc && wsDocs.some((x) => x.id === doc) ? doc : null, maintenance_every_months: every ? Number(every) : null,
      last_maintenance_on: lastService || null, maintenance_note: serviceNote.trim() || null, notes: notes.trim() || null,
    };
    const { error } = editing ? await supabase().from('owned_items').update(row).eq('id', initial.id!) : await supabase().from('owned_items').insert(row);
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    void invalidate('owned_items');
    toast.success(editing ? 'Saved' : `${row.name} added`);
    onClose();
  }
  async function remove() {
    if (!confirm(`Delete “${initial.name}”?`)) return;
    const { error } = await supabase().from('owned_items').delete().eq('id', initial.id!);
    if (error) return toast.error(errorMessage(error));
    void invalidate('owned_items'); onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={editing ? 'Edit item' : 'Add item'} description="Warranty and maintenance reminders come from these dates." wide>
        <form onSubmit={save} className="grid gap-3">
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Field label="Name" htmlFor="it-name" className="col-span-2"><Input id="it-name" required maxLength={160} autoFocus={!editing} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Bosch washing machine" /></Field>
            <Field label="Kind" htmlFor="it-cat"><Select id="it-cat" value={category} onChange={(e) => setCategory(e.target.value as ItemCategory)}>{(Object.keys(ITEM_LABEL) as ItemCategory[]).map((c) => <option key={c} value={c}>{ITEM_LABEL[c]}</option>)}</Select></Field>
            <Field label="Bought on" htmlFor="it-bought"><Input id="it-bought" type="date" value={bought} onChange={(e) => setBought(e.target.value)} /></Field>
            <Field label="Price" htmlFor="it-price"><MoneyInput id="it-price" value={price} onChange={setPrice} /></Field>
            <Field label="Bought from" htmlFor="it-seller"><Input id="it-seller" maxLength={160} value={seller} onChange={(e) => setSeller(e.target.value)} /></Field>
          </div>
          <Field label="Warranty until" htmlFor="it-until" extra={bought ? <button type="button" onClick={() => setUntil(statutoryWarrantyUntil(bought))} className="text-xs text-primary hover:underline">2-year legal warranty</button> : undefined}>
            <Input id="it-until" type="date" value={until} onChange={(e) => setUntil(e.target.value)} />
          </Field>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            <Field label="Service every" htmlFor="it-every" hint="optional"><Select id="it-every" value={every} onChange={(e) => setEvery(e.target.value)}><option value="">— never —</option>{[1, 3, 6, 12, 24, 36].map((n) => <option key={n} value={n}>{n === 1 ? 'month' : n < 12 ? `${n} months` : n === 12 ? 'year' : `${n / 12} years`}</option>)}</Select></Field>
            <Field label="Last service" htmlFor="it-last"><Input id="it-last" type="date" value={lastService} onChange={(e) => setLastService(e.target.value)} /></Field>
            <Field label="What to do" htmlFor="it-snote"><Input id="it-snote" maxLength={300} value={serviceNote} onChange={(e) => setServiceNote(e.target.value)} placeholder="e.g. descale, oil change" /></Field>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Serial number" htmlFor="it-serial"><Input id="it-serial" maxLength={120} value={serial} onChange={(e) => setSerial(e.target.value)} /></Field>
            <Field label="Receipt / warranty document" htmlFor="it-doc"><Select id="it-doc" value={doc} onChange={(e) => setDoc(e.target.value)}><option value="">— none —</option>{wsDocs.map((x) => <option key={x.id} value={x.id}>{x.title || x.file_name}</option>)}</Select></Field>
          </div>
          <WorkspaceSelect value={ws} onChange={setWs} id="it-ws" />
          <Field label="Notes" htmlFor="it-notes"><Textarea id="it-notes" rows={2} maxLength={4000} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
          <DialogFooter>
            {editing && <Button type="button" variant="ghost" className="mr-auto text-destructive" onClick={remove}><Trash2 />Delete</Button>}
            <Button type="submit" loading={busy}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
