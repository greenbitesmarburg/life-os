'use client';
import * as React from 'react';
import { CheckCircle2, Download, FileText, Pencil, Receipt, Repeat, Search, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate } from '@/lib/data';
import { transactionsToCsv } from '@/lib/domain/csv';
import { fmtMoney } from '@/lib/domain/money';
import { daysUntil, fmtDate, iso, today } from '@/lib/domain/dates';
import type { Transaction } from '@/lib/types';
import { cn, colorVar, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Input, Select } from '@/components/ui/form';
import { Badge, Card, EmptyState, Skeleton } from '@/components/ui/misc';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import { useQuickAdd } from '@/components/shell/quick-add';
import { Attachments } from '@/components/documents/attachments';
import { UploadDialog } from '@/components/documents/upload-dialog';
import { Dialog, SheetContent } from '@/components/ui/dialog';

export function TxRow({ t, onEdit, onPaid, onDelete, onOpen, highlight }: { t: Transaction; onEdit: () => void; onPaid?: () => void; onDelete: () => void; onOpen: () => void; highlight?: boolean }) {
  const { categories, workspace, selected, accounts } = useApp();
  const cat = categories.find((c) => c.id === t.category_id);
  const ws = workspace(t.workspace_id);
  const due = t.due_date ?? t.booking_date;
  const overdue = t.status === 'open' && daysUntil(due) < 0;
  const sign = t.kind === 'income' ? 1 : t.kind === 'expense' ? -1 : 0;
  return (
    <li className={cn('flex items-center gap-3 border-b px-3 py-2.5 last:border-0 hover:bg-muted/40', highlight && 'bg-accent/50')}>
      <button onClick={onOpen} className="min-w-0 flex-1 text-left">
        <p className="truncate text-sm">{t.kind === 'transfer' ? `Transfer · ${accounts.find((a) => a.id === t.account_id)?.name ?? '?'} → ${accounts.find((a) => a.id === t.to_account_id)?.name ?? '?'}` : t.counterparty || t.description || 'Transaction'}</p>
        <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>{fmtDate(t.booking_date)}</span>
          {cat && <span>· {cat.name}</span>}
          {t.invoice_number && <span>· #{t.invoice_number}</span>}
          {t.recurring_id && <Repeat className="size-3" aria-label="Recurring" />}
          {t.source === 'ocr' && <FileText className="size-3" aria-label="From scanned document" />}
          {selected === 'all' && ws && <span className="inline-flex items-center gap-1">· <span className="size-1.5 rounded-full" style={{ background: colorVar(ws.color) }} />{ws.name}</span>}
        </p>
      </button>
      {t.status === 'open' && <Badge tone={overdue ? 'danger' : 'warn'}>{overdue ? 'overdue' : 'due'} {fmtDate(due, 'd MMM')}</Badge>}
      <span className={cn('w-28 shrink-0 text-right text-sm font-medium tabular-nums', sign > 0 && 'text-success')}>{sign ? fmtMoney(sign * t.amount, t.currency, { sign: true }) : fmtMoney(t.amount, t.currency)}</span>
      <Menu>
        <MenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label="Actions">⋯</Button></MenuTrigger>
        <MenuContent>
          {onPaid && t.status === 'open' && <MenuItem onSelect={onPaid}><CheckCircle2 />Mark as {t.kind === 'income' ? 'received' : 'paid'}</MenuItem>}
          <MenuItem onSelect={onEdit}><Pencil />Edit</MenuItem>
          <MenuItem destructive onSelect={onDelete}><Trash2 />Delete</MenuItem>
        </MenuContent>
      </Menu>
    </li>
  );
}

export function useTxActions() {
  const invalidate = useInvalidate();
  const { openTransaction } = useQuickAdd();
  return {
    edit: (t: Transaction) => openTransaction(t),
    async markPaid(t: Transaction) {
      const { error } = await supabase().from('transactions').update({ status: 'paid', paid_at: iso(today()) }).eq('id', t.id);
      if (error) return toast.error(errorMessage(error));
      void invalidate('transactions');
      toast.success(t.kind === 'income' ? 'Marked as received' : 'Marked as paid');
    },
    async remove(t: Transaction) {
      if (!confirm('Delete this transaction? This cannot be undone.')) return;
      const { error } = await supabase().from('transactions').delete().eq('id', t.id);
      if (error) return toast.error(errorMessage(error));
      void invalidate('transactions');
      toast.success('Deleted');
    },
  };
}

export function TransactionDetail({ tx, onClose }: { tx: Transaction | null; onClose: () => void }) {
  const actions = useTxActions();
  const { categories, accounts } = useApp();
  const invalidate = useInvalidate();
  const [receiptFor, setReceiptFor] = React.useState<Transaction | null>(null);
  return (
    <>
    <Dialog open={Boolean(tx)} onOpenChange={(o) => !o && onClose()}>
      <SheetContent title={tx ? tx.counterparty || tx.description || 'Transaction' : ''} description={tx ? `${tx.kind} · ${tx.status === 'paid' ? 'paid' : 'open'}` : undefined}>
        {tx && (
          <div className="grid gap-5">
            <p className="text-3xl font-semibold tabular-nums">{fmtMoney(tx.amount, tx.currency)}</p>
            <div className="flex flex-wrap gap-2">
              {tx.status === 'open' && <Button size="sm" onClick={() => { void actions.markPaid(tx); onClose(); }}><CheckCircle2 />Mark {tx.kind === 'income' ? 'received' : 'paid'}</Button>}
              {tx.status === 'open' && <Button size="sm" variant="outline" onClick={() => setReceiptFor(tx)}><Receipt />Add receipt &amp; mark {tx.kind === 'income' ? 'received' : 'paid'}</Button>}
              <Button size="sm" variant="outline" onClick={() => { onClose(); actions.edit(tx); }}><Pencil />Edit</Button>
              <Button size="sm" variant="ghost" className="ml-auto text-destructive" onClick={() => { void actions.remove(tx); onClose(); }}><Trash2 />Delete</Button>
            </div>
            <dl className="grid grid-cols-2 gap-3 text-sm">
              {[
                ['Date', fmtDate(tx.booking_date)], ['Due', fmtDate(tx.due_date)], ['Paid', fmtDate(tx.paid_at)],
                ['Category', categories.find((c) => c.id === tx.category_id)?.name ?? '—'], ['Account', accounts.find((a) => a.id === tx.account_id)?.name ?? '—'],
                ['Invoice no.', tx.invoice_number ?? '—'], ['Net', fmtMoney(tx.net_amount, tx.currency)], ['VAT', tx.vat_amount != null ? `${fmtMoney(tx.vat_amount, tx.currency)}${tx.vat_rate != null ? ` (${tx.vat_rate}%)` : ''}` : '—'],
                ['Method', tx.payment_method?.replace('_', ' ') ?? '—'], ['Source', tx.source],
              ].map(([k, v]) => <div key={k}><dt className="text-xs text-muted-foreground">{k}</dt><dd>{v}</dd></div>)}
            </dl>
            {tx.description && <p className="whitespace-pre-wrap rounded-lg bg-muted/60 p-3 text-sm">{tx.description}</p>}
            <Attachments target={{ transaction_id: tx.id }} workspaceId={tx.workspace_id} />
          </div>
        )}
      </SheetContent>
    </Dialog>
    {/* uploading a payment receipt attaches it and settles the bill → finance + dashboard update via invalidation */}
    {receiptFor && <UploadDialog open onOpenChange={(o) => !o && setReceiptFor(null)} workspaceId={receiptFor.workspace_id} linkTo={{ transaction_id: receiptFor.id }}
      onUploaded={async (ids) => {
        const t = receiptFor; setReceiptFor(null);
        if (!t || !ids.length) return;
        const { error } = await supabase().from('transactions').update({ status: 'paid', paid_at: iso(today()) }).eq('id', t.id);
        if (error) return toast.error(errorMessage(error));
        void invalidate('transactions', 'document_links');
        toast.success(t.kind === 'income' ? 'Receipt attached · marked as received' : 'Receipt attached · bill marked as paid');
        onClose();
      }} />}
    </>
  );
}

export function TransactionsTab({ txs, openId, onOpen }: { txs: Transaction[] | undefined; openId: string | null; onOpen: (id: string | null) => void }) {
  const { categories, accounts, workspace } = useApp();
  const actions = useTxActions();
  const [q, setQ] = React.useState('');
  const [kind, setKind] = React.useState('');
  const [status, setStatus] = React.useState('');
  const [cat, setCat] = React.useState('');
  const [month, setMonth] = React.useState('');
  const [recurring, setRecurring] = React.useState('');
  const [limit, setLimit] = React.useState(100);
  if (!txs) return <Skeleton className="h-96" />;
  const months = [...new Set(txs.map((t) => t.booking_date.slice(0, 7)))].sort().reverse();
  const list = txs.filter((t) =>
    (!kind || t.kind === kind) && (!status || t.status === status) && (!cat || t.category_id === cat) && (!month || t.booking_date.startsWith(month)) &&
    (!recurring || (recurring === 'yes' ? t.recurring_id : !t.recurring_id)) &&
    (!q || `${t.counterparty ?? ''} ${t.description ?? ''} ${t.invoice_number ?? ''}`.toLowerCase().includes(q.toLowerCase())),
  );
  const sum = list.reduce((s, t) => s + (t.kind === 'income' ? t.amount : t.kind === 'expense' ? -t.amount : 0), 0);
  const open = txs.find((t) => t.id === openId) ?? null;

  function exportCsv() {
    const csv = transactionsToCsv(list, {
      category: (id) => categories.find((c) => c.id === id)?.name ?? '',
      account: (id) => accounts.find((a) => a.id === id)?.name ?? '',
      workspace: (id) => workspace(id)?.name ?? '',
    });
    const url = URL.createObjectURL(new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url; a.download = `transactions-${iso(today())}.csv`; a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <div className="relative min-w-40 flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search" className="pl-9" aria-label="Search transactions" />
        </div>
        <Select value={kind} onChange={(e) => setKind(e.target.value)} className="w-auto" aria-label="Type"><option value="">All types</option><option value="expense">Expenses</option><option value="income">Income</option><option value="transfer">Transfers</option></Select>
        <Select value={status} onChange={(e) => setStatus(e.target.value)} className="w-auto" aria-label="Status"><option value="">Paid & open</option><option value="paid">Paid</option><option value="open">Open</option></Select>
        <Select value={recurring} onChange={(e) => setRecurring(e.target.value)} className="w-auto" aria-label="Recurring"><option value="">Recurring & irregular</option><option value="yes">Recurring only</option><option value="no">Irregular only</option></Select>
        <Select value={month} onChange={(e) => setMonth(e.target.value)} className="w-auto" aria-label="Month"><option value="">All months</option>{months.map((m) => <option key={m} value={m}>{fmtDate(m + '-01', 'MMMM yyyy')}</option>)}</Select>
        <Select value={cat} onChange={(e) => setCat(e.target.value)} className="w-auto max-w-48" aria-label="Category"><option value="">All categories</option>{categories.filter((c) => c.scope === 'finance').map((c) => <option key={c.id} value={c.id}>{c.name}{workspace(c.workspace_id) ? ` (${workspace(c.workspace_id)!.name})` : ''}</option>)}</Select>
        <Button variant="outline" size="sm" onClick={exportCsv} disabled={!list.length}><Download />CSV</Button>
      </div>
      {txs.length === 0 ? (
        <EmptyState title="No transactions yet" body="Add one with the + button, scan an invoice, or import a bank CSV." />
      ) : (
        <Card className="overflow-hidden">
          <div className="flex justify-between border-b bg-muted/40 px-3 py-2 text-xs text-muted-foreground"><span>{list.length} transactions</span><span className="tabular-nums">Net {fmtMoney(sum, 'EUR', { sign: true })}</span></div>
          <ul>{list.slice(0, limit).map((t) => <TxRow key={t.id} t={t} highlight={t.id === openId} onOpen={() => onOpen(t.id)} onEdit={() => actions.edit(t)} onPaid={() => actions.markPaid(t)} onDelete={() => actions.remove(t)} />)}</ul>
          {list.length > limit && <div className="border-t p-2 text-center"><Button variant="ghost" size="sm" onClick={() => setLimit((l) => l + 200)}>Show more ({list.length - limit})</Button></div>}
        </Card>
      )}
      <TransactionDetail tx={open} onClose={() => onOpen(null)} />
    </div>
  );
}
