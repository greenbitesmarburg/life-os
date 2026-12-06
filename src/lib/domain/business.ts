/**
 * Business: CRM, sales pipeline, KPI targets, consolidated reports and member roles — pure functions only.
 * Money is on a cash basis like the rest of Finance: a payment counts when it is paid (paid_at, else booking date).
 * Different currencies are never added up; reports group by currency.
 */
import { addMonths, differenceInCalendarDays, endOfMonth, format, startOfMonth, startOfQuarter, startOfYear } from 'date-fns';
import Papa from 'papaparse';
import type { Contact, Transaction } from '../types';
import { d, iso } from './dates';
import { round2 } from './money';

// ───────────────────────── types ─────────────────────────

export type Stage = 'lead' | 'qualified' | 'proposal' | 'negotiation' | 'won' | 'lost';
export interface Deal {
  id: string; workspace_id: string; contact_id: string | null; title: string; value: number; currency: string; stage: Stage;
  probability: number | null; expected_close: string | null; owner_id: string | null; source: string | null; lost_reason: string | null;
  notes: string | null; closed_at: string | null; position: number; created_at: string; updated_at: string;
}
export type ActivityKind = 'call' | 'email' | 'meeting' | 'note' | 'offer' | 'order';
export interface CrmActivity {
  id: string; workspace_id: string; contact_id: string | null; deal_id: string | null; kind: ActivityKind; summary: string;
  happened_at: string; task_id: string | null; created_by: string | null; created_at: string;
}
export type Metric = 'revenue' | 'expenses' | 'profit' | 'margin' | 'new_customers' | 'deals_won' | 'won_value' | 'pipeline_value' | 'win_rate';
export type Period = 'month' | 'quarter' | 'year';
export interface KpiTarget { id: string; workspace_id: string; metric: Metric; period: Period; period_start: string; target: number; created_at: string; updated_at: string }
export type BizContact = Contact & {
  company?: string | null; vat_id?: string | null; address?: string | null; website?: string | null; customer_number?: string | null;
  payment_terms_days?: number | null; tags?: string[];
};

// ───────────────────────── pipeline ─────────────────────────

export const STAGES: { value: Stage; label: string; probability: number }[] = [
  { value: 'lead', label: 'Lead', probability: 10 },
  { value: 'qualified', label: 'Qualified', probability: 25 },
  { value: 'proposal', label: 'Proposal', probability: 50 },
  { value: 'negotiation', label: 'Negotiation', probability: 75 },
  { value: 'won', label: 'Won', probability: 100 },
  { value: 'lost', label: 'Lost', probability: 0 },
];
export const OPEN_STAGES: Stage[] = ['lead', 'qualified', 'proposal', 'negotiation'];
export const stageLabel = (s: Stage) => STAGES.find((x) => x.value === s)!.label;
export const isOpen = (d: Pick<Deal, 'stage'>) => OPEN_STAGES.includes(d.stage);

export function probability(deal: Pick<Deal, 'stage' | 'probability'>): number {
  if (deal.stage === 'won') return 100;
  if (deal.stage === 'lost') return 0;
  return deal.probability ?? STAGES.find((s) => s.value === deal.stage)!.probability;
}
export const weighted = (deal: Pick<Deal, 'stage' | 'probability' | 'value'>) => round2((Number(deal.value) * probability(deal)) / 100);

export interface StageSummary { stage: Stage; count: number; value: number; weighted: number }
/** Count, value and probability-weighted value per stage (one currency). */
export function pipeline(deals: Deal[]): StageSummary[] {
  return STAGES.map((s) => {
    const list = deals.filter((x) => x.stage === s.value);
    return { stage: s.value, count: list.length, value: round2(list.reduce((a, x) => a + Number(x.value), 0)), weighted: round2(list.reduce((a, x) => a + weighted(x), 0)) };
  });
}

/** Open deals that need a nudge: past their expected close date, or no activity for `days`. */
export function attention(deals: Deal[], activities: CrmActivity[], now: Date, days = 14): { deal: Deal; reason: string }[] {
  const last = new Map<string, number>();
  for (const a of activities) if (a.deal_id) last.set(a.deal_id, Math.max(last.get(a.deal_id) ?? 0, new Date(a.happened_at).getTime()));
  const out: { deal: Deal; reason: string }[] = [];
  for (const x of deals) {
    if (!isOpen(x)) continue;
    if (x.expected_close && x.expected_close < iso(now)) { out.push({ deal: x, reason: `expected to close ${format(d(x.expected_close), 'd MMM')}` }); continue; }
    const touched = Math.max(last.get(x.id) ?? 0, new Date(x.updated_at).getTime());
    const idle = Math.floor((now.getTime() - touched) / 86_400_000);
    if (idle >= days) out.push({ deal: x, reason: `no activity for ${idle} days` });
  }
  return out;
}

