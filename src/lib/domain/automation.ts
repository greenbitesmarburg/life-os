// Automations: "when <trigger>, if <conditions>, then <actions>". This file is pure — it finds the events a rule reacts
// to, checks conditions, fills templates and writes letters. Running actions (database, webhooks) happens on the server.
import type { Contract, DocumentType, Priority, Task, Transaction } from '../types';
import { contractSchedule } from './contracts';
import { d, iso } from './dates';

export type TriggerType = 'bill_due' | 'bill_overdue' | 'invoice_overdue' | 'contract_deadline' | 'task_overdue' | 'document_added' | 'schedule' | 'webhook';
export type ActionType = 'notify' | 'create_task' | 'draft_payment_reminder' | 'draft_cancellation' | 'webhook';
export type ConditionField = 'amount' | 'counterparty' | 'title' | 'doc_type' | 'category' | 'priority';
export type ConditionOp = 'gte' | 'lte' | 'eq' | 'contains' | 'not_contains';

export interface Condition { field: ConditionField; op: ConditionOp; value: string | number }
export interface Action {
  type: ActionType;
  title?: string;            // notify / create_task: template, e.g. "Pay {{counterparty}} ({{amount}})"
  body?: string;             // notify: template
  priority?: Priority;       // create_task
  due_in_days?: number;      // create_task: due date relative to the run (default: the event's date)
  url?: string;              // webhook (https)
  lang?: 'de' | 'en';        // drafts
  level?: 1 | 2 | 3;         // payment reminder: reminder, 1st dunning, final dunning
}
export interface TriggerParams {
  days?: number;                         // bill_due: days ahead · *_overdue: days late · contract_deadline: days before the deadline
  doc_type?: DocumentType | '';          // document_added
  every?: 'day' | 'week' | 'month';      // schedule
  weekday?: number;                      // schedule week: 0 = Sunday … 6 = Saturday
  day?: number;                          // schedule month: day of month (1–28)
}
export interface Rule {
  id: string; workspace_id: string; name: string; enabled: boolean; trigger: TriggerType;
  params: TriggerParams; conditions: Condition[]; actions: Action[]; last_run_at: string | null; created_at?: string;
}

export interface AutoEvent {
  key: string;                                 // de-duplication key: a rule runs once per key
  trigger: TriggerType;
  workspace_id: string;
  record: { type: 'transaction' | 'contract' | 'task' | 'document' | 'schedule' | 'webhook'; id: string | null };
  title: string;
  date: string | null;                         // the relevant date (due date, deadline, …)
  amount: number | null;
  currency: string;
  counterparty: string | null;
  fields: Partial<Record<ConditionField, string | number | null>>;
  link: string;
  extra?: Record<string, unknown>;             // trigger-specific details (letters use them)
}

export interface Snapshot {
  transactions?: Pick<Transaction, 'id' | 'workspace_id' | 'kind' | 'status' | 'amount' | 'currency' | 'due_date' | 'booking_date' | 'counterparty' | 'description' | 'invoice_number' | 'category_id'>[];
  contracts?: Contract[];
  tasks?: Pick<Task, 'id' | 'workspace_id' | 'title' | 'status' | 'priority' | 'due_at' | 'category_id'>[];
  documents?: { id: string; workspace_id: string; title: string; doc_type: DocumentType; created_at: string }[];
  categories?: { id: string; name: string }[];
}

