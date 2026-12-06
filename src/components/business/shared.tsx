'use client';
import * as React from 'react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import type { Contact, ContactRelation } from '@/lib/types';
import { STAGES, type CrmActivity, type Deal, type Stage } from '@/lib/domain/business';
import { parseAmount } from '@/lib/domain/money';
import { errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { WorkspaceSelect } from '@/components/forms/common';

export const BUSINESS_MIGRATION = '20261210000011_business.sql';
export const BIZ_RELATIONS: { value: ContactRelation; label: string }[] = [
  { value: 'customer', label: 'Customer' }, { value: 'lead', label: 'Lead' }, { value: 'supplier', label: 'Supplier' }, { value: 'colleague', label: 'Partner / colleague' },
];
export const BIZ_RELATION_SET = new Set<ContactRelation>(['customer', 'lead', 'supplier', 'colleague']);

export const useDeals = () => useRows<Deal>('deals', { build: (q) => q.order('position').order('created_at', { ascending: false }) });
export const useBizContacts = () => useRows<Contact>('contacts', { key: 'biz', build: (q) => q.in('relation', [...BIZ_RELATION_SET]).eq('archived', false).order('name') });
export const useActivities = (filter?: { contact?: string; deal?: string }) => useRows<CrmActivity>('crm_activities', {
  key: `${filter?.contact ?? ''}:${filter?.deal ?? ''}`,
  build: (q) => {
    let r = q;
    if (filter?.contact) r = r.eq('contact_id', filter.contact);
    if (filter?.deal) r = r.eq('deal_id', filter.deal);
    return r.order('happened_at', { ascending: false }).limit(200);
  },
});

/** The currency of a workspace (reports never add different currencies). */
export function useCurrency() {
  const { workspace } = useApp();
  return (ws: string | null | undefined) => (ws ? workspace(ws)?.currency : null) ?? 'EUR';
}

// ───────────────────────── contact editor ─────────────────────────

export function ContactDialog({ initial, open, onOpenChange, onSaved }: { initial: Partial<Contact> | null; open: boolean; onOpenChange: (o: boolean) => void; onSaved?: (c: Contact) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={initial?.id ? 'Edit contact' : 'New contact'} wide>
        {initial && <ContactForm initial={initial} onDone={(c) => { onOpenChange(false); onSaved?.(c); }} />}
      </DialogContent>
    </Dialog>
  );
}

function ContactForm({ initial, onDone }: { initial: Partial<Contact>; onDone: (c: Contact) => void }) {
  const { defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const [f, setF] = React.useState<Partial<Contact>>({ relation: 'customer', workspace_id: defaultWorkspaceId, ...initial });
  const [busy, setBusy] = React.useState(false);
  const set = <K extends keyof Contact>(k: K, v: Contact[K]) => setF((x) => ({ ...x, [k]: v }));
  const txt = (k: keyof Contact) => ({ value: (f[k] as string | null | undefined) ?? '', onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => set(k, (e.target.value || null) as never) });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const row = {
      workspace_id: f.workspace_id, name: (f.name ?? '').trim(), relation: f.relation, company: f.company?.trim() || null, email: f.email?.trim() || null,
      phone: f.phone?.trim() || null, address: f.address?.trim() || null, website: f.website?.trim() || null, vat_id: f.vat_id?.trim() || null,
      customer_number: f.customer_number?.trim() || null, payment_terms_days: f.payment_terms_days ?? null, notes: f.notes?.trim() || null,
      tags: (f.tags ?? []).filter(Boolean),
    };
    if (!row.name) return toast.error('Enter a name.');
    setBusy(true);
    const q = f.id ? supabase().from('contacts').update(row).eq('id', f.id) : supabase().from('contacts').insert(row);
    const { data, error } = await q.select().single();
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    void invalidate('contacts');
    toast.success(f.id ? 'Saved' : 'Contact added');
    onDone(data as Contact);
  }

  return (
    <form onSubmit={submit} className="grid gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name" htmlFor="c-name"><Input id="c-name" autoFocus required maxLength={120} {...txt('name')} placeholder="Contact person or company" /></Field>
        <Field label="Company" htmlFor="c-company"><Input id="c-company" maxLength={160} {...txt('company')} /></Field>
        <Field label="Type" htmlFor="c-rel">
          <Select id="c-rel" value={f.relation} onChange={(e) => set('relation', e.target.value as ContactRelation)}>
            {BIZ_RELATIONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
            {f.relation && !BIZ_RELATION_SET.has(f.relation) && <option value={f.relation}>{f.relation}</option>}
          </Select>
        </Field>
        {!f.id ? <WorkspaceSelect value={f.workspace_id ?? ''} onChange={(v) => set('workspace_id', v)} id="c-ws" /> : <div />}
        <Field label="E-mail" htmlFor="c-mail"><Input id="c-mail" type="email" maxLength={200} {...txt('email')} /></Field>
        <Field label="Phone" htmlFor="c-phone"><Input id="c-phone" maxLength={60} {...txt('phone')} /></Field>
        <Field label="Website" htmlFor="c-web"><Input id="c-web" maxLength={200} {...txt('website')} /></Field>
        <Field label="VAT ID" htmlFor="c-vat"><Input id="c-vat" maxLength={40} {...txt('vat_id')} placeholder="DE123456789" /></Field>
        <Field label="Customer / supplier no." htmlFor="c-no"><Input id="c-no" maxLength={40} {...txt('customer_number')} /></Field>
        <Field label="Payment terms (days)" htmlFor="c-terms">
          <Input id="c-terms" type="number" min={0} max={365} value={f.payment_terms_days ?? ''} onChange={(e) => set('payment_terms_days', e.target.value === '' ? null : Number(e.target.value))} />
        </Field>
      </div>
      <Field label="Address" htmlFor="c-addr"><Textarea id="c-addr" rows={2} maxLength={400} {...txt('address')} /></Field>
      <Field label="Tags (comma-separated)" htmlFor="c-tags">
        <Input id="c-tags" value={(f.tags ?? []).join(', ')} onChange={(e) => set('tags', e.target.value.split(',').map((t) => t.trim()).slice(0, 20) as never)} placeholder="key account, Berlin" />
      </Field>
      <Field label="Notes" htmlFor="c-notes"><Textarea id="c-notes" rows={3} maxLength={4000} {...txt('notes')} /></Field>
      <DialogFooter><Button type="submit" loading={busy}>{f.id ? 'Save' : 'Add contact'}</Button></DialogFooter>
    </form>
  );
}

// ───────────────────────── deal editor ─────────────────────────

export function DealDialog({ initial, open, onOpenChange }: { initial: Partial<Deal> | null; open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={initial?.id ? 'Edit deal' : 'New deal'}>
        {initial && <DealForm initial={initial} onDone={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function DealForm({ initial, onDone }: { initial: Partial<Deal>; onDone: () => void }) {
  const { defaultWorkspaceId } = useApp();
  const currencyOf = useCurrency();
  const invalidate = useInvalidate();
  const contacts = useBizContacts();
  const [ws, setWs] = React.useState(initial.workspace_id ?? defaultWorkspaceId);
  const [title, setTitle] = React.useState(initial.title ?? '');
  const [contact, setContact] = React.useState(initial.contact_id ?? '');
  const [value, setValue] = React.useState(initial.value != null ? String(initial.value).replace('.', ',') : '');
  const [stage, setStage] = React.useState<Stage>(initial.stage ?? 'lead');
  const [prob, setProb] = React.useState(initial.probability != null ? String(initial.probability) : '');
  const [close, setClose] = React.useState(initial.expected_close ?? '');
  const [source, setSource] = React.useState(initial.source ?? '');
  const [lost, setLost] = React.useState(initial.lost_reason ?? '');
  const [notes, setNotes] = React.useState(initial.notes ?? '');
  const [busy, setBusy] = React.useState(false);
  const options = (contacts.data ?? []).filter((c) => c.workspace_id === ws && c.relation !== 'supplier');

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const amount = value.trim() ? parseAmount(value) : 0;
    if (amount == null || amount < 0) return toast.error('Enter a valid amount.');
    const p = prob.trim() === '' ? null : Math.round(Number(prob));
    if (p != null && (Number.isNaN(p) || p < 0 || p > 100)) return toast.error('Probability is 0–100 %.');
    const row = {
      workspace_id: ws, title: title.trim(), contact_id: contact || null, value: amount, currency: initial.currency ?? currencyOf(ws), stage, probability: p,
      expected_close: close || null, source: source.trim() || null, lost_reason: stage === 'lost' ? lost.trim() || null : null, notes: notes.trim() || null,
    };
    setBusy(true);
    const { error } = initial.id ? await supabase().from('deals').update(row).eq('id', initial.id) : await supabase().from('deals').insert(row);
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    void invalidate('deals');
    toast.success(initial.id ? 'Saved' : 'Deal added');
    onDone();
  }

  return (
    <form onSubmit={submit} className="grid gap-3">
      <Field label="What is it?" htmlFor="d-title"><Input id="d-title" autoFocus required maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Website relaunch" /></Field>
      <div className="grid grid-cols-2 gap-3">
        {!initial.id && <WorkspaceSelect value={ws} onChange={(v) => { setWs(v); setContact(''); }} id="d-ws" />}
        <Field label="Customer / lead" htmlFor="d-contact">
          <Select id="d-contact" value={contact} onChange={(e) => setContact(e.target.value)}>
            <option value="">—</option>
            {options.map((c) => <option key={c.id} value={c.id}>{c.company ? `${c.company} (${c.name})` : c.name}</option>)}
          </Select>
        </Field>
        <Field label={`Value (${initial.currency ?? currencyOf(ws)})`} htmlFor="d-value"><Input id="d-value" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} placeholder="0,00" /></Field>
        <Field label="Stage" htmlFor="d-stage">
          <Select id="d-stage" value={stage} onChange={(e) => setStage(e.target.value as Stage)}>{STAGES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</Select>
        </Field>
        <Field label="Probability %" htmlFor="d-prob" hint={`Empty = ${STAGES.find((s) => s.value === stage)!.probability} % for this stage`}>
          <Input id="d-prob" type="number" min={0} max={100} value={prob} onChange={(e) => setProb(e.target.value)} />
        </Field>
        <Field label="Expected close" htmlFor="d-close"><Input id="d-close" type="date" value={close} onChange={(e) => setClose(e.target.value)} /></Field>
        <Field label="Source" htmlFor="d-source"><Input id="d-source" maxLength={80} value={source} onChange={(e) => setSource(e.target.value)} placeholder="referral, website, fair…" /></Field>
      </div>
      {stage === 'lost' && <Field label="Why was it lost?" htmlFor="d-lost"><Input id="d-lost" maxLength={300} value={lost} onChange={(e) => setLost(e.target.value)} /></Field>}
      <Field label="Notes" htmlFor="d-notes"><Textarea id="d-notes" rows={3} maxLength={4000} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      <DialogFooter><Button type="submit" loading={busy}>{initial.id ? 'Save' : 'Add deal'}</Button></DialogFooter>
    </form>
  );
}

// ───────────────────────── activity logger ─────────────────────────

export const ACTIVITY_LABEL: Record<CrmActivity['kind'], string> = { call: 'Call', email: 'E-mail', meeting: 'Meeting', note: 'Note', offer: 'Offer sent', order: 'Order' };

export function LogActivity({ workspaceId, contactId, dealId, label }: { workspaceId: string; contactId?: string | null; dealId?: string | null; label: string }) {
  const invalidate = useInvalidate();
  const [kind, setKind] = React.useState<CrmActivity['kind']>('call');
  const [summary, setSummary] = React.useState('');
  const [follow, setFollow] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!summary.trim()) return;
    setBusy(true);
    const db = supabase();
    let task_id: string | null = null;
    if (follow) {
      const t = await db.from('tasks').insert({ workspace_id: workspaceId, title: `Follow up: ${label}`.slice(0, 300), due_at: new Date(`${follow}T09:00:00`).toISOString(), due_all_day: true, notes: summary.trim().slice(0, 2000) }).select('id').single();
      if (t.error) { setBusy(false); return toast.error(errorMessage(t.error)); }
      task_id = t.data.id;
    }
    const { error } = await db.from('crm_activities').insert({ workspace_id: workspaceId, contact_id: contactId ?? null, deal_id: dealId ?? null, kind, summary: summary.trim(), task_id });
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    setSummary(''); setFollow('');
    void invalidate('crm_activities', 'tasks', 'deals');
    toast.success(task_id ? 'Logged · follow-up task created' : 'Logged');
  }
  return (
    <form onSubmit={save} className="grid gap-2 rounded-lg border p-3">
      <div className="flex flex-wrap gap-2">
        <Select aria-label="Kind" className="h-9 w-auto" value={kind} onChange={(e) => setKind(e.target.value as CrmActivity['kind'])}>
          {Object.entries(ACTIVITY_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </Select>
        <Input aria-label="Follow up on" title="Follow up on (creates a task)" type="date" className="h-9 w-auto" value={follow} onChange={(e) => setFollow(e.target.value)} />
      </div>
      <Textarea aria-label="What happened?" rows={2} maxLength={2000} value={summary} onChange={(e) => setSummary(e.target.value)} placeholder="What happened? What was agreed?" />
      <Button type="submit" size="sm" className="w-fit" loading={busy} disabled={!summary.trim()}>Log</Button>
    </form>
  );
}