// ───────────────────────── periods ─────────────────────────

export function periodStart(date: Date, period: Period): Date {
  return period === 'month' ? startOfMonth(date) : period === 'quarter' ? startOfQuarter(date) : startOfYear(date);
}
export function periodRange(start: string | Date, period: Period): { from: string; to: string } {
  const s = typeof start === 'string' ? d(start) : start;
  const months = period === 'month' ? 1 : period === 'quarter' ? 3 : 12;
  return { from: iso(s), to: iso(endOfMonth(addMonths(s, months - 1))) };
}
export function periodLabel(start: string | Date, period: Period): string {
  const s = typeof start === 'string' ? d(start) : start;
  return period === 'month' ? format(s, 'MMMM yyyy') : period === 'quarter' ? `Q${Math.floor(s.getMonth() / 3) + 1} ${s.getFullYear()}` : String(s.getFullYear());
}
/** How much of the period has passed (0–1), for "on track" judgements. */
export function elapsed(range: { from: string; to: string }, now: Date): number {
  const total = differenceInCalendarDays(d(range.to), d(range.from)) + 1;
  const done = differenceInCalendarDays(now, d(range.from)) + 1;
  return Math.min(1, Math.max(0, done / total));
}

// ───────────────────────── KPIs ─────────────────────────

export const METRICS: { value: Metric; label: string; kind: 'money' | 'count' | 'pct'; lowerIsBetter?: boolean; hint: string }[] = [
  { value: 'revenue', label: 'Revenue', kind: 'money', hint: 'paid income' },
  { value: 'expenses', label: 'Expenses', kind: 'money', lowerIsBetter: true, hint: 'paid expenses' },
  { value: 'profit', label: 'Profit', kind: 'money', hint: 'revenue − expenses' },
  { value: 'margin', label: 'Margin', kind: 'pct', hint: 'profit ÷ revenue' },
  { value: 'won_value', label: 'Deals won (value)', kind: 'money', hint: 'value of deals won' },
  { value: 'deals_won', label: 'Deals won', kind: 'count', hint: 'number of deals won' },
  { value: 'win_rate', label: 'Win rate', kind: 'pct', hint: 'won ÷ (won + lost)' },
  { value: 'new_customers', label: 'New customers', kind: 'count', hint: 'customers added' },
  { value: 'pipeline_value', label: 'Open pipeline', kind: 'money', hint: 'value of open deals now' },
];
export const metricInfo = (m: Metric) => METRICS.find((x) => x.value === m)!;

export type Kpis = Record<Metric, number | null>;
const paidDay = (t: Transaction) => t.paid_at ?? t.booking_date;

/** KPI values for one range (one currency: pass the workspace's currency). */
export function kpis(input: { transactions: Transaction[]; deals: Deal[]; contacts: Pick<BizContact, 'relation' | 'created_at'>[] }, range: { from: string; to: string }, currency = 'EUR'): Kpis {
  let revenue = 0, expenses = 0;
  for (const t of input.transactions) {
    if (t.kind === 'transfer' || t.status !== 'paid' || t.currency !== currency) continue;
    const day = paidDay(t);
    if (day < range.from || day > range.to) continue;
    if (t.kind === 'income') revenue += Number(t.amount); else expenses += Number(t.amount);
  }
  const inRange = (ts: string | null) => Boolean(ts) && ts!.slice(0, 10) >= range.from && ts!.slice(0, 10) <= range.to;
  const deals = input.deals.filter((x) => x.currency === currency);
  const won = deals.filter((x) => x.stage === 'won' && inRange(x.closed_at));
  const lost = deals.filter((x) => x.stage === 'lost' && inRange(x.closed_at));
  const profit = revenue - expenses;
  return {
    revenue: round2(revenue), expenses: round2(expenses), profit: round2(profit),
    margin: revenue > 0 ? round2((profit / revenue) * 100) : null,
    won_value: round2(won.reduce((a, x) => a + Number(x.value), 0)), deals_won: won.length,
    win_rate: won.length + lost.length ? round2((won.length / (won.length + lost.length)) * 100) : null,
    new_customers: input.contacts.filter((c) => c.relation === 'customer' && inRange(c.created_at)).length,
    pipeline_value: round2(deals.filter(isOpen).reduce((a, x) => a + Number(x.value), 0)),
  };
}

export interface Progress { pct: number | null; state: 'done' | 'ahead' | 'on_track' | 'behind' | 'over' | 'none' }
/**
 * How far a target is reached, and whether the pace fits the time that has passed. For expenses (lower is better)
 * the target is a ceiling: "over" once exceeded, "behind" when spending runs ahead of time.
 */