export const TRIGGERS: Record<TriggerType, { label: string; hint: string; defaultDays?: number }> = {
  bill_due: { label: 'A bill is due soon', hint: 'Open expenses due within the next N days', defaultDays: 3 },
  bill_overdue: { label: 'A bill is overdue', hint: 'Open expenses at least N days past their due date', defaultDays: 1 },
  invoice_overdue: { label: 'A customer hasn’t paid', hint: 'Open income (your invoices) at least N days past due', defaultDays: 7 },
  contract_deadline: { label: 'A cancellation deadline is near', hint: 'Auto-renewing contracts whose deadline is within N days', defaultDays: 30 },
  task_overdue: { label: 'A task is overdue', hint: 'Open tasks at least N days past due', defaultDays: 1 },
  document_added: { label: 'A document is added', hint: 'New uploads, optionally of one type' },
  schedule: { label: 'On a schedule', hint: 'Every day, week or month' },
  webhook: { label: 'A webhook is called', hint: 'n8n or another tool calls a private URL' },
};
export const ACTIONS: Record<ActionType, { label: string; for?: TriggerType[] }> = {
  notify: { label: 'Send me a notification' },
  create_task: { label: 'Create a task' },
  draft_payment_reminder: { label: 'Draft a payment reminder', for: ['invoice_overdue'] },
  draft_cancellation: { label: 'Draft a cancellation letter', for: ['contract_deadline'] },
  webhook: { label: 'Call a webhook (n8n)' },
};
export const MAX_EVENTS_PER_RUN = 50;

const clampDays = (n: unknown, def: number) => { const v = Number(n); return Number.isFinite(v) ? Math.max(0, Math.min(365, Math.round(v))) : def; };
const addDays = (date: Date, n: number) => { const x = new Date(date); x.setDate(x.getDate() + n); return x; };
const dayDiff = (from: string, to: Date) => Math.round((d(iso(to)).getTime() - d(from).getTime()) / 86400000);

/** ISO week key like 2026-W49, for weekly schedules. */
export function isoWeek(date: Date): string {
  const t = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const day = t.getUTCDay() || 7;
  t.setUTCDate(t.getUTCDate() + 4 - day);
  const y = t.getUTCFullYear();
  const week = Math.ceil(((t.getTime() - Date.UTC(y, 0, 1)) / 86400000 + 1) / 7);
  return `${y}-W${String(week).padStart(2, '0')}`;
}

function txEvent(trigger: TriggerType, t: NonNullable<Snapshot['transactions']>[number], cat: (id: string | null) => string | null): AutoEvent {
  const who = t.counterparty ?? t.description ?? (t.kind === 'income' ? 'Customer' : 'Bill');
  return {
    key: `${trigger}:${t.id}:${t.due_date}`, trigger, workspace_id: t.workspace_id, record: { type: 'transaction', id: t.id },
    title: t.kind === 'income' ? `${who} hasn’t paid${t.invoice_number ? ` invoice ${t.invoice_number}` : ''}` : `${who} is due`,
    date: t.due_date, amount: Number(t.amount), currency: t.currency, counterparty: t.counterparty,
    fields: { amount: Number(t.amount), counterparty: t.counterparty, title: t.description ?? t.counterparty, category: cat(t.category_id) },
    link: `/finance?tab=transactions&open=${t.id}`,
    extra: { invoice_number: t.invoice_number, booking_date: t.booking_date, description: t.description },
  };
}

