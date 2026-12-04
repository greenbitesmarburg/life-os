'use client';
import * as React from 'react';
import { OpenMatchBanner, RepeatFields, useOpenMatches } from '@/components/forms/repeat-fields';
import { createSeries, ONE_TIME, settleWithReceipt, type RepeatChoice } from '@/lib/finance-actions';
import { Suspense } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { AnimatePresence, motion } from 'framer-motion';
import { CalendarPlus, CheckSquare, Check, FileText, Paperclip, Pencil, ScrollText, Send, TrendingDown, TrendingUp, X } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import { uploadDocument, linkDocument } from '@/lib/actions';
import { canOcr, extractText, guessType } from '@/lib/ocr';
import type { InboxSuggestion, SuggestedRecord } from '@/lib/domain/classify';
import { fmtDate, iso, today } from '@/lib/domain/dates';
import { fmtMoney, parseAmount } from '@/lib/domain/money';
import type { InboxItem, Transaction } from '@/lib/types';
import { cn, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Badge, Card, Confidence, EmptyState, PageHeader, Progress, Skeleton } from '@/components/ui/misc';
import { AiToggle, analyze } from '@/components/ai';
import { useQuickAdd } from '@/components/shell/quick-add';
import { WorkspaceSelect } from '@/components/forms/common';

const TYPES: { value: SuggestedRecord; label: string; icon: React.ComponentType<{ className?: string }> }[] = [
  { value: 'task', label: 'Task', icon: CheckSquare },
  { value: 'event', label: 'Appointment', icon: CalendarPlus },
  { value: 'expense', label: 'Expense / bill', icon: TrendingDown },
  { value: 'income', label: 'Income', icon: TrendingUp },
  { value: 'contract', label: 'Contract', icon: ScrollText },
];

export default function InboxPage() {
  return <Suspense><Inbox /></Suspense>;
}

