'use client';
import * as React from 'react';
import { toast } from 'sonner';
import { addDays } from 'date-fns';
import { CalendarClock } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate } from '@/lib/data';
import type { BillingFrequency, Contract, ContractStatus } from '@/lib/types';
import { errorMessage } from '@/lib/utils';
import { contractSchedule, FREQUENCY_LABEL } from '@/lib/domain/contracts';
import { fmtDate, iso, today } from '@/lib/domain/dates';
import { fmtMoney, parseAmount } from '@/lib/domain/money';
import { linkDocument } from '@/lib/actions';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Checkbox, Switch } from '@/components/ui/misc';
import { DialogFooter } from '@/components/ui/dialog';
import { AccountSelect, CategorySelect, MoneyInput, WorkspaceSelect } from './common';

export const CONTRACT_STATUS: { value: ContractStatus; label: string }[] = [
  { value: 'active', label: 'Active' }, { value: 'cancellation_planned', label: 'Plan to cancel' },
  { value: 'cancellation_sent', label: 'Cancellation sent' }, { value: 'cancelled', label: 'Cancelled (confirmed)' }, { value: 'expired', label: 'Expired' },
];

export function ContractForm({ initial, onDone }: { initial?: Partial<Contract> & { document_id?: string | null }; onDone: (c: Contract) => void }) {
  const { defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const editing = Boolean(initial?.id);
  const [ws, setWs] = React.useState(initial?.workspace_id ?? defaultWorkspaceId);
  const [partner, setPartner] = React.useState(initial?.partner ?? '');
  const [title, setTitle] = React.useState(initial?.title ?? '');
  const [number, setNumber] = React.useState(initial?.contract_number ?? '');
  const [isSub, setIsSub] = React.useState(initial?.is_subscription ?? false);
  const [start, setStart] = React.useState(initial?.start_date ?? iso(today()));
  const [term, setTerm] = React.useState(initial?.initial_term_months != null ? String(initial.initial_term_months) : '12');
  const [end, setEnd] = React.useState(initial?.end_date ?? '');
  const [autoRenew, setAutoRenew] = React.useState(initial?.auto_renew ?? true);
  const [renewal, setRenewal] = React.useState(String(initial?.renewal_term_months ?? 12));
  const [noticeV, setNoticeV] = React.useState(String(initial?.notice_period_value ?? 1));
  const [noticeU, setNoticeU] = React.useState<'days' | 'weeks' | 'months'>(initial?.notice_period_unit ?? 'months');
  const [anytime, setAnytime] = React.useState(initial?.notice_anytime ?? false);
  const [freq, setFreq] = React.useState<BillingFrequency>(initial?.billing_frequency ?? 'monthly');
  const [amount, setAmount] = React.useState(initial?.amount != null ? String(initial.amount).replace('.', ',') : '');
  const [account, setAccount] = React.useState<string | null>(initial?.account_id ?? null);
  const [category, setCategory] = React.useState<string | null>(initial?.category_id ?? null);
  const [remind, setRemind] = React.useState(String(initial?.remind_days_before ?? 30));
  const [status, setStatus] = React.useState<ContractStatus>(initial?.status ?? 'active');
  const [notes, setNotes] = React.useState(initial?.notes ?? '');
  const [createPayments, setCreatePayments] = React.useState(!editing);
  const [busy, setBusy] = React.useState(false);

  const preview = React.useMemo(() => contractSchedule({
    start_date: start || iso(today()), initial_term_months: term ? Number(term) : null, end_date: end || null, auto_renew: autoRenew,
    renewal_term_months: Number(renewal) || 12, notice_period_value: Number(noticeV) || 0, notice_period_unit: noticeU, notice_anytime: anytime,
    status, billing_frequency: freq, amount: parseAmount(amount) ?? 0, remind_days_before: Number(remind) || 0,
  }), [start, term, end, autoRenew, renewal, noticeV, noticeU, anytime, status, freq, amount, remind]);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const amt = parseAmount(amount) ?? 0;
    if (end && end < start) return toast.error('The end date must be after the start date.');
    setBusy(true);
    try {
      const db = supabase();
      const row = {
        workspace_id: ws, partner: partner.trim(), title: title.trim() || partner.trim(), contract_number: number.trim() || null, is_subscription: isSub,
        start_date: start, initial_term_months: term ? Number(term) : null, end_date: end || null, auto_renew: autoRenew,
        renewal_term_months: Number(renewal) || 12, notice_period_value: Number(noticeV) || 0, notice_period_unit: noticeU, notice_anytime: anytime,
        billing_frequency: freq, amount: amt, account_id: account, category_id: category, remind_days_before: Number(remind) || 0, status, notes: notes.trim() || null,
        cancellation_sent_at: status === 'cancellation_sent' && initial?.status !== 'cancellation_sent' ? iso(today()) : initial?.cancellation_sent_at ?? null,
        cancellation_confirmed_at: status === 'cancelled' && initial?.status !== 'cancelled' ? iso(today()) : initial?.cancellation_confirmed_at ?? null,
      };
      const q = editing ? db.from('contracts').update(row).eq('id', initial!.id!) : db.from('contracts').insert(row);
      const { data, error } = await q.select().single();
      if (error) throw error;
      if (createPayments && !editing && amt > 0 && freq !== 'one_time') {
        const { error: re } = await db.from('recurring_transactions').insert({
          workspace_id: ws, contract_id: data.id, kind: 'expense', counterparty: row.partner, description: row.title, amount: amt, frequency: freq,
          start_date: start, end_date: end || null, account_id: account, payment_method: 'direct_debit', auto_paid: true,
          // only book payments from today on — past ones are usually already in your bank import
          generated_until: start < iso(today()) ? iso(addDays(today(), -1)) : null,
        });
        if (re) toast.error('Contract saved, but the recurring payment could not be created: ' + errorMessage(re));
      }
      if (initial?.document_id) await linkDocument(initial.document_id, { contract_id: data.id });
      void invalidate('contracts', 'recurring_transactions', 'document_links');
      toast.success(editing ? 'Contract saved' : 'Contract added');
      onDone(data as Contract);
    } catch (err) {
      toast.error(errorMessage(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="grid gap-4">
      <div className="grid grid-cols-2 gap-3">
        <Field label="Partner / provider" htmlFor="c-partner"><Input id="c-partner" autoFocus required value={partner} onChange={(e) => setPartner(e.target.value)} placeholder="e.g. Telekom" /></Field>
        <Field label="Contract" htmlFor="c-title"><Input id="c-title" value={title} onChange={(e) => setTitle(e.target.value)} placeholder="e.g. Mobile plan" /></Field>
        <WorkspaceSelect value={ws} onChange={setWs} id="c-ws" />
        <CategorySelect workspaceId={ws} scope="contract" value={category} onChange={setCategory} id="c-cat" />
        <Field label="Amount" htmlFor="c-amt"><MoneyInput id="c-amt" value={amount} onChange={setAmount} /></Field>
        <Field label="Billed" htmlFor="c-freq">
          <Select id="c-freq" value={freq} onChange={(e) => setFreq(e.target.value as BillingFrequency)}>
            {(Object.keys(FREQUENCY_LABEL) as BillingFrequency[]).map((f) => <option key={f} value={f}>{FREQUENCY_LABEL[f]}</option>)}
          </Select>
        </Field>
        <Field label="Start date" htmlFor="c-start"><Input id="c-start" type="date" required value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        <Field label="Minimum term (months)" htmlFor="c-term" hint="Leave empty if open-ended"><Input id="c-term" type="number" min={1} max={600} value={term} onChange={(e) => setTerm(e.target.value)} /></Field>
        <Field label="Fixed end date (optional)" htmlFor="c-end"><Input id="c-end" type="date" min={start} value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
        <Field label="Contract number" htmlFor="c-no"><Input id="c-no" value={number} onChange={(e) => setNumber(e.target.value)} /></Field>
      </div>

      <div className="grid gap-3 rounded-lg border p-3">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          <label className="flex items-center gap-2 text-sm"><Switch checked={autoRenew} onCheckedChange={setAutoRenew} />Renews automatically</label>
          <label className="flex items-center gap-2 text-sm"><Switch checked={isSub} onCheckedChange={setIsSub} />Subscription</label>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <Field label="Notice period" htmlFor="c-nv"><Input id="c-nv" type="number" min={0} max={365} value={noticeV} onChange={(e) => setNoticeV(e.target.value)} /></Field>
          <Field label="Unit" htmlFor="c-nu">
            <Select id="c-nu" value={noticeU} onChange={(e) => setNoticeU(e.target.value as 'days' | 'weeks' | 'months')}>
              <option value="days">days</option><option value="weeks">weeks</option><option value="months">months</option>
            </Select>
          </Field>
          {autoRenew && <Field label="Renews for (months)" htmlFor="c-ren"><Input id="c-ren" type="number" min={1} max={120} value={renewal} onChange={(e) => setRenewal(e.target.value)} /></Field>}
        </div>
        {autoRenew && <label className="flex items-start gap-2 text-sm"><Checkbox className="mt-0.5" checked={anytime} onCheckedChange={(v) => setAnytime(v === true)} /><span>After the minimum term it can be cancelled any time with the notice period <span className="text-muted-foreground">(e.g. German consumer contracts since March 2022)</span></span></label>}
      </div>

      <div className="flex items-start gap-3 rounded-lg bg-accent px-3 py-2.5 text-sm text-accent-foreground" aria-live="polite">
        <CalendarClock className="mt-0.5 size-4 shrink-0" />
        <div>
          <p className="font-medium">{preview.cancellationDeadline ? `Cancellation deadline: ${fmtDate(preview.cancellationDeadline)}` : preview.label}</p>
          {preview.cancellationDeadline && <p className="opacity-80">Ends {fmtDate(preview.termEnd)} if cancelled in time, otherwise renews.</p>}
          {preview.monthly > 0 && <p className="opacity-80">{fmtMoney(preview.monthly)} / month · {fmtMoney(preview.yearly)} / year</p>}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <Field label="Remind me (days before deadline)" htmlFor="c-rem"><Input id="c-rem" type="number" min={0} max={365} value={remind} onChange={(e) => setRemind(e.target.value)} /></Field>
        <Field label="Status" htmlFor="c-status">
          <Select id="c-status" value={status} onChange={(e) => setStatus(e.target.value as ContractStatus)}>
            {CONTRACT_STATUS.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}
          </Select>
        </Field>
        <AccountSelect workspaceId={ws} value={account} onChange={setAccount} id="c-acc" label="Paid from" />
      </div>
      <Field label="Notes" htmlFor="c-notes"><Textarea id="c-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
      {!editing && freq !== 'one_time' && (
        <label className="flex items-start gap-2 text-sm"><Checkbox className="mt-0.5" checked={createPayments} onCheckedChange={(v) => setCreatePayments(v === true)} /><span>Book the {FREQUENCY_LABEL[freq].toLowerCase()} payment in Finance automatically</span></label>
      )}
      <DialogFooter className="mt-0"><Button type="submit" loading={busy}>{editing ? 'Save changes' : 'Add contract'}</Button></DialogFooter>
    </form>
  );
}