/** Events a rule reacts to right now (before conditions). Pure: the same snapshot and date give the same events. */
export function triggerEvents(rule: Pick<Rule, 'trigger' | 'params' | 'workspace_id' | 'last_run_at' | 'created_at'>, s: Snapshot, now: Date): AutoEvent[] {
  const p = rule.params ?? {};
  const ws = rule.workspace_id;
  const todayIso = iso(now);
  const catName = new Map((s.categories ?? []).map((c) => [c.id, c.name]));
  const cat = (id: string | null) => (id ? catName.get(id) ?? null : null);
  const tx = (s.transactions ?? []).filter((t) => t.workspace_id === ws && t.status === 'open' && t.due_date);
  switch (rule.trigger) {
    case 'bill_due': {
      const days = clampDays(p.days, 3);
      return tx.filter((t) => t.kind === 'expense' && t.due_date! >= todayIso && dayDiff(todayIso, d(t.due_date!)) <= days).map((t) => txEvent('bill_due', t, cat));
    }
    case 'bill_overdue': {
      const days = clampDays(p.days, 1);
      return tx.filter((t) => t.kind === 'expense' && dayDiff(t.due_date!, now) >= Math.max(1, days)).map((t) => txEvent('bill_overdue', t, cat));
    }
    case 'invoice_overdue': {
      const days = clampDays(p.days, 7);
      return tx.filter((t) => t.kind === 'income' && dayDiff(t.due_date!, now) >= Math.max(1, days)).map((t) => ({ ...txEvent('invoice_overdue', t, cat), extra: { ...txEvent('invoice_overdue', t, cat).extra, days_late: dayDiff(t.due_date!, now) } }));
    }
    case 'contract_deadline': {
      const days = clampDays(p.days, 30);
      const out: AutoEvent[] = [];
      for (const c of s.contracts ?? []) {
        if (c.workspace_id !== ws || c.status !== 'active') continue;
        const sc = contractSchedule(c, d(todayIso));
        if (!sc.cancellationDeadline || sc.daysToDeadline == null || sc.daysToDeadline < 0 || sc.daysToDeadline > days) continue;
        out.push({
          key: `contract_deadline:${c.id}:${sc.cancellationDeadline}`, trigger: 'contract_deadline', workspace_id: ws, record: { type: 'contract', id: c.id },
          title: `Cancel ${c.partner} – ${c.title} by ${sc.cancellationDeadline}`, date: sc.cancellationDeadline, amount: Number(c.amount), currency: c.currency, counterparty: c.partner,
          fields: { amount: Number(c.amount), counterparty: c.partner, title: c.title, category: cat(c.category_id) },
          link: `/contracts?open=${c.id}`,
          extra: { contract_number: c.contract_number, term_end: sc.termEnd, deadline: sc.cancellationDeadline, days_left: sc.daysToDeadline, contract_title: c.title },
        });
      }
      return out;
    }
    case 'task_overdue': {
      const days = clampDays(p.days, 1);
      return (s.tasks ?? []).filter((t) => t.workspace_id === ws && t.status !== 'done' && t.due_at && dayDiff(t.due_at.slice(0, 10), now) >= Math.max(1, days)).map((t) => ({
        key: `task_overdue:${t.id}:${t.due_at!.slice(0, 10)}`, trigger: 'task_overdue' as const, workspace_id: ws, record: { type: 'task' as const, id: t.id },
        title: `Overdue: ${t.title}`, date: t.due_at!.slice(0, 10), amount: null, currency: 'EUR', counterparty: null,
        fields: { title: t.title, priority: t.priority, category: cat(t.category_id) }, link: `/tasks?open=${t.id}`,
      }));
    }
    case 'document_added': {
      // documents added since the rule last ran (first run: since the rule was created, at most 7 days back)
      const floor = addDays(now, -7).toISOString();
      const since = [rule.last_run_at, rule.created_at].find(Boolean) ?? floor;
      const from = since > floor ? since : floor;
      return (s.documents ?? []).filter((x) => x.workspace_id === ws && x.created_at >= from && (!p.doc_type || x.doc_type === p.doc_type)).map((x) => ({
        key: `document_added:${x.id}`, trigger: 'document_added' as const, workspace_id: ws, record: { type: 'document' as const, id: x.id },
        title: `New document: ${x.title}`, date: x.created_at.slice(0, 10), amount: null, currency: 'EUR', counterparty: null,
        fields: { title: x.title, doc_type: x.doc_type }, link: `/documents?open=${x.id}`,
      }));
    }
    case 'schedule': {
      const every = p.every ?? 'day';
      let key: string | null = null;
      if (every === 'day') key = todayIso;
      else if (every === 'week' && now.getDay() === (p.weekday ?? 1)) key = isoWeek(now);
      else if (every === 'month' && now.getDate() === Math.max(1, Math.min(28, p.day ?? 1))) key = todayIso.slice(0, 7);
      if (!key) return [];
      return [{ key: `schedule:${key}`, trigger: 'schedule', workspace_id: ws, record: { type: 'schedule', id: null }, title: every === 'day' ? 'Daily' : every === 'week' ? 'Weekly' : 'Monthly', date: todayIso, amount: null, currency: 'EUR', counterparty: null, fields: {}, link: '/' }];
    }
    case 'webhook':
      return []; // webhook events come from the incoming request, see webhookEvent()
  }
}