export function progress(metric: Metric, actual: number | null, target: number, share: number): Progress {
  if (actual == null || !target) return { pct: null, state: 'none' };
  const pct = round2((actual / target) * 100);
  if (metricInfo(metric).lowerIsBetter) {
    if (actual > target) return { pct, state: 'over' };
    return { pct, state: actual > target * share * 1.1 ? 'behind' : 'on_track' };
  }
  if (metric === 'margin' || metric === 'win_rate' || metric === 'pipeline_value') return { pct, state: actual >= target ? 'done' : actual >= target * 0.9 ? 'on_track' : 'behind' };
  if (actual >= target) return { pct, state: 'done' };
  const expected = target * share;
  return { pct, state: actual >= expected * 1.1 ? 'ahead' : actual >= expected * 0.9 ? 'on_track' : 'behind' };
}

// ───────────────────────── reports ─────────────────────────

export interface PnlRow { month: string; label: string; income: number; expense: number; profit: number }
/** Profit and loss per month, per workspace and in total — one currency. */
export function monthlyPnl(transactions: Transaction[], workspaceIds: string[], months: number, now: Date, currency = 'EUR'): { months: string[]; rows: Record<string, PnlRow[]>; total: PnlRow[] } {
  const keys: string[] = [];
  for (let i = months - 1; i >= 0; i--) keys.push(format(addMonths(startOfMonth(now), -i), 'yyyy-MM'));
  const blank = () => keys.map((m) => ({ month: m, label: format(d(`${m}-01`), 'MMM yy'), income: 0, expense: 0, profit: 0 }));
  const rows: Record<string, PnlRow[]> = Object.fromEntries(workspaceIds.map((w) => [w, blank()]));
  const total = blank();
  const idx = new Map(keys.map((k, i) => [k, i]));
  for (const t of transactions) {
    if (t.kind === 'transfer' || t.status !== 'paid' || t.currency !== currency || !rows[t.workspace_id]) continue;
    const i = idx.get(paidDay(t).slice(0, 7));
    if (i == null) continue;
    for (const r of [rows[t.workspace_id][i], total[i]]) {
      if (t.kind === 'income') r.income += Number(t.amount); else r.expense += Number(t.amount);
    }
  }
  for (const r of [...Object.values(rows).flat(), ...total]) { r.income = round2(r.income); r.expense = round2(r.expense); r.profit = round2(r.income - r.expense); }
  return { months: keys, rows, total };
}

export const AGING = ['not due', '1–30 days', '31–60 days', '61–90 days', 'over 90 days'] as const;
/** Open receivables and payables by how long they are overdue. */
export function aging(transactions: Transaction[], now: Date, currency = 'EUR'): { receivable: number[]; payable: number[] } {
  const out = { receivable: [0, 0, 0, 0, 0], payable: [0, 0, 0, 0, 0] };
  for (const t of transactions) {
    if (t.status !== 'open' || t.kind === 'transfer' || t.currency !== currency) continue;
    const late = differenceInCalendarDays(now, d(t.due_date ?? t.booking_date));
    const b = late <= 0 ? 0 : late <= 30 ? 1 : late <= 60 ? 2 : late <= 90 ? 3 : 4;
    (t.kind === 'income' ? out.receivable : out.payable)[b] += Number(t.amount);
  }
  out.receivable = out.receivable.map(round2); out.payable = out.payable.map(round2);
  return out;
}

const norm = (s: string | null | undefined) => (s ?? '').toLowerCase().replace(/\b(gmbh|ug|ag|kg|ohg|e\.?k\.?|ltd|inc|llc|co)\b\.?/g, '').replace(/[^a-z0-9äöüß]+/g, ' ').trim();

/** The contact a payment belongs to: its link, else a payee name matching the contact's name or company. */
export function contactFor(t: Pick<Transaction, 'counterparty' | 'workspace_id'> & { contact_id?: string | null }, contacts: Pick<BizContact, 'id' | 'workspace_id' | 'name' | 'company'>[]): string | null {
  if (t.contact_id) return t.contact_id;
  const n = norm(t.counterparty);
  if (n.length < 3) return null;
  const hit = contacts.find((c) => c.workspace_id === t.workspace_id && (norm(c.name) === n || (c.company && norm(c.company) === n)));
  return hit?.id ?? null;
}

