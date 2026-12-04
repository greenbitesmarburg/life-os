import { addMonths } from 'date-fns';
import type { BillingFrequency, Contract } from '../types';
import { addPeriod, d, daysUntil, iso, subtractPeriod, today } from './dates';

/** How many payments per month a frequency represents. */
export const MONTHLY_FACTOR: Record<BillingFrequency, number> = {
  one_time: 0,
  weekly: 52 / 12,
  monthly: 1,
  quarterly: 1 / 3,
  half_yearly: 1 / 6,
  yearly: 1 / 12,
};

export function monthlyCost(amount: number, freq: BillingFrequency): number {
  return Math.round(amount * MONTHLY_FACTOR[freq] * 100) / 100;
}
export function yearlyCost(amount: number, freq: BillingFrequency): number {
  return Math.round(amount * MONTHLY_FACTOR[freq] * 12 * 100) / 100;
}

export type DeadlineState = 'ok' | 'soon' | 'urgent' | 'missed' | 'none' | 'done';

export interface ContractSchedule {
  /** End of the current (or fixed) term — when the contract would end if cancelled in time. */
  termEnd: string | null;
  /** Last day a cancellation must reach the partner to end the contract at termEnd. */
  cancellationDeadline: string | null;
  /** Earliest possible end date if cancelled today. */
  earliestEnd: string | null;
  /** Next date the contract renews automatically (only for auto-renewing contracts). */
  renewsOn: string | null;
  /** Days left until the cancellation deadline (negative when missed). */
  daysToDeadline: number | null;
  state: DeadlineState;
  /** Human readable explanation. */
  label: string;
  monthly: number;
  yearly: number;
}

type ContractInput = Pick<
  Contract,
  | 'start_date' | 'initial_term_months' | 'end_date' | 'auto_renew' | 'renewal_term_months'
  | 'notice_period_value' | 'notice_period_unit' | 'notice_anytime' | 'status'
  | 'billing_frequency' | 'amount' | 'remind_days_before'
>;

/**
 * Computes term end, cancellation deadline (separate from expiry) and renewal dates.
 *
 * - Fixed term without auto-renewal: the contract simply expires at its end date, no cancellation needed.
 * - Auto-renewing: the term rolls forward by `renewal_term_months` until the next deadline that can still be met.
 * - `notice_anytime`: after the initial term it can be cancelled at any time with the notice period
 *   (e.g. German consumer contracts since 03/2022: monthly with one month's notice).
 * - Open-ended (no term, no end date): cancellable at any time with notice.
 */
export function contractSchedule(c: ContractInput, now: Date = today()): ContractSchedule {
  const monthly = monthlyCost(Number(c.amount), c.billing_frequency);
  const yearly = yearlyCost(Number(c.amount), c.billing_frequency);
  const base = { monthly, yearly };
  const notice = (date: Date) => subtractPeriod(date, c.notice_period_value, c.notice_period_unit);
  const reminder = c.remind_days_before;

  if (c.status === 'cancelled' || c.status === 'expired') {
    const end = c.end_date ?? null;
    return { ...base, termEnd: end, cancellationDeadline: null, earliestEnd: null, renewsOn: null, daysToDeadline: null, state: 'done', label: c.status === 'cancelled' ? 'Cancelled' : 'Expired' };
  }

  const start = d(c.start_date);
  const initialEnd = c.end_date ? d(c.end_date) : c.initial_term_months ? addMonths(start, c.initial_term_months) : null;

  // Open-ended or past the minimum term with "cancel anytime" → deadline is effectively today.
  if (!initialEnd || (c.notice_anytime && c.auto_renew && initialEnd <= now)) {
    const earliest = addPeriod(now, c.notice_period_value, c.notice_period_unit);
    return {
      ...base,
      termEnd: null,
      cancellationDeadline: null,
      earliestEnd: iso(earliest),
      renewsOn: null,
      daysToDeadline: null,
      state: c.status === 'cancellation_sent' ? 'done' : 'none',
      label: c.notice_period_value > 0 ? `Cancellable any time · ends ${c.notice_period_value} ${c.notice_period_unit} after notice` : 'Cancellable any time',
    };
  }

  if (!c.auto_renew) {
    // Fixed term: it ends by itself, so there is no cancellation deadline to watch.
    const left = daysUntil(initialEnd, now);
    return {
      ...base,
      termEnd: iso(initialEnd),
      cancellationDeadline: null,
      earliestEnd: iso(initialEnd),
      renewsOn: null,
      daysToDeadline: null,
      state: left < 0 ? 'done' : 'none',
      label: left < 0 ? 'Term ended' : `Expires on its own on ${iso(initialEnd)}`,
    };
  }

  // Auto-renewing: roll the term forward until its deadline is today or later.
  let termEnd = initialEnd;
  let guard = 0;
  while (notice(termEnd) < now && guard++ < 600) termEnd = addMonths(termEnd, c.renewal_term_months);
  const deadline = notice(termEnd);
  const left = daysUntil(deadline, now);

  let state: DeadlineState = 'ok';
  if (c.status === 'cancellation_sent') state = 'done';
  else if (left <= 7) state = 'urgent';
  else if (left <= reminder) state = 'soon';

  return {
    ...base,
    termEnd: iso(termEnd),
    cancellationDeadline: iso(deadline),
    earliestEnd: iso(termEnd),
    renewsOn: iso(termEnd),
    daysToDeadline: left,
    state,
    label:
      c.status === 'cancellation_sent'
        ? `Cancellation sent · ends ${iso(termEnd)}`
        : `Cancel by ${iso(deadline)} to end on ${iso(termEnd)}, otherwise renews for ${c.renewal_term_months} months`,
  };
}

export const FREQUENCY_LABEL: Record<BillingFrequency, string> = {
  one_time: 'One-time',
  weekly: 'Weekly',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  half_yearly: 'Every 6 months',
  yearly: 'Yearly',
};