const sv = (v: unknown) => (v == null ? '' : String(v)).toLowerCase();

/** All conditions must hold. A condition on a field the event doesn't have fails, so a rule never fires by accident. */
export function matches(e: AutoEvent, conditions: Condition[]): boolean {
  return (conditions ?? []).every((c) => {
    const v = e.fields[c.field];
    if (v == null) return c.op === 'not_contains';
    switch (c.op) {
      case 'gte': return typeof v === 'number' && v >= Number(c.value);
      case 'lte': return typeof v === 'number' && v <= Number(c.value);
      case 'eq': return typeof v === 'number' ? v === Number(c.value) : sv(v) === sv(c.value);
      case 'contains': return sv(v).includes(sv(c.value));
      case 'not_contains': return !sv(v).includes(sv(c.value));
    }
  });
}

/** Events that should run for this rule now, capped. */
export function eventsFor(rule: Rule, s: Snapshot, now: Date): AutoEvent[] {
  if (!rule.enabled) return [];
  return triggerEvents(rule, s, now).filter((e) => matches(e, rule.conditions)).slice(0, MAX_EVENTS_PER_RUN);
}

/** Event from an incoming webhook body (n8n etc.). Only simple, known fields are taken over. */
export function webhookEvent(workspaceId: string, body: Record<string, unknown>, fallbackKey: string, now: Date): AutoEvent {
  const str = (v: unknown, n = 200) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : null);
  const amount = typeof body.amount === 'number' && Number.isFinite(body.amount) ? body.amount : typeof body.amount === 'string' && /^-?\d+([.,]\d+)?$/.test(body.amount) ? Number(body.amount.replace(',', '.')) : null;
  const date = str(body.date, 10);
  const id = str(body.id, 120);
  const title = str(body.title) ?? 'Webhook event';
  return {
    key: `webhook:${id ?? fallbackKey}`, trigger: 'webhook', workspace_id: workspaceId, record: { type: 'webhook', id },
    title, date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : iso(now), amount, currency: str(body.currency, 3)?.toUpperCase() ?? 'EUR', counterparty: str(body.counterparty),
    fields: { title, amount, counterparty: str(body.counterparty) }, link: str(body.link, 500)?.startsWith('/') ? str(body.link, 500)! : '/',
    extra: { text: str(body.text, 2000) },
  };
}

// ───────────────────────── templates ─────────────────────────
export function fmtAmount(n: number | null, currency = 'EUR', lang: 'de' | 'en' = 'de'): string {
  if (n == null) return '';
  const s = n.toFixed(2);
  const [i, f] = s.split('.');
  const grouped = i.replace(/\B(?=(\d{3})+(?!\d))/g, lang === 'de' ? '.' : ',');
  const sym = currency === 'EUR' ? '€' : currency;
  return lang === 'de' ? `${grouped},${f} ${sym}` : `${sym === '€' ? '€' : sym + ' '}${grouped}.${f}`;
}
export const fmtDay = (isoDate: string | null, lang: 'de' | 'en' = 'de') => {
  if (!isoDate) return '';
  const [y, m, dd] = isoDate.slice(0, 10).split('-');
  return lang === 'de' ? `${dd}.${m}.${y}` : `${dd}/${m}/${y}`;
};

/** Fills {{title}}, {{amount}}, {{counterparty}}, {{date}}, {{link}}, {{rule}} in a template. Unknown placeholders stay empty. */
export function render(template: string, e: AutoEvent, ruleName = ''): string {
  const vals: Record<string, string> = {
    title: e.title, amount: fmtAmount(e.amount, e.currency), counterparty: e.counterparty ?? '', date: fmtDay(e.date), link: e.link, rule: ruleName,
  };
  return template.replace(/\{\{\s*(\w+)\s*\}\}/g, (_, k: string) => vals[k] ?? '').replace(/\s+([,.:)])/g, '$1').replace(/\(\s*\)/g, '').replace(/[ \t]{2,}/g, ' ').trim();
}

