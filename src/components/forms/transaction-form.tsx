'use client';
import * as React from 'react';
import { toast } from 'sonner';
import { AlertTriangle } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate } from '@/lib/data';
import type { PaymentMethod, Transaction, TxKind, TxStatus } from '@/lib/types';
import { errorMessage } from '@/lib/utils';
import { fmtMoney, parseAmount, round2 } from '@/lib/domain/money';
import { findDuplicates } from '@/lib/domain/finance';
import { iso, today, fmtDate } from '@/lib/domain/dates';
import { linkDocument } from '@/lib/actions';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Checkbox } from '@/components/ui/misc';
import { DialogFooter } from '@/components/ui/dialog';
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AccountSelect, CategorySelect, MoneyInput, WorkspaceSelect } from './common';
import { OpenMatchBanner, RepeatFields, useOpenMatches } from './repeat-fields';
import { createSeries, ONE_TIME, settleWithReceipt, type RepeatChoice } from '@/lib/finance-actions';

export const PAYMENT_METHODS: { value: PaymentMethod; label: string }[] = [
  { value: 'bank_transfer', label: 'Bank transfer' }, { value: 'direct_debit', label: 'Direct debit' }, { value: 'card', label: 'Card' },
  { value: 'cash', label: 'Cash' }, { value: 'paypal', label: 'PayPal' }, { value: 'other', label: 'Other' },
];

export type TxDraft = Partial<Transaction> & { document_id?: string | null; field_confidence?: Record<string, number>; repeat?: RepeatChoice };

