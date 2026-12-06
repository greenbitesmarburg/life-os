'use client';
import * as React from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { Mail, Phone, Plus, Search, Users } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import type { Contact, Transaction } from '@/lib/types';
import { contactFor, isOpen, stageLabel } from '@/lib/domain/business';
import { fmtDate, iso } from '@/lib/domain/dates';
import { fmtMoney, round2 } from '@/lib/domain/money';
import { errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/form';
import { Badge, Card, EmptyState, Skeleton, Stat } from '@/components/ui/misc';
import { Segmented } from '@/components/life/shared';
import { isMissingTable, MigrationNeeded } from '@/components/finance/wealth';
import { ActivityList, DealSheet } from './pipeline';
import { BIZ_RELATIONS, BUSINESS_MIGRATION, ContactDialog, DealDialog, LogActivity, useActivities, useBizContacts, useDeals } from './shared';

type Filter = 'all' | 'customer' | 'lead' | 'supplier' | 'colleague';

export function CustomersTab({ openId, onOpen }: { openId: string | null; onOpen: (id: string | null) => void }) {
  const contacts = useBizContacts();
  const deals = useDeals();
  // payments of the last 3 years, to show revenue and open items per contact
  const since = iso(new Date(new Date().getFullYear() - 3, 0, 1));
  const txs = useRows<Transaction>('transactions', { key: `biz:${since}`, paged: true, build: (q) => q.neq('kind', 'transfer').or(`booking_date.gte.${since},status.eq.open`) });
  const [filter, setFilter] = React.useState<Filter>('all');
  const [q, setQ] = React.useState('');
  const [edit, setEdit] = React.useState<Partial<Contact> | null>(null);

  const money = React.useMemo(() => {
    const m = new Map<string, { paid: number; open: number; overdue: number; currency: string }>();
    const list = contacts.data ?? [];
    const today = iso(new Date());
    for (const t of txs.data ?? []) {
      const id = contactFor(t, list);
      if (!id || (t.status !== 'paid' && t.status !== 'open')) continue;
      const r = m.get(id) ?? { paid: 0, open: 0, overdue: 0, currency: t.currency };
      if (t.currency !== r.currency) continue;
      if (t.status === 'paid') r.paid += Number(t.amount); else { r.open += Number(t.amount); if ((t.due_date ?? t.booking_date) < today) r.overdue += Number(t.amount); }
      m.set(id, r);
    }
    return m;
  }, [txs.data, contacts.data]);

  if (contacts.error) return isMissingTable(contacts.error) || /column|relation/.test(errorMessage(contacts.error)) ? <MigrationNeeded file={BUSINESS_MIGRATION} /> : <p className="text-sm text-destructive">{errorMessage(contacts.error)}</p>;
  if (!contacts.data) return <div className="grid gap-2"><Skeleton className="h-14" /><Skeleton className="h-14" /><Skeleton className="h-14" /></div>;

  const needle = q.trim().toLowerCase();
  const list = contacts.data.filter((c) => (filter === 'all' || c.relation === filter) && (!needle || [c.name, c.company, c.email, c.customer_number, ...(c.tags ?? [])].some((v) => v?.toLowerCase().includes(needle))));
  const openDeals = (id: string) => (deals.data ?? []).filter((d) => d.contact_id === id && isOpen(d)).length;
  const current = openId ? contacts.data.find((c) => c.id === openId) ?? null : null;

  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Segmented label="Type" value={filter} onChange={setFilter} options={[{ value: 'all', label: 'All' }, ...BIZ_RELATIONS.map((r) => ({ value: r.value as Filter, label: `${r.label}s`.replace('Partner / colleagues', 'Partners') }))]} />
        <div className="relative min-w-40 flex-1">
          <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
          <Input aria-label="Search contacts" className="pl-8" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Name, company, number, tag" />
        </div>
        <Button size="sm" onClick={() => setEdit({ relation: filter === 'all' ? 'customer' : filter })}><Plus />Contact</Button>
      </div>
      {!list.length ? <EmptyState icon={<Users />} title={contacts.data.length ? 'No match' : 'No customers or suppliers yet'} body="Add the people and companies you work with. Payments with the same name are matched automatically." /> : (
        <Card className="overflow-hidden">
          <ul className="divide-y">
            {list.map((c) => {
              const m = money.get(c.id);
              return (
                <li key={c.id}>
                  <button className="flex w-full flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 text-left hover:bg-muted/40" onClick={() => onOpen(c.id)}>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{c.company || c.name}</span>
                      <span className="block truncate text-xs text-muted-foreground">{c.company ? c.name : c.email ?? ''}{c.customer_number ? ` · #${c.customer_number}` : ''}</span>
                    </span>
                    <Badge tone={c.relation === 'customer' ? 'success' : c.relation === 'lead' ? 'sky' : c.relation === 'supplier' ? 'lavender' : 'outline'}>{BIZ_RELATIONS.find((r) => r.value === c.relation)?.label ?? c.relation}</Badge>
                    {openDeals(c.id) > 0 && <Badge tone="outline">{openDeals(c.id)} open deal{openDeals(c.id) === 1 ? '' : 's'}</Badge>}
                    {m && <span className="text-right text-xs tabular-nums">{fmtMoney(m.paid, m.currency)}{m.overdue > 0 && <span className="block text-destructive">{fmtMoney(m.overdue, m.currency)} overdue</span>}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </Card>
      )}
      <ContactDialog initial={edit} open={Boolean(edit)} onOpenChange={(o) => !o && setEdit(null)} onSaved={(c) => !edit?.id && onOpen(c.id)} />
      {current && <ContactDetail c={current} txs={txs.data ?? []} contacts={contacts.data} onClose={() => onOpen(null)} onEdit={() => setEdit(current)} />}
    </div>
  );
}

function ContactDetail({ c, txs, contacts, onClose, onEdit }: { c: Contact; txs: Transaction[]; contacts: Contact[]; onClose: () => void; onEdit: () => void }) {
  const { workspace } = useApp();
  const invalidate = useInvalidate();
  const deals = useDeals();
  const acts = useActivities({ contact: c.id });
  const [newDeal, setNewDeal] = React.useState(false);
  const mine = txs.filter((t) => contactFor(t, contacts) === c.id).sort((a, b) => (b.paid_at ?? b.booking_date).localeCompare(a.paid_at ?? a.booking_date));
  const cur = workspace(c.workspace_id)?.currency ?? 'EUR';
  const year = String(new Date().getFullYear());
  const sum = (f: (t: Transaction) => boolean) => round2(mine.filter((t) => t.currency === cur && f(t)).reduce((a, t) => a + Number(t.amount), 0));
  const kind = c.relation === 'supplier' ? 'expense' : 'income';
  const today = iso(new Date());
  const myDeals = (deals.data ?? []).filter((d) => d.contact_id === c.id);

  async function linkAll() {
    const ids = mine.filter((t) => !t.contact_id).map((t) => t.id);
    if (!ids.length) return;
    const { error } = await supabase().from('transactions').update({ contact_id: c.id }).in('id', ids);
    if (error) return toast.error(errorMessage(error));
    void invalidate('transactions');
    toast.success(`${ids.length} payment${ids.length === 1 ? '' : 's'} linked`);
  }
  async function archive() {
    const { error } = await supabase().from('contacts').update({ archived: true }).eq('id', c.id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('contacts');
    onClose();
  }

  return (
    <DealSheet title={c.company || c.name} onClose={onClose}>
      <div className="grid gap-4 text-sm">
        <div className="flex flex-wrap gap-2">
          <Badge tone="outline">{workspace(c.workspace_id)?.name}</Badge>
          {(c.tags ?? []).map((t) => <Badge key={t} tone="default">{t}</Badge>)}
        </div>
        <div className="grid gap-1">
          {c.company && <p>{c.name}</p>}
          {c.email && <a className="inline-flex items-center gap-1.5 text-primary hover:underline" href={`mailto:${c.email}`}><Mail className="size-3.5" />{c.email}</a>}
          {c.phone && <a className="inline-flex items-center gap-1.5 text-primary hover:underline" href={`tel:${c.phone}`}><Phone className="size-3.5" />{c.phone}</a>}
          {c.address && <p className="whitespace-pre-wrap text-muted-foreground">{c.address}</p>}
          <p className="text-xs text-muted-foreground">{[c.vat_id && `VAT ${c.vat_id}`, c.customer_number && `No. ${c.customer_number}`, c.payment_terms_days != null && `${c.payment_terms_days} days to pay`, c.website].filter(Boolean).join(' · ')}</p>
        </div>
        <div className="grid grid-cols-3 gap-3 rounded-lg border p-3">
          <Stat label={kind === 'income' ? `Revenue ${year}` : `Spent ${year}`} value={fmtMoney(sum((t) => t.status === 'paid' && (t.paid_at ?? t.booking_date).startsWith(year)), cur)} />
          <Stat label="All time" value={fmtMoney(sum((t) => t.status === 'paid'), cur)} />
          <Stat label="Open" value={fmtMoney(sum((t) => t.status === 'open'), cur)} hint={sum((t) => t.status === 'open' && (t.due_date ?? t.booking_date) < today) > 0 ? `${fmtMoney(sum((t) => t.status === 'open' && (t.due_date ?? t.booking_date) < today), cur)} overdue` : undefined} tone={sum((t) => t.status === 'open' && (t.due_date ?? t.booking_date) < today) > 0 ? 'bad' : undefined} />
        </div>
        {c.notes && <p className="whitespace-pre-wrap">{c.notes}</p>}
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" onClick={onEdit}>Edit</Button>
          {c.relation !== 'supplier' && <Button size="sm" variant="outline" onClick={() => setNewDeal(true)}><Plus />Deal</Button>}
          <Button size="sm" variant="ghost" onClick={archive}>Archive</Button>
        </div>

        {myDeals.length > 0 && (
          <section>
            <h3 className="mb-1 font-medium">Deals</h3>
            <ul className="divide-y rounded-lg border">
              {myDeals.map((d) => <li key={d.id} className="flex items-center gap-2 px-3 py-2"><span className="flex-1 truncate">{d.title}</span><Badge tone={d.stage === 'won' ? 'success' : d.stage === 'lost' ? 'danger' : 'sky'}>{stageLabel(d.stage)}</Badge><span className="tabular-nums">{fmtMoney(d.value, d.currency)}</span></li>)}
            </ul>
          </section>
        )}

        <section>
          <div className="mb-1 flex items-center justify-between">
            <h3 className="font-medium">Payments</h3>
            {mine.some((t) => !t.contact_id) && <Button size="sm" variant="ghost" onClick={linkAll} title="Payments were matched by name; link them for good">Link {mine.filter((t) => !t.contact_id).length}</Button>}
          </div>
          {!mine.length ? <p className="text-xs text-muted-foreground">No payments with this name yet.</p> : (
            <ul className="divide-y rounded-lg border">
              {mine.slice(0, 12).map((t) => (
                <li key={t.id} className="flex items-center gap-2 px-3 py-2 text-xs">
                  <span className="w-20 text-muted-foreground">{fmtDate(t.paid_at ?? t.booking_date, 'd MMM yy')}</span>
                  <span className="min-w-0 flex-1 truncate">{t.invoice_number ? `#${t.invoice_number} · ` : ''}{t.description ?? t.counterparty}</span>
                  {t.status === 'open' && <Badge tone={(t.due_date ?? t.booking_date) < today ? 'danger' : 'warn'}>open</Badge>}
                  <span className="tabular-nums">{fmtMoney(t.kind === 'expense' ? -t.amount : t.amount, t.currency)}</span>
                </li>
              ))}
            </ul>
          )}
          <Link href="/finance" className="mt-1 inline-block text-xs text-primary hover:underline">All payments in Finance</Link>
        </section>

        <section className="grid gap-2">
          <h3 className="font-medium">Activity</h3>
          <LogActivity workspaceId={c.workspace_id} contactId={c.id} label={c.company || c.name} />
          <ActivityList items={acts.data ?? []} />
        </section>
      </div>
      <DealDialog initial={newDeal ? { workspace_id: c.workspace_id, contact_id: c.id, stage: c.relation === 'lead' ? 'lead' : 'qualified' } : null} open={newDeal} onOpenChange={setNewDeal} />
    </DealSheet>
  );
}