/** Plain-language summary of a rule, for the list. */
export function describeRule(r: Pick<Rule, 'trigger' | 'params' | 'conditions' | 'actions'>): string {
  const p = r.params ?? {};
  const days = p.days ?? TRIGGERS[r.trigger].defaultDays;
  const when: Record<TriggerType, string> = {
    bill_due: `When a bill is due within ${days} day${days === 1 ? '' : 's'}`,
    bill_overdue: `When a bill is ${days}+ day${days === 1 ? '' : 's'} overdue`,
    invoice_overdue: `When a customer is ${days}+ day${days === 1 ? '' : 's'} late`,
    contract_deadline: `${days} day${days === 1 ? '' : 's'} before a cancellation deadline`,
    task_overdue: `When a task is ${days}+ day${days === 1 ? '' : 's'} overdue`,
    document_added: `When a ${p.doc_type ? `${p.doc_type} ` : ''}document is added`,
    schedule: p.every === 'week' ? `Every ${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][p.weekday ?? 1]}` : p.every === 'month' ? `Monthly on day ${p.day ?? 1}` : 'Every day',
    webhook: 'When the webhook is called',
  };
  const opLabel: Record<ConditionOp, string> = { gte: '≥', lte: '≤', eq: '=', contains: 'contains', not_contains: 'doesn’t contain' };
  const conds = (r.conditions ?? []).map((c) => `${c.field} ${opLabel[c.op]} ${c.value}`).join(' and ');
  const acts = (r.actions ?? []).map((a) => ACTIONS[a.type]?.label.toLowerCase() ?? a.type).join(', ');
  return `${when[r.trigger]}${conds ? `, if ${conds}` : ''} → ${acts}`;
}

/** Problems that make a rule unusable; empty when it's fine. */
export function validateRule(r: Pick<Rule, 'name' | 'trigger' | 'params' | 'conditions' | 'actions'>): string[] {
  const errs: string[] = [];
  if (!r.name.trim()) errs.push('Give the rule a name.');
  if (!r.actions.length) errs.push('Add at least one action.');
  if (r.actions.length > 5) errs.push('At most 5 actions per rule.');
  if ((r.conditions ?? []).length > 10) errs.push('At most 10 conditions per rule.');
  for (const a of r.actions) {
    const allowed = ACTIONS[a.type]?.for;
    if (allowed && !allowed.includes(r.trigger)) errs.push(`“${ACTIONS[a.type].label}” only works with “${allowed.map((t) => TRIGGERS[t].label).join('” or “')}”.`);
    if (a.type === 'webhook') { const why = webhookUrlProblem(a.url ?? ''); if (why) errs.push(why); }
  }
  for (const c of r.conditions ?? []) {
    if ((c.op === 'gte' || c.op === 'lte') && !Number.isFinite(Number(c.value))) errs.push(`“${c.field}” needs a number.`);
    if (String(c.value ?? '').trim() === '') errs.push(`Fill in the value for “${c.field}”.`);
  }
  return errs;
}

/**
 * Outgoing webhooks may only call public https addresses — never localhost, private networks or cloud metadata
 * endpoints (the request is made from the server).
 */