function Inbox() {
  const params = useSearchParams();
  const { selected, defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const [text, setText] = React.useState('');
  const [file, setFile] = React.useState<File | null>(null);
  const [useAi, setUseAi] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [pct, setPct] = React.useState(0);
  const [showDone, setShowDone] = React.useState(false);
  const ref = React.useRef<HTMLTextAreaElement>(null);
  const fileRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => { if (params.get('focus')) ref.current?.focus(); }, [params]);

  // inbox items belong to the user (not a workspace) so they're not workspace-scoped
  const { data: items, isLoading } = useRows<InboxItem>('inbox_items', { scoped: false, key: showDone ? 'all' : 'new', build: (b) => (showDone ? b : b.eq('status', 'new')).order('created_at', { ascending: false }).limit(100) });
  const pending = items?.filter((i) => i.status === 'new') ?? [];
  const done = items?.filter((i) => i.status !== 'new') ?? [];

  async function submit(e?: React.FormEvent) {
    e?.preventDefault();
    if (!text.trim() && !file) return;
    const ws = selected === 'all' ? defaultWorkspaceId : selected;
    let content = text.trim();
    let documentId: string | null = null;
    try {
      if (file) {
        let ocr: { text: string; engine: string } | null = null;
        if (canOcr(file.type || guessType(file.name))) {
          setBusy('ocr'); setPct(0);
          ocr = await extractText(file, (_s, p) => setPct(p));
        }
        setBusy('upload');
        const up = await uploadDocument(file, ws, { title: file.name.replace(/\.[^.]+$/, ''), doc_type: /rechnung|invoice/i.test(ocr?.text ?? '') ? 'invoice' : /quittung|beleg|receipt/i.test(ocr?.text ?? '') ? 'receipt' : 'other', ocr_text: ocr?.text ?? null, ocr_engine: ocr?.engine ?? null });
        documentId = up.id;
        if (up.duplicate) toast.info('This file is already in your vault — using the existing copy.');
        content = [content, ocr?.text].filter(Boolean).join('\n\n');
      }
      setBusy('analyse');
      const r = await analyze<InboxSuggestion>('inbox', content || file?.name || 'Document', { useAi, workspaceId: ws });
      if (r.warning) toast.warning(r.warning);
      const { error } = await supabase().from('inbox_items').insert({
        raw_text: text.trim() || null, document_id: documentId, workspace_id: r.result?.workspace_id ?? ws,
        suggestion: r.result, confidence: r.result?.confidence ?? null, provider: r.result?.provider ?? r.provider,
      });
      if (error) throw error;
      setText(''); setFile(null);
      void invalidate('inbox_items', 'documents');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Smart inbox" subtitle="Type, paste or snap anything. The inbox suggests where it belongs — you confirm with one click." />

      <Card className="p-4">
        <form onSubmit={submit} className="grid gap-3">
          <label htmlFor="inbox-text" className="sr-only">What's on your mind?</label>
          <Textarea
            id="inbox-text" ref={ref} rows={3} value={text} onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit(); }}
            placeholder={'e.g. “Dentist Tuesday 3pm”, “Pay Telekom 49,99 € by Friday”, “Kunde Müller hat 1.200 € überwiesen”'}
          />
          {file && (
            <div className="flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-2 text-sm">
              <FileText className="size-4 shrink-0" /><span className="min-w-0 flex-1 truncate">{file.name}</span>
              <Button type="button" size="icon-sm" variant="ghost" onClick={() => setFile(null)} aria-label="Remove file"><X /></Button>
            </div>
          )}
          {busy === 'ocr' && <Progress value={pct} label="Reading text from file" />}
          <div className="flex flex-wrap items-center gap-2">
            <input ref={fileRef} type="file" accept="image/*,application/pdf" capture="environment" className="hidden" onChange={(e) => { setFile(e.target.files?.[0] ?? null); e.target.value = ''; }} />
            <Button type="button" variant="outline" size="sm" onClick={() => fileRef.current?.click()}><Paperclip />Photo or file</Button>
            <AiToggle value={useAi} onChange={setUseAi} />
            <Button type="submit" size="sm" className="ml-auto" loading={Boolean(busy)} disabled={!text.trim() && !file}>
              <Send />{busy === 'ocr' ? 'Reading…' : busy === 'upload' ? 'Saving…' : busy === 'analyse' ? 'Thinking…' : 'Process'}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">⌘/Ctrl + Enter to send. Photos are read on your device; with AI off, built-in rules make the suggestion.</p>
        </form>
      </Card>

      <section className="mt-6">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-sm font-medium">To review {pending.length > 0 && <Badge tone="lavender" className="ml-1">{pending.length}</Badge>}</h2>
          <Button size="sm" variant="ghost" onClick={() => setShowDone((s) => !s)}>{showDone ? 'Hide history' : 'Show history'}</Button>
        </div>
        {isLoading && !items ? <Skeleton className="h-40" /> : pending.length === 0 ? (
          <EmptyState title="Inbox zero" body="Everything you capture lands here first, with a suggestion for where it belongs." />
        ) : (
          <ul className="grid gap-3">
            <AnimatePresence initial={false}>
              {pending.map((i) => (
                <motion.li key={i.id} layout initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, x: 40 }}>
                  <SuggestionCard item={i} />
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        )}
        {showDone && done.length > 0 && (
          <ul className="mt-4 divide-y rounded-xl border">
            {done.map((i) => (
              <li key={i.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
                <span className="min-w-0 flex-1 truncate">{i.suggestion?.title ?? i.raw_text ?? 'Document'}</span>
                <span className="text-xs text-muted-foreground">{fmtDate(i.created_at)}</span>
                {i.status === 'processed' ? <Badge tone="success">{TYPES.find((t) => t.value === i.created_record_type)?.label ?? i.created_record_type}</Badge> : <Badge>dismissed</Badge>}
                {i.status === 'processed' && i.created_record_id && <RecordLink type={i.created_record_type} id={i.created_record_id} />}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function RecordLink({ type, id }: { type: string | null; id: string }) {
  const href = type === 'task' ? `/tasks?open=${id}` : type === 'contract' ? `/contracts?open=${id}` : type === 'event' ? '/calendar' : `/finance?tab=transactions&open=${id}`;
  return <Link href={href} className="text-xs text-primary hover:underline">Open</Link>;
}

function SuggestionCard({ item }: { item: InboxItem }) {
  const { categoriesFor, accountsFor, workspaces } = useApp();
  const invalidate = useInvalidate();
  const quick = useQuickAdd();
  const s = item.suggestion;
  const [type, setType] = React.useState<SuggestedRecord>(s?.record_type ?? 'task');
  const [ws, setWs] = React.useState(s?.workspace_id ?? item.workspace_id ?? workspaces[0]?.id);
  const [title, setTitle] = React.useState(s?.title ?? item.raw_text?.slice(0, 140) ?? 'Document');
  const [date, setDate] = React.useState(s?.date ?? '');
  const [time, setTime] = React.useState(s?.time ?? '');
  const [amount, setAmount] = React.useState(s?.amount != null ? String(s.amount).replace('.', ',') : '');
  const [busy, setBusy] = React.useState(false);
  const [repeat, setRepeat] = React.useState<RepeatChoice>(ONE_TIME);

  const scope = type === 'expense' || type === 'income' ? 'finance' : type;
  const category = s?.category_name ? categoriesFor(ws, scope).find((c) => c.name === s.category_name) ?? null : null;
  const amt = parseAmount(amount);
  const needsAmount = type === 'expense' || type === 'income';
  const notes = [item.raw_text && item.raw_text !== title ? item.raw_text : null, s?.notes && s.notes !== item.raw_text ? s.notes : null].filter(Boolean).join('\n\n') || null;
  const isMoney = type === 'expense' || type === 'income';
  const recurring = isMoney && repeat.frequency !== 'none';
  const futureDate = Boolean(date && date > iso(today()));
  // a receipt (no future deadline) with the same amount as an open bill settles that bill
  const matches = useOpenMatches({ workspace_id: ws, kind: type, amount: amt, counterparty: s?.counterparty, text: `${title} ${item.raw_text ?? ''}`, enabled: isMoney && !recurring && !futureDate });
  const [settling, setSettling] = React.useState(false);
  async function settle(match: Transaction) {
    setSettling(true);
    try {
      await settleWithReceipt(match, null, date || null);
      await finish(type, match.id);
      toast.success(match.kind === 'income' ? 'Marked as received' : 'Bill marked as paid');
    } catch (e) { toast.error(errorMessage(e)); } finally { setSettling(false); }
  }
  const startAt = date ? new Date(`${date}T${time || '09:00'}:00`).toISOString() : null;

  async function finish(recordType: string, id: string) {
    if (item.document_id) {
      const target = recordType === 'task' ? { task_id: id } : recordType === 'event' ? { event_id: id } : recordType === 'contract' ? { contract_id: id } : { transaction_id: id };
      await linkDocument(item.document_id, target).catch(() => undefined);
    }
    const { error } = await supabase().from('inbox_items').update({ status: 'processed', created_record_type: recordType, created_record_id: id, workspace_id: ws }).eq('id', item.id);
    if (error) throw error;
    void invalidate('inbox_items', 'tasks', 'events', 'transactions', 'contracts', 'document_links');
  }

  async function create() {
    if (!title.trim()) return toast.error('Give it a title.');
    if (needsAmount && (!amt || amt <= 0)) return toast.error('Enter an amount.');
    setBusy(true);
    try {
      const db = supabase();
      let res: { data: { id: string } | null; error: unknown };
      if (type === 'task') {
        res = await db.from('tasks').insert({ workspace_id: ws, title: title.trim(), notes, due_at: startAt, due_all_day: !time, priority: s?.priority ?? 'medium', category_id: category?.id ?? null }).select('id').single();
      } else if (type === 'event') {
        if (!startAt) { setBusy(false); return toast.error('Appointments need a date.'); }
        const end = new Date(new Date(startAt).getTime() + 60 * 60 * 1000).toISOString();
        res = await db.from('events').insert({ workspace_id: ws, title: title.trim(), description: notes, start_at: startAt, end_at: time ? end : null, all_day: !time, category_id: category?.id ?? null }).select('id').single();
      } else if (type === 'contract') {
        res = await db.from('contracts').insert({ workspace_id: ws, partner: (s?.counterparty ?? title).slice(0, 200), title: title.trim().slice(0, 200), start_date: date || iso(today()), amount: amt && amt > 0 ? amt : 0, notes }).select('id').single();
      } else {
        const future = futureDate;
        const first = date || iso(today());
        const account = accountsFor(ws)[0]?.id ?? null;
        let recurringId: string | null = null;
        if (recurring) {
          if (repeat.end.mode === 'date' && !repeat.end.date) { setBusy(false); return toast.error('Choose when the recurring payment ends.'); }
          recurringId = await createSeries({
            workspace_id: ws, kind: type, amount: amt!, counterparty: s?.counterparty || title.trim(), description: title.trim(), category_id: category?.id ?? null,
            account_id: account, payment_method: null, firstDate: first, open: future, repeat,
          });
        }
        res = await db.from('transactions').insert({
          workspace_id: ws, kind: type, status: future ? 'open' : 'paid', amount: amt, booking_date: future ? iso(today()) : first, due_date: future || recurring ? first : null,
          counterparty: s?.counterparty ?? null, description: title.trim(), category_id: category?.id ?? null, account_id: account, source: 'inbox', recurring_id: recurringId,
        }).select('id').single();
      }
      if (res.error || !res.data) throw res.error ?? new Error('Not created');
      await finish(type, res.data.id);
      toast.success(`${TYPES.find((t) => t.value === type)!.label} created`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  /** open the full form prefilled; the item stays in the inbox until the user marks it done */
  function editFirst() {
    const base = { workspace_id: ws };
    if (type === 'task') quick.openTask({ ...base, title, notes, due_at: startAt, due_all_day: !time, priority: s?.priority ?? 'medium', category_id: category?.id ?? null });
    else if (type === 'event') quick.openEvent({ ...base, title, description: notes, start_at: startAt ?? new Date().toISOString(), all_day: !time });
    else if (type === 'contract') quick.openContract({ ...base, partner: s?.counterparty ?? title, title, start_date: date || iso(today()), amount: amt ?? 0, document_id: item.document_id });
    else quick.openTransaction({ ...base, kind: type, amount: amt ?? undefined, counterparty: s?.counterparty ?? null, description: title, repeat,
      ...(futureDate ? { status: 'open' as const, booking_date: iso(today()), due_date: date } : { booking_date: date || undefined }), category_id: category?.id ?? null, document_id: item.document_id, source: 'inbox' });
    toast.info('Save the form, then tick “Done” here to clear this item.');
  }

  async function dismiss(handled = false) {
    const { error } = await supabase().from('inbox_items').update({ status: handled ? 'processed' : 'dismissed', created_record_type: handled ? type : null }).eq('id', item.id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('inbox_items');
  }

  const TypeIcon = TYPES.find((t) => t.value === type)!.icon;
  return (
    <Card className="p-4">
      <div className="mb-3 flex items-start gap-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-accent text-accent-foreground"><TypeIcon className="size-4" /></span>
        <div className="min-w-0 flex-1">
          <p className="whitespace-pre-wrap break-words text-sm">{item.raw_text ?? (item.document_id ? 'Uploaded document' : '')}</p>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>{fmtDate(item.created_at, 'd MMM, HH:mm')}</span>
            {item.document_id && <Link href={`/documents?open=${item.document_id}`} className="inline-flex items-center gap-1 hover:underline"><FileText className="size-3" />document</Link>}
            {s?.workspace_reason && <span>· workspace: {s.workspace_reason}</span>}
          </div>
        </div>
        <Confidence value={item.confidence} provider={item.provider} />
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Save as" htmlFor={`t-${item.id}`}>
          <Select id={`t-${item.id}`} value={type} onChange={(e) => setType(e.target.value as SuggestedRecord)}>{TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</Select>
        </Field>
        <WorkspaceSelect value={ws} onChange={setWs} id={`w-${item.id}`} />
        <Field label="Title" htmlFor={`ti-${item.id}`} className="sm:col-span-2"><Input id={`ti-${item.id}`} value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label={isMoney ? (recurring ? 'First deadline' : 'Deadline / date') : type === 'task' ? 'Deadline' : 'Date'} htmlFor={`d-${item.id}`}><Input id={`d-${item.id}`} type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          <Field label="Time" htmlFor={`tm-${item.id}`}><Input id={`tm-${item.id}`} type="time" value={time} onChange={(e) => setTime(e.target.value)} disabled={type !== 'task' && type !== 'event'} /></Field>
        </div>
        <Field label="Amount (EUR)" htmlFor={`a-${item.id}`}><Input id={`a-${item.id}`} inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={needsAmount ? 'required' : 'optional'} className={cn(needsAmount && !amt && 'border-warning')} /></Field>
      </div>
      {isMoney && <div className="mt-3"><RepeatFields idPrefix={`r-${item.id}`} value={repeat} onChange={setRepeat} firstDate={date || iso(today())} compact /></div>}
      {isMoney && !recurring && (futureDate
        ? <p className="mt-2 text-xs text-muted-foreground">Deadline in the future → saved as an open {type === 'income' ? 'receivable' : 'bill'} until you mark it paid.</p>
        : matches[0] && <div className="mt-3"><OpenMatchBanner match={matches[0]} onSettle={() => settle(matches[0])} busy={settling} /></div>)}
      {(category || (s?.actions?.length ?? 0) > 0) && (
        <p className="mt-3 text-xs text-muted-foreground">
          {category && <>Category: <strong className="font-medium text-foreground">{category.name}</strong>. </>}
          {s?.actions?.join(' · ')}
        </p>
      )}

      <div className="mt-4 flex flex-wrap gap-2">
        <Button size="sm" onClick={create} loading={busy}><Check />Create {TYPES.find((t) => t.value === type)!.label.toLowerCase()}{needsAmount && amt ? ` · ${fmtMoney(amt)}` : ''}</Button>
        <Button size="sm" variant="outline" onClick={editFirst}><Pencil />Edit first</Button>
        <Button size="sm" variant="ghost" className="ml-auto" onClick={() => dismiss(true)}><Check />Done</Button>
        <Button size="sm" variant="ghost" onClick={() => dismiss()}><X />Dismiss</Button>
      </div>
    </Card>
  );
}