export function TransactionForm({ initial, onDone }: { initial?: TxDraft; onDone: (t: Transaction | null) => void }) {
  const { defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const editing = Boolean(initial?.id);
  const conf = initial?.field_confidence ?? {};
  const [ws, setWs] = React.useState(initial?.workspace_id ?? defaultWorkspaceId);
  const [kind, setKind] = React.useState<TxKind>(initial?.kind ?? 'expense');
  const [status, setStatus] = React.useState<TxStatus>(initial?.status ?? 'paid');
  const [amount, setAmount] = React.useState(initial?.amount != null ? String(initial.amount).replace('.', ',') : '');
  const [net, setNet] = React.useState(initial?.net_amount != null ? String(initial.net_amount).replace('.', ',') : '');
  const [vat, setVat] = React.useState(initial?.vat_amount != null ? String(initial.vat_amount).replace('.', ',') : '');
  const [vatRate, setVatRate] = React.useState(initial?.vat_rate != null ? String(initial.vat_rate) : '');
  const [date, setDate] = React.useState(initial?.booking_date ?? iso(today()));
  const [due, setDue] = React.useState(initial?.due_date ?? '');
  const [counterparty, setCounterparty] = React.useState(initial?.counterparty ?? '');
  const [description, setDescription] = React.useState(initial?.description ?? '');
  const [invoice, setInvoice] = React.useState(initial?.invoice_number ?? '');
  const [category, setCategory] = React.useState<string | null>(initial?.category_id ?? null);
  const [account, setAccount] = React.useState<string | null>(initial?.account_id ?? null);
  const [toAccount, setToAccount] = React.useState<string | null>(initial?.to_account_id ?? null);
  const [method, setMethod] = React.useState<PaymentMethod | ''>(initial?.payment_method ?? '');
  const [repeat, setRepeat] = React.useState<RepeatChoice>(initial?.repeat ?? ONE_TIME);
  const recurring = repeat.frequency !== 'none' && !editing && kind !== 'transfer';
  const firstDue = due || date; // a series runs on its deadline (e.g. rent due on the 1st)
  const [settling, setSettling] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [dupes, setDupes] = React.useState<Transaction[]>([]);
  const [dupesAck, setDupesAck] = React.useState(false);
  const { accountsFor } = useApp();
  // a paid payment/receipt with the same amount as an open bill most likely settles that bill
  const matches = useOpenMatches({ workspace_id: ws, kind, amount: parseAmount(amount), counterparty, text: description, enabled: !editing && kind !== 'transfer' && status === 'paid' && !recurring });

  async function settle(match: Transaction) {
    setSettling(true);
    try {
      await settleWithReceipt(match, initial?.document_id, date);
      void invalidate('transactions', 'document_links');
      toast.success(match.kind === 'income' ? 'Marked as received' : 'Bill marked as paid');
      onDone({ ...match, status: 'paid' });
    } catch (err) { toast.error(errorMessage(err)); } finally { setSettling(false); }
  }

  React.useEffect(() => {
    if (!initial?.account_id) setAccount(accountsFor(ws)[0]?.id ?? null);
    if (ws !== initial?.workspace_id) setCategory(null);
  }, [ws]); // eslint-disable-line react-hooks/exhaustive-deps

  // live duplicate check against the same workspace
  React.useEffect(() => {
    const gross = parseAmount(amount);
    if (editing || !gross || kind === 'transfer') { setDupes([]); return; }
    const t = setTimeout(async () => {
      const cp = counterparty.trim();
      if (!cp && !invoice.trim()) return setDupes([]);
      let q = supabase().from('transactions').select('*').eq('workspace_id', ws).eq('kind', kind).limit(20);
      q = invoice.trim() ? q.or(`invoice_number.ilike.${invoice.trim().replace(/[,()]/g, '')},counterparty.ilike.${cp.replace(/[,()%]/g, '') || '-'}`) : q.ilike('counterparty', cp.replace(/[,()%]/g, ''));
      const { data } = await q;
      setDupes(findDuplicates({ amount: Math.abs(gross), booking_date: date, counterparty: cp || null, invoice_number: invoice.trim() || null, kind, workspace_id: ws }, (data ?? []) as Transaction[]));
      setDupesAck(false);
    }, 400);
    return () => clearTimeout(t);
  }, [amount, counterparty, invoice, date, ws, kind, editing]);

  function recalcFromRate(rateStr: string, grossStr = amount) {
    const g = parseAmount(grossStr); const r = parseAmount(rateStr);
    if (g != null && r != null) { const n = round2(g / (1 + r / 100)); setNet(String(n).replace('.', ',')); setVat(String(round2(g - n)).replace('.', ',')); }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const gross = parseAmount(amount);
    if (!gross || gross <= 0) return toast.error('Enter an amount greater than 0.');
    if (kind === 'transfer' && (!account || !toAccount || account === toAccount)) return toast.error('Choose two different accounts for a transfer.');
    if (dupes.length && !dupesAck) return toast.warning('This looks like a duplicate. Tick “Save anyway” if it is a separate transaction.');
    const n = parseAmount(net); const v = parseAmount(vat);
    if (n != null && v != null && Math.abs(n + v - gross) > 0.02) return toast.error(`Net + VAT (${fmtMoney(n + v)}) does not match the total (${fmtMoney(gross)}).`);
    setBusy(true);
    try {
      const db = supabase();
      let recurringId: string | null = initial?.recurring_id ?? null;
      if (recurring) {
        if (repeat.end.mode === 'date' && !repeat.end.date) throw new Error('Choose when the recurring payment ends.');
        recurringId = await createSeries({
          workspace_id: ws, kind: kind as Exclude<TxKind, 'transfer'>, amount: gross, counterparty: counterparty.trim() || description.trim() || 'Recurring', description: description.trim() || null,
          category_id: category, account_id: account, payment_method: method || null, contract_id: initial?.contract_id ?? null,
          firstDate: firstDue, open: status === 'open', repeat,
        });
      }
      const row = {
        workspace_id: ws, kind, status: kind === 'transfer' ? 'paid' : status, amount: gross, net_amount: n, vat_amount: v, vat_rate: parseAmount(vatRate),
        booking_date: date, due_date: status === 'open' || recurring ? firstDue : due || null, counterparty: counterparty.trim() || null, description: description.trim() || null,
        invoice_number: invoice.trim() || null, category_id: kind === 'transfer' ? null : category, account_id: account, to_account_id: kind === 'transfer' ? toAccount : null,
        payment_method: method || null, recurring_id: recurringId, contract_id: initial?.contract_id ?? null,
        ...(editing ? {} : { source: initial?.source ?? 'manual' }),
      };
      const q = editing ? db.from('transactions').update(row).eq('id', initial!.id!) : db.from('transactions').insert(row);
      const { data, error } = await q.select().single();
      if (error) throw error;
      if (initial?.document_id) await linkDocument(initial.document_id, { transaction_id: data.id });
      void invalidate('transactions', 'recurring_transactions', 'document_links');
      toast.success(editing ? 'Saved' : recurring ? 'Recurring payment set up' : kind === 'transfer' ? 'Transfer recorded' : status === 'open' ? (kind === 'income' ? 'Receivable added' : 'Bill added to payables') : 'Transaction saved');
      onDone(data as Transaction);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  const low = (k: string) => (conf[k] != null && conf[k] < 0.6 ? 'border-warning ring-1 ring-warning/40' : undefined);

  return (
    <form onSubmit={submit} className="grid gap-4">
      <Tabs value={kind} onValueChange={(v) => setKind(v as TxKind)}>
        <TabsList className="grid w-full grid-cols-3">
          <TabsTrigger value="expense">Expense</TabsTrigger>
          <TabsTrigger value="income">Income</TabsTrigger>
          <TabsTrigger value="transfer">Transfer</TabsTrigger>
        </TabsList>
      </Tabs>
      {!editing && kind !== 'transfer' && <RepeatFields idPrefix="x-rep" value={repeat} onChange={setRepeat} firstDate={firstDue} />}
      {matches[0] && <OpenMatchBanner match={matches[0]} onSettle={() => settle(matches[0])} busy={settling} />}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Total (gross)" htmlFor="x-amount"><MoneyInput id="x-amount" required autoFocus value={amount} onChange={(v) => { setAmount(v); if (vatRate) recalcFromRate(vatRate, v); }} className={low('gross_amount')} /></Field>
        {kind !== 'transfer' ? (
          <Field label="Status" htmlFor="x-status">
            <Select id="x-status" value={status} onChange={(e) => setStatus(e.target.value as TxStatus)}>
              <option value="paid">{kind === 'income' ? 'Received' : 'Paid'}</option>
              <option value="open">{kind === 'income' ? 'Open (receivable)' : 'Open (payable)'}</option>
            </Select>
          </Field>
        ) : <WorkspaceSelect value={ws} onChange={setWs} id="x-ws" />}
        <Field label={kind === 'transfer' ? 'Date' : 'Invoice / booking date'} htmlFor="x-date"><Input id="x-date" type="date" required value={date} onChange={(e) => setDate(e.target.value)} className={low('invoice_date')} /></Field>
        {kind !== 'transfer' && <Field label={recurring ? 'First deadline / due date' : status === 'open' ? 'Deadline / due date' : 'Deadline (optional)'} htmlFor="x-due"><Input id="x-due" type="date" required={status === 'open'} value={due} onChange={(e) => setDue(e.target.value)} className={low('due_date')} /></Field>}
        {kind !== 'transfer' && <WorkspaceSelect value={ws} onChange={setWs} id="x-ws" />}
        {kind !== 'transfer' && <Field label={kind === 'income' ? 'From (customer)' : 'To (supplier)'} htmlFor="x-cp"><Input id="x-cp" value={counterparty} onChange={(e) => setCounterparty(e.target.value)} className={low('supplier')} /></Field>}
        <AccountSelect workspaceId={ws} value={account} onChange={setAccount} id="x-acc" label={kind === 'transfer' ? 'From account' : 'Account'} />
        {kind === 'transfer' ? <AccountSelect workspaceId={ws} value={toAccount} onChange={setToAccount} id="x-to" label="To account" /> : <CategorySelect workspaceId={ws} scope="finance" financeKind={kind as 'income' | 'expense'} value={category} onChange={setCategory} id="x-cat" />}
        {kind !== 'transfer' && <>
          <Field label="Invoice number" htmlFor="x-inv"><Input id="x-inv" value={invoice} onChange={(e) => setInvoice(e.target.value)} className={low('invoice_number')} /></Field>
          <Field label="Payment method" htmlFor="x-pm">
            <Select id="x-pm" value={method} onChange={(e) => setMethod(e.target.value as PaymentMethod | '')}>
              <option value="">—</option>
              {PAYMENT_METHODS.map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}
            </Select>
          </Field>
        </>}
      </div>
      {kind !== 'transfer' && (
        <details className="rounded-lg border px-3 py-2" open={Boolean(net || vat)}>
          <summary className="cursor-pointer text-sm font-medium">VAT breakdown</summary>
          <div className="mt-3 grid grid-cols-3 gap-3">
            <Field label="VAT rate %" htmlFor="x-rate">
              <Select id="x-rate" value={vatRate} onChange={(e) => { setVatRate(e.target.value); if (e.target.value) recalcFromRate(e.target.value); else { setNet(''); setVat(''); } }}>
                <option value="">—</option>
                {['0', '7', '19', '20', '21'].includes(vatRate) || vatRate === '' ? null : <option value={vatRate}>{vatRate}</option>}
                <option value="0">0</option><option value="7">7</option><option value="19">19</option><option value="20">20</option><option value="21">21</option>
              </Select>
            </Field>
            <Field label="Net" htmlFor="x-net"><MoneyInput id="x-net" value={net} onChange={setNet} className={low('net_amount')} /></Field>
            <Field label="VAT" htmlFor="x-vat"><MoneyInput id="x-vat" value={vat} onChange={setVat} className={low('vat_amount')} /></Field>
          </div>
        </details>
      )}
      <Field label="Description" htmlFor="x-desc"><Textarea id="x-desc" rows={2} value={description} onChange={(e) => setDescription(e.target.value)} /></Field>
      {dupes.length > 0 && (
        <div className="rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm" role="alert">
          <p className="flex items-center gap-2 font-medium text-warning"><AlertTriangle className="size-4" />Possible duplicate</p>
          <ul className="mt-1 space-y-0.5 text-muted-foreground">
            {dupes.slice(0, 3).map((d) => <li key={d.id}>{fmtDate(d.booking_date)} · {d.counterparty} · {fmtMoney(d.amount, d.currency)}{d.invoice_number ? ` · #${d.invoice_number}` : ''}</li>)}
          </ul>
          <label className="mt-2 flex items-center gap-2"><Checkbox checked={dupesAck} onCheckedChange={(v) => setDupesAck(v === true)} />Save anyway — it is a separate transaction</label>
        </div>
      )}
      <DialogFooter className="mt-0">
        <Button type="submit" loading={busy}>{editing ? 'Save changes' : 'Save'}</Button>
      </DialogFooter>
    </form>
  );
}