export function webhookUrlProblem(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return 'Enter a full webhook URL (https://…).'; }
  if (u.protocol !== 'https:') return 'Webhooks must use https://.';
  if (u.username || u.password) return 'Put credentials in n8n, not in the URL.';
  const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.lan') || !h.includes('.') && !h.includes(':')) return 'Webhooks can’t call local or internal addresses.';
  const v4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (a === 10 || a === 127 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224) return 'Webhooks can’t call private network addresses.';
  }
  if (h.includes(':') && (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80') || h.startsWith('::ffff:'))) return 'Webhooks can’t call private network addresses.';
  return null;
}

/** Wait before retry n (1-based): 15 min, 1 h, 6 h. After 3 failed attempts the run stays failed. */
export const MAX_ATTEMPTS = 3;
export function retryDelayMs(attempt: number): number | null {
  return attempt >= MAX_ATTEMPTS ? null : [15 * 60_000, 60 * 60_000, 6 * 3600_000][attempt - 1] ?? null;
}

// ───────────────────────── letters ─────────────────────────
export interface Letter { title: string; subject: string; recipient: string; body: string }

export function paymentReminderLetter(o: {
  lang: 'de' | 'en'; level: 1 | 2 | 3; sender: string; recipient: string | null; invoiceNumber: string | null; invoiceDate: string | null;
  amount: number; currency: string; dueDate: string | null; today: Date;
}): Letter {
  const de = o.lang === 'de';
  const pay = iso(addDays(o.today, o.level === 3 ? 7 : 10));
  const amt = fmtAmount(o.amount, o.currency, o.lang);
  const inv = o.invoiceNumber ? (de ? `Rechnung Nr. ${o.invoiceNumber}` : `invoice no. ${o.invoiceNumber}`) : (de ? 'unsere Rechnung' : 'our invoice');
  const invDate = o.invoiceDate ? (de ? ` vom ${fmtDay(o.invoiceDate, 'de')}` : ` dated ${fmtDay(o.invoiceDate, 'en')}`) : '';
  const kind = de ? ['Zahlungserinnerung', '1. Mahnung', 'Letzte Mahnung'][o.level - 1] : ['Payment reminder', 'First reminder notice', 'Final reminder'][o.level - 1];
  const recipient = o.recipient ?? (de ? '[Name des Kunden]' : '[Customer name]');
  const subject = `${kind} – ${de ? inv.replace(/^unsere /, '') : inv}${invDate}`.replace(/^(.)/, (c) => c.toUpperCase());
  const head = `${o.sender}\n[${de ? 'Ihre Anschrift' : 'Your address'}]\n\n${recipient}\n[${de ? 'Anschrift' : 'Address'}]\n\n${de ? `[Ort], ${fmtDay(iso(o.today), 'de')}` : fmtDay(iso(o.today), 'en')}\n\n${subject}\n\n`;
  const due = o.dueDate ? (de ? ` war am ${fmtDay(o.dueDate, 'de')} fällig` : ` was due on ${fmtDay(o.dueDate, 'en')}`) : (de ? ' ist fällig' : ' is due');
  let text: string;
  if (de) {
    text = o.level === 1
      ? `Sehr geehrte Damen und Herren,\n\nsicher ist es Ihrer Aufmerksamkeit entgangen: ${cap(inv)}${invDate} über ${amt}${due}. Bis heute konnten wir keinen Zahlungseingang feststellen.\n\nBitte überweisen Sie den offenen Betrag bis zum ${fmtDay(pay, 'de')}.\n\nSollten Sie die Zahlung bereits veranlasst haben, betrachten Sie dieses Schreiben bitte als gegenstandslos.`
      : o.level === 2
        ? `Sehr geehrte Damen und Herren,\n\nleider haben wir auf unsere Zahlungserinnerung keinen Zahlungseingang erhalten. ${cap(inv)}${invDate} über ${amt}${due} und ist weiterhin offen.\n\nWir bitten Sie, den Betrag bis spätestens ${fmtDay(pay, 'de')} zu überweisen.\n\nSollten Sie die Zahlung inzwischen veranlasst haben, betrachten Sie dieses Schreiben bitte als gegenstandslos.`
        : `Sehr geehrte Damen und Herren,\n\ntrotz Erinnerung und Mahnung ist ${inv}${invDate} über ${amt} weiterhin unbezahlt.\n\nWir fordern Sie letztmalig auf, den offenen Betrag bis zum ${fmtDay(pay, 'de')} zu überweisen. Nach Ablauf dieser Frist behalten wir uns vor, ohne weitere Ankündigung rechtliche Schritte einzuleiten. Die dadurch entstehenden Kosten sowie Verzugszinsen gehen zu Ihren Lasten.`;
    text += `\n\nMit freundlichen Grüßen\n\n${o.sender}`;
  } else {
    text = o.level === 1
      ? `Dear Sir or Madam,\n\nperhaps it has slipped your attention: ${inv}${invDate} for ${amt}${due}. We have not yet received your payment.\n\nPlease transfer the outstanding amount by ${fmtDay(pay, 'en')}.\n\nIf you have already paid, please disregard this letter.`
      : o.level === 2
        ? `Dear Sir or Madam,\n\nwe have not received payment following our reminder. ${cap(inv)}${invDate} for ${amt}${due} and is still outstanding.\n\nPlease transfer the amount by ${fmtDay(pay, 'en')} at the latest.\n\nIf you have paid in the meantime, please disregard this letter.`
        : `Dear Sir or Madam,\n\ndespite our reminders, ${inv}${invDate} for ${amt} remains unpaid.\n\nThis is our final request to pay the outstanding amount by ${fmtDay(pay, 'en')}. After this date we reserve the right to take legal action without further notice; the resulting costs and default interest will be charged to you.`;
    text += `\n\nKind regards\n\n${o.sender}`;
  }
  return { title: `${kind}: ${recipient}${o.invoiceNumber ? ` · ${o.invoiceNumber}` : ''}`, subject, recipient, body: head + text };
}

export function cancellationLetter(o: {
  lang: 'de' | 'en'; sender: string; partner: string; contractTitle: string; contractNumber: string | null; endDate: string | null; today: Date;
}): Letter {
  const de = o.lang === 'de';
  const no = o.contractNumber ? (de ? ` – Vertragsnummer ${o.contractNumber}` : ` – contract no. ${o.contractNumber}`) : '';
  const subject = de ? `Kündigung: ${o.contractTitle}${no}` : `Cancellation: ${o.contractTitle}${no}`;
  const head = `${o.sender}\n[${de ? 'Ihre Anschrift' : 'Your address'}]\n[${de ? 'Kundennummer, falls vorhanden' : 'Customer number, if any'}]\n\n${o.partner}\n[${de ? 'Anschrift' : 'Address'}]\n\n${de ? `[Ort], ${fmtDay(iso(o.today), 'de')}` : fmtDay(iso(o.today), 'en')}\n\n${subject}\n\n`;
  const when = o.endDate
    ? (de ? `fristgerecht zum ${fmtDay(o.endDate, 'de')}, hilfsweise zum nächstmöglichen Zeitpunkt` : `with effect from ${fmtDay(o.endDate, 'en')}, or alternatively at the next possible date`)
    : (de ? 'fristgerecht zum nächstmöglichen Zeitpunkt' : 'at the next possible date');
  const body = de
    ? `Sehr geehrte Damen und Herren,\n\nhiermit kündige ich den oben genannten Vertrag ${when}.\n\nBitte bestätigen Sie mir den Eingang dieser Kündigung und das Vertragsende schriftlich. Eine Kontaktaufnahme zur Rückgewinnung wünsche ich nicht. Bitte erteilen Sie zum Vertragsende keine weiteren Lastschriften.\n\nMit freundlichen Grüßen\n\n\n${o.sender}`
    : `Dear Sir or Madam,\n\nI hereby cancel the contract named above ${when}.\n\nPlease confirm receipt of this cancellation and the end date of the contract in writing. I do not wish to be contacted with retention offers. Please stop all direct debits once the contract ends.\n\nKind regards\n\n\n${o.sender}`;
  return { title: `${de ? 'Kündigung' : 'Cancellation'}: ${o.partner}`, subject, recipient: o.partner, body: head + body };
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
