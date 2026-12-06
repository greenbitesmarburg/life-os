'use client';
import * as React from 'react';
import { toast } from 'sonner';
import { Archive, Check, Copy, Download, FilePlus2, Mail, Printer, Trash2 } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import { cancellationLetter, paymentReminderLetter } from '@/lib/domain/automation';
import { contractSchedule } from '@/lib/domain/contracts';
import { fmtDate, iso, today } from '@/lib/domain/dates';
import { fmtMoney } from '@/lib/domain/money';
import type { Contract, Draft, DraftKind, Transaction } from '@/lib/types';
import { cn, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Badge, Card, EmptyState, Skeleton } from '@/components/ui/misc';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { WorkspaceSelect } from '@/components/forms/common';
import { isMissingTable, MigrationNeeded } from '@/components/finance/wealth';
import { AUTOMATION_MIGRATION } from './rules';

const KIND_LABEL: Record<DraftKind, string> = { payment_reminder: 'Payment reminder', cancellation: 'Cancellation', letter: 'Letter' };
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function printLetter(d: Pick<Draft, 'title' | 'body'>) {
  const w = window.open('', '_blank', 'noopener=no,width=800,height=900');
  if (!w) return toast.error('Allow pop-ups to print');
  w.document.write(`<!doctype html><html><head><meta charset="utf-8"><title>${esc(d.title)}</title><style>@page{margin:25mm 20mm}body{font:11pt/1.5 Georgia,serif;color:#111;max-width:170mm;margin:0 auto}pre{white-space:pre-wrap;font:inherit}</style></head><body><pre>${esc(d.body)}</pre></body></html>`);
  w.document.close();
  w.focus();
  setTimeout(() => w.print(), 200);
}
function download(d: Pick<Draft, 'title' | 'body'>) {
  const url = URL.createObjectURL(new Blob([d.body], { type: 'text/plain;charset=utf-8' }));
  const a = Object.assign(document.createElement('a'), { href: url, download: `${d.title.replace(/[^\w\-äöüÄÖÜß ]+/g, '').trim().slice(0, 60) || 'letter'}.txt` });
  a.click();
  URL.revokeObjectURL(url);
}

/** Letters prepared by automations (or by hand). They are never sent automatically. */
export function DraftsTab() {
  const invalidate = useInvalidate();
  const [status, setStatus] = React.useState<'draft' | 'sent' | 'archived'>('draft');
  const drafts = useRows<Draft>('drafts', { key: status, build: (q) => q.eq('status', status).order('created_at', { ascending: false }).limit(200) });
  const [open, setOpen] = React.useState<Draft | null>(null);
  const [creating, setCreating] = React.useState(false);

  if (drafts.error) return isMissingTable(drafts.error) ? <MigrationNeeded file={AUTOMATION_MIGRATION} /> : <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{errorMessage(drafts.error)}</p>;
  return (
    <div className="grid gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select aria-label="Show" className="w-auto" value={status} onChange={(e) => setStatus(e.target.value as typeof status)}><option value="draft">To check</option><option value="sent">Sent</option><option value="archived">Archived</option></Select>
        <Button size="sm" variant="outline" onClick={() => setCreating(true)}><FilePlus2 />New letter</Button>
        <p className="text-xs text-muted-foreground">Check, adjust and send letters yourself — by post, e-mail or the partner’s cancellation button.</p>
      </div>
      {!drafts.data ? <div className="grid gap-2"><Skeleton className="h-16" /><Skeleton className="h-16" /></div> : !drafts.data.length ? (
        <EmptyState icon={<Mail />} title={status === 'draft' ? 'No letters to check' : 'Nothing here'} body={status === 'draft' ? 'Payment reminders and cancellation letters from your automations appear here. You can also write one now.' : undefined} />
      ) : (
        <ul className="grid gap-2 sm:grid-cols-2">
          {drafts.data.map((d) => (
            <li key={d.id}>
              <Card className="h-full transition-colors hover:border-primary/40">
                <button className="grid h-full w-full gap-1 p-3 text-left" onClick={() => setOpen(d)}>
                  <span className="flex items-center gap-2"><Badge tone={d.kind === 'cancellation' ? 'lavender' : d.kind === 'payment_reminder' ? 'warn' : 'default'}>{KIND_LABEL[d.kind]}</Badge><span className="text-xs text-muted-foreground">{d.lang.toUpperCase()} · {fmtDate(d.created_at)}{d.automation_id ? ' · automatic' : ''}</span></span>
                  <span className="truncate text-sm font-medium">{d.title}</span>
                  {d.subject && <span className="truncate text-xs text-muted-foreground">{d.subject}</span>}
                </button>
              </Card>
            </li>
          ))}
        </ul>
      )}
      {open && <DraftEditor draft={open} onClose={() => { setOpen(null); void invalidate('drafts'); }} />}
      {creating && <NewDraft onClose={() => setCreating(false)} onCreated={(d) => { setCreating(false); void invalidate('drafts'); setStatus('draft'); setOpen(d); }} />}
    </div>
  );
}