export interface ContactMoney { contactId: string | null; name: string; paid: number; open: number; overdue: number; count: number }
/** Paid and open amounts per customer (income) or supplier (expense) in a range, biggest first. */
export function byContact(transactions: Transaction[], contacts: Pick<BizContact, 'id' | 'workspace_id' | 'name' | 'company'>[], kind: 'income' | 'expense', range: { from: string; to: string }, now: Date, currency = 'EUR'): ContactMoney[] {
  const m = new Map<string, ContactMoney>();
  const today = iso(now);
  for (const t of transactions) {
    if (t.kind !== kind || t.currency !== currency) continue;
    const paid = t.status === 'paid';
    if (paid && (paidDay(t) < range.from || paidDay(t) > range.to)) continue;
    if (t.status !== 'paid' && t.status !== 'open') continue;
    const cid = contactFor(t as Transaction & { contact_id?: string | null }, contacts);
    const name = cid ? contacts.find((c) => c.id === cid)?.company || contacts.find((c) => c.id === cid)?.name || '—' : t.counterparty?.trim() || 'Unknown';
    const key = cid ?? `name:${norm(name) || name}`;
    const row = m.get(key) ?? { contactId: cid, name, paid: 0, open: 0, overdue: 0, count: 0 };
    if (paid) row.paid += Number(t.amount);
    else { row.open += Number(t.amount); if ((t.due_date ?? t.booking_date) < today) row.overdue += Number(t.amount); }
    row.count++;
    m.set(key, row);
  }
  return [...m.values()].map((r) => ({ ...r, paid: round2(r.paid), open: round2(r.open), overdue: round2(r.overdue) })).sort((a, b) => b.paid + b.open - (a.paid + a.open));
}

export const currencies = (transactions: Pick<Transaction, 'currency'>[], fallback = 'EUR') => {
  const s = [...new Set(transactions.map((t) => t.currency))].sort();
  return s.length ? s : [fallback];
};

export function toCsv(rows: Record<string, string | number | null>[]): string {
  return Papa.unparse(rows, { delimiter: ';' });   // ; opens correctly in German Excel
}

// ───────────────────────── roles ─────────────────────────

export type Area = 'finance' | 'documents' | 'contracts' | 'planning' | 'crm' | 'automations';
export type Level = 'none' | 'read' | 'write';
export type Access = Partial<Record<Area, Level>>;
export type BaseRole = 'owner' | 'editor' | 'viewer';

export const AREAS: { value: Area; label: string; covers: string }[] = [
  { value: 'finance', label: 'Finance', covers: 'payments, accounts, budgets, wealth, goals, KPI targets' },
  { value: 'documents', label: 'Documents', covers: 'files, folders, text and search' },
  { value: 'contracts', label: 'Contracts', covers: 'contracts and deadlines' },
  { value: 'planning', label: 'Tasks & calendar', covers: 'tasks, projects, appointments' },
  { value: 'crm', label: 'Customers & sales', covers: 'contacts, deals, activities' },
  { value: 'automations', label: 'Automations', covers: 'rules, run log, letter drafts' },
];

/** The effective level in an area: the role's level, capped by the member's limit. Owners are never limited. */
export function level(role: BaseRole, access: Access | null | undefined, area: Area): Level {
  if (role === 'owner') return 'write';
  const cap = access?.[area] ?? 'write';
  const base: Level = role === 'editor' ? 'write' : 'read';
  const rank = { none: 0, read: 1, write: 2 } as const;
  return rank[cap] < rank[base] ? cap : base;
}

export interface RolePreset { id: string; label: string; role: Exclude<BaseRole, 'owner'>; access: Access; description: string }
export const ROLE_PRESETS: RolePreset[] = [
  { id: 'editor', label: 'Editor', role: 'editor', access: {}, description: 'Can see and change everything in this workspace.' },
  { id: 'viewer', label: 'Viewer', role: 'viewer', access: {}, description: 'Can see everything, change nothing.' },
  { id: 'accountant', label: 'Accountant / tax advisor', role: 'editor', access: { finance: 'write', documents: 'write', contracts: 'read', planning: 'none', crm: 'none', automations: 'none' }, description: 'Payments, receipts and contracts — no tasks, customers or automations.' },
  { id: 'sales', label: 'Sales', role: 'editor', access: { finance: 'none', documents: 'read', contracts: 'read', planning: 'write', crm: 'write', automations: 'none' }, description: 'Customers, deals, tasks and appointments — no money.' },
  { id: 'assistant', label: 'Assistant', role: 'editor', access: { finance: 'none', documents: 'write', contracts: 'read', planning: 'write', crm: 'write', automations: 'none' }, description: 'Organises tasks, appointments, documents and contacts — no money.' },
];

/** Which preset a member matches (same effective level in every area), else 'custom'. */
export function presetOf(role: BaseRole, access: Access | null | undefined): string {
  if (role === 'owner') return 'owner';
  const hit = ROLE_PRESETS.find((p) => AREAS.every((a) => level(p.role, p.access, a.value) === level(role, access, a.value)));
  return hit?.id ?? 'custom';
}

/** Store only real limits: drop areas whose limit doesn't reduce the role's level. */
export function normaliseAccess(role: BaseRole, access: Access): Access {
  const out: Access = {};
  for (const a of AREAS) {
    const v = access[a.value];
    if (!v) continue;
    if (level(role, {}, a.value) !== level(role, { [a.value]: v }, a.value)) out[a.value] = v;
  }
  return out;
}
