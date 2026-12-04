'use client';
import * as React from 'react';
import { CheckCircle2, Receipt } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import type { Transaction } from '@/lib/types';
import { FREQUENCY_LABEL } from '@/lib/domain/contracts';
import { fmtMoney } from '@/lib/domain/money';
import { fmtDate } from '@/lib/domain/dates';
import { findOpenMatches } from '@/lib/domain/finance';
import { seriesCount, seriesEndDate, type RepeatFrequency } from '@/lib/domain/recurrence';
import type { RepeatChoice } from '@/lib/finance-actions';
import { Field, Input, Select } from '@/components/ui/form';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

const FREQS: RepeatFrequency[] = ['monthly', 'weekly', 'quarterly', 'half_yearly', 'yearly'];

/** One-time vs recurring, and how a recurring series ends (never / on a date / after N payments). */
export function RepeatFields({ value, onChange, firstDate, idPrefix, compact }: {
  value: RepeatChoice; onChange: (v: RepeatChoice) => void; firstDate: string; idPrefix: string; compact?: boolean;
}) {
  const recurring = value.frequency !== 'none';
  const freq = recurring ? (value.frequency as RepeatFrequency) : 'monthly';
  const last = recurring && firstDate ? seriesEndDate(freq, firstDate, value.end) : null;
  const summary = !recurring ? null
    : !firstDate ? 'Set the first due date to start the series.'
    : value.end.mode === 'never' ? `${FREQUENCY_LABEL[freq]} from ${fmtDate(firstDate)} until you stop it.`
    : last && last < firstDate ? 'The end date is before the first payment.'
    : last ? `${seriesCount(freq, firstDate, last)} payments, ${fmtDate(firstDate)} – ${fmtDate(last)}.` : null;

  return (
    <div className={cn('grid gap-3 rounded-lg border px-3 py-3', compact && 'border-dashed')}>
      <div className="flex flex-wrap items-center gap-3">
        <div role="radiogroup" aria-label="Payment type" className="inline-flex rounded-lg bg-muted p-0.5 text-sm">
          {[{ v: false, l: 'One-time' }, { v: true, l: 'Recurring' }].map((o) => (
            <button key={o.l} type="button" role="radio" aria-checked={recurring === o.v}
              onClick={() => onChange(o.v ? { frequency: freq, end: value.end } : { frequency: 'none', end: value.end })}
              className={cn('rounded-md px-3 py-1 transition-colors', recurring === o.v ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground')}>
              {o.l}
            </button>
          ))}
        </div>
        {recurring && (
          <Select aria-label="How often" className="h-8 w-auto" value={freq} onChange={(e) => onChange({ ...value, frequency: e.target.value as RepeatFrequency })}>
            {FREQS.map((f) => <option key={f} value={f}>{FREQUENCY_LABEL[f]}</option>)}
          </Select>
        )}
      </div>
      {recurring && (
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label="Ends" htmlFor={`${idPrefix}-ends`}>
            <Select id={`${idPrefix}-ends`} value={value.end.mode} onChange={(e) => {
              const m = e.target.value;
              onChange({ ...value, end: m === 'date' ? { mode: 'date', date: '' } : m === 'count' ? { mode: 'count', count: 12 } : { mode: 'never' } });
            }}>
              <option value="never">Never (until I stop it)</option>
              <option value="date">On a date</option>
              <option value="count">After a number of payments</option>
            </Select>
          </Field>
          {value.end.mode === 'date' && (
            <Field label="Last payment on or before" htmlFor={`${idPrefix}-end`}>
              <Input id={`${idPrefix}-end`} type="date" required min={firstDate || undefined} value={value.end.date} onChange={(e) => onChange({ ...value, end: { mode: 'date', date: e.target.value } })} />
            </Field>
          )}
          {value.end.mode === 'count' && (
            <Field label="Number of payments" htmlFor={`${idPrefix}-count`}>
              <Input id={`${idPrefix}-count`} type="number" min={1} max={600} required value={value.end.count || ''} onChange={(e) => onChange({ ...value, end: { mode: 'count', count: Number(e.target.value) } })} />
            </Field>
          )}
        </div>
      )}
      {summary && <p className="text-xs text-muted-foreground">{summary} Each payment is booked on its due date{' '}— open bills appear in Payables a month ahead.</p>}
    </div>
  );
}

/** Looks up open bills/receivables with the same amount, so a receipt settles the bill instead of creating a duplicate. */
export function useOpenMatches(p: { workspace_id: string; kind: string; amount: number | null; counterparty?: string | null; text?: string | null; enabled: boolean }) {
  const [matches, setMatches] = React.useState<Transaction[]>([]);
  React.useEffect(() => {
    if (!p.enabled || !p.amount || p.amount <= 0 || (p.kind !== 'expense' && p.kind !== 'income')) { setMatches([]); return; }
    let live = true;
    const t = setTimeout(async () => {
      const { data } = await supabase().from('transactions').select('*').eq('workspace_id', p.workspace_id).eq('kind', p.kind).eq('status', 'open')
        .gte('amount', p.amount! - 0.01).lte('amount', p.amount! + 0.01).limit(20);
      if (live) setMatches(findOpenMatches({ amount: p.amount!, kind: p.kind, workspace_id: p.workspace_id, counterparty: p.counterparty, text: p.text }, (data ?? []) as Transaction[]));
    }, 300);
    return () => { live = false; clearTimeout(t); };
  }, [p.workspace_id, p.kind, p.amount, p.counterparty, p.text, p.enabled]);
  return matches;
}

export function OpenMatchBanner({ match, onSettle, busy }: { match: Transaction; onSettle: () => void; busy?: boolean }) {
  const income = match.kind === 'income';
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm" role="status">
      <Receipt className="size-4 shrink-0 text-primary" />
      <p className="min-w-0 flex-1">
        Is this the {income ? 'payment for the open receivable' : 'receipt for the open bill'}{' '}
        <strong className="font-medium">{match.counterparty || match.description || 'unnamed'} · {fmtMoney(match.amount, match.currency)}</strong>
        {match.due_date && <> (due {fmtDate(match.due_date)})</>}?
      </p>
      <Button type="button" size="sm" onClick={onSettle} loading={busy}><CheckCircle2 />Mark that one {income ? 'received' : 'paid'}</Button>
    </div>
  );
}