function DraftEditor({ draft, onClose }: { draft: Draft; onClose: () => void }) {
  const invalidate = useInvalidate();
  const [d, setD] = React.useState(draft);
  const [busy, setBusy] = React.useState<string | null>(null);
  const dirty = d.title !== draft.title || d.body !== draft.body || d.recipient !== draft.recipient || d.subject !== draft.subject;

  async function update(p: Partial<Draft>, msg?: string) {
    setBusy(Object.keys(p)[0] ?? 'save');
    const { error } = await supabase().from('drafts').update(p).eq('id', d.id);
    setBusy(null);
    if (error) { toast.error(errorMessage(error)); return false; }
    if (msg) toast.success(msg);
    return true;
  }
  async function save() { if (await update({ title: d.title.trim() || draft.title, recipient: d.recipient, subject: d.subject, body: d.body }, 'Saved')) setD({ ...d }); }
  async function markSent() {
    if (dirty && !(await update({ title: d.title, recipient: d.recipient, subject: d.subject, body: d.body }))) return;
    if (!(await update({ status: 'sent', sent_at: new Date().toISOString() }, 'Marked as sent'))) return;
    if (d.kind === 'cancellation' && d.contract_id && confirm('Also mark the contract as “cancellation sent”? Reminders for its deadline stop.')) {
      const { error } = await supabase().from('contracts').update({ status: 'cancellation_sent', cancellation_sent_at: iso(today()) }).eq('id', d.contract_id);
      if (error) toast.error(errorMessage(error)); else void invalidate('contracts');
    }
    onClose();
  }
  async function remove() {
    if (!confirm('Delete this letter? This cannot be undone.')) return;
    const { error } = await supabase().from('drafts').delete().eq('id', d.id);
    if (error) return toast.error(errorMessage(error));
    onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && (dirty && !confirm('Discard your changes?') ? null : onClose())}>
      <DialogContent wide title={KIND_LABEL[d.kind]} description={d.status === 'sent' && d.sent_at ? `Sent on ${fmtDate(d.sent_at)}` : 'Check every detail — fill in the [placeholders] before sending.'}>
        <div className="grid max-h-[65vh] gap-3 overflow-y-auto pr-1">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Title" htmlFor="dr-title"><Input id="dr-title" value={d.title} onChange={(e) => setD({ ...d, title: e.target.value })} /></Field>
            <Field label="To" htmlFor="dr-to"><Input id="dr-to" value={d.recipient ?? ''} onChange={(e) => setD({ ...d, recipient: e.target.value })} /></Field>
          </div>
          <Field label="Subject" htmlFor="dr-subject"><Input id="dr-subject" value={d.subject ?? ''} onChange={(e) => setD({ ...d, subject: e.target.value })} /></Field>
          <Field label="Letter" htmlFor="dr-body"><Textarea id="dr-body" rows={18} className={cn('font-serif text-sm leading-relaxed', /\[[^\]]+\]/.test(d.body) && 'border-warning')} value={d.body} onChange={(e) => setD({ ...d, body: e.target.value })} /></Field>
          {/\[[^\]]+\]/.test(d.body) && <p className="text-xs text-warning">Some [placeholders] still need your details.</p>}
          <p className="text-xs text-muted-foreground">Templates are a starting point, not legal advice.</p>
        </div>
        <DialogFooter className="flex-wrap">
          <Button variant="ghost" className="mr-auto text-destructive" onClick={remove}><Trash2 />Delete</Button>
          <Button variant="outline" onClick={() => navigator.clipboard.writeText(d.body).then(() => toast.success('Copied'))}><Copy />Copy</Button>
          <Button variant="outline" onClick={() => download(d)}><Download />.txt</Button>
          <Button variant="outline" onClick={() => printLetter(d)}><Printer />Print / PDF</Button>
          {d.status === 'draft' && <Button variant="outline" loading={busy === 'status'} onClick={() => update({ status: 'archived' }, 'Archived').then((ok) => ok && onClose())}><Archive />Archive</Button>}
          {dirty && <Button variant="outline" loading={busy === 'title'} onClick={save}>Save</Button>}
          {d.status !== 'sent' && <Button loading={busy === 'status'} onClick={markSent}><Check />Mark as sent</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

type OpenTx = Pick<Transaction, 'id' | 'workspace_id' | 'counterparty' | 'amount' | 'currency' | 'due_date' | 'booking_date' | 'invoice_number'>;

function NewDraft({ onClose, onCreated }: { onClose: () => void; onCreated: (d: Draft) => void }) {
  const { selected, defaultWorkspaceId, workspace, profile } = useApp();
  const [ws, setWs] = React.useState(selected === 'all' ? defaultWorkspaceId : selected);
  const [kind, setKind] = React.useState<DraftKind>('cancellation');
  const [lang, setLang] = React.useState<'de' | 'en'>('de');
  const [level, setLevel] = React.useState<1 | 2 | 3>(1);
  const [ref, setRef] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const txs = useRows<OpenTx>('transactions', { select: 'id, workspace_id, counterparty, amount, currency, due_date, booking_date, invoice_number', key: `receivables-${ws}`, scoped: false, enabled: kind === 'payment_reminder', build: (q) => q.eq('workspace_id', ws).eq('kind', 'income').eq('status', 'open').order('due_date').limit(200) });
  const contracts = useRows<Contract>('contracts', { key: `active-${ws}`, scoped: false, enabled: kind === 'cancellation', build: (q) => q.eq('workspace_id', ws).in('status', ['active', 'cancellation_planned']).order('partner').limit(300) });
  const w = workspace(ws);
  const sender = w?.kind === 'business' ? w.name : profile.display_name || w?.name || '';

  async function create() {
    setBusy(true);
    try {
      let row: Partial<Draft>;
      const now = new Date();
      if (kind === 'payment_reminder') {
        const t = txs.data?.find((x) => x.id === ref);
        if (!t) throw new Error('Choose an unpaid invoice');
        const l = paymentReminderLetter({ lang, level, sender, recipient: t.counterparty, invoiceNumber: t.invoice_number, invoiceDate: t.booking_date, amount: Number(t.amount), currency: t.currency, dueDate: t.due_date, today: now });
        row = { kind, title: l.title, subject: l.subject, recipient: l.recipient, body: l.body, transaction_id: t.id };
      } else if (kind === 'cancellation') {
        const c = contracts.data?.find((x) => x.id === ref);
        if (!c) throw new Error('Choose a contract');
        const sc = contractSchedule(c);
        const l = cancellationLetter({ lang, sender, partner: c.partner, contractTitle: c.title, contractNumber: c.contract_number, endDate: sc.termEnd ?? sc.earliestEnd, today: now });
        row = { kind, title: l.title, subject: l.subject, recipient: l.recipient, body: l.body, contract_id: c.id };
      } else {
        row = { kind, title: lang === 'de' ? 'Neuer Brief' : 'New letter', subject: '', recipient: '', body: `${sender}\n[${lang === 'de' ? 'Ihre Anschrift' : 'Your address'}]\n\n[${lang === 'de' ? 'Empfänger' : 'Recipient'}]\n\n${lang === 'de' ? `[Ort], ${now.toLocaleDateString('de-DE')}` : now.toLocaleDateString('en-GB')}\n\n${lang === 'de' ? 'Sehr geehrte Damen und Herren,\n\n\n\nMit freundlichen Grüßen' : 'Dear Sir or Madam,\n\n\n\nKind regards'}\n\n${sender}` };
      }
      const { data, error } = await supabase().from('drafts').insert({ ...row, workspace_id: ws, lang }).select('*').single();
      if (error) throw error;
      onCreated(data as Draft);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title="New letter">
        <div className="grid gap-3">
          <WorkspaceSelect id="nd-ws" value={ws} onChange={(v) => { setWs(v); setRef(''); }} />
          <div className="grid grid-cols-2 gap-3">
            <Field label="Kind" htmlFor="nd-kind"><Select id="nd-kind" value={kind} onChange={(e) => { setKind(e.target.value as DraftKind); setRef(''); }}>{(Object.keys(KIND_LABEL) as DraftKind[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</Select></Field>
            <Field label="Language" htmlFor="nd-lang"><Select id="nd-lang" value={lang} onChange={(e) => setLang(e.target.value as 'de' | 'en')}><option value="de">Deutsch</option><option value="en">English</option></Select></Field>
          </div>
          {kind === 'payment_reminder' && (
            <>
              <Field label="Unpaid invoice" htmlFor="nd-tx" hint={txs.data && !txs.data.length ? 'No open income in this workspace.' : undefined}>
                <Select id="nd-tx" value={ref} onChange={(e) => setRef(e.target.value)}><option value="">Choose…</option>{txs.data?.map((t) => <option key={t.id} value={t.id}>{t.counterparty ?? '—'} · {fmtMoney(t.amount, t.currency)}{t.due_date ? ` · due ${fmtDate(t.due_date)}` : ''}</option>)}</Select>
              </Field>
              <Field label="Stage" htmlFor="nd-level"><Select id="nd-level" value={level} onChange={(e) => setLevel(Number(e.target.value) as 1 | 2 | 3)}><option value={1}>Friendly reminder</option><option value={2}>First reminder notice</option><option value={3}>Final reminder</option></Select></Field>
            </>
          )}
          {kind === 'cancellation' && (
            <Field label="Contract" htmlFor="nd-c" hint={contracts.data && !contracts.data.length ? 'No active contracts in this workspace.' : undefined}>
              <Select id="nd-c" value={ref} onChange={(e) => setRef(e.target.value)}><option value="">Choose…</option>{contracts.data?.map((c) => <option key={c.id} value={c.id}>{c.partner} – {c.title}</option>)}</Select>
            </Field>
          )}
        </div>
        <DialogFooter><Button variant="outline" onClick={onClose}>Cancel</Button><Button onClick={create} loading={busy} disabled={kind !== 'letter' && !ref}>Write letter</Button></DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
