import 'server-only';
import { createHmac } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { level, type Access, type Area, type BaseRole } from '@/lib/domain/business';
import {
  cancellationLetter, eventsFor, matches, paymentReminderLetter, render, retryDelayMs, webhookUrlProblem, MAX_ATTEMPTS,
  type Action, type AutoEvent, type Rule, type Snapshot, type TriggerType,
} from '@/lib/domain/automation';

/**
 * Runs automation rules. Used by the daily job (all workspaces) and by "Run now" (one user's rules) — both with the
 * service-role client, so every query is limited to the rules' workspaces explicitly. Each rule runs at most once per
 * event (unique run key); failed webhook calls are retried later (15 min, 1 h) and only the failed actions are repeated.
 */
export interface RunSummary { rules: number; events: number; ran: number; failed: number; retried: number; missing?: boolean }
export interface ActionResult { i: number; type: Action['type']; ok: boolean; detail: string; retryable?: boolean }

type DbRule = Rule & { signing_secret: string; created_by: string | null };
const SITE = () => (process.env.NEXT_PUBLIC_SITE_URL ?? '').replace(/\/$/, '');

export async function loadSnapshot(db: SupabaseClient, ws: string[], triggers: Set<TriggerType>, now: Date): Promise<Snapshot> {
  if (!ws.length) return {};
  const need = (...t: TriggerType[]) => t.some((x) => triggers.has(x));
  const weekAgo = new Date(now.getTime() - 7 * 86400000).toISOString();
  const [tx, contracts, tasks, docs, cats] = await Promise.all([
    need('bill_due', 'bill_overdue', 'invoice_overdue')
      ? db.from('transactions').select('id, workspace_id, kind, status, amount, currency, due_date, booking_date, counterparty, description, invoice_number, category_id').in('workspace_id', ws).eq('status', 'open').not('due_date', 'is', null).limit(5000)
      : null,
    need('contract_deadline') ? db.from('contracts').select('*').in('workspace_id', ws).eq('status', 'active').limit(2000) : null,
    need('task_overdue') ? db.from('tasks').select('id, workspace_id, title, status, priority, due_at, category_id').in('workspace_id', ws).neq('status', 'done').lt('due_at', now.toISOString()).limit(2000) : null,
    need('document_added') ? db.from('documents').select('id, workspace_id, title, doc_type, created_at').in('workspace_id', ws).gte('created_at', weekAgo).limit(1000) : null,
    db.from('categories').select('id, name').in('workspace_id', ws),
  ]);
  return {
    transactions: (tx?.data ?? []) as Snapshot['transactions'], contracts: (contracts?.data ?? []) as Snapshot['contracts'],
    tasks: (tasks?.data ?? []) as Snapshot['tasks'], documents: (docs?.data ?? []) as Snapshot['documents'], categories: cats.data ?? [],
  };
}

type Member = { user_id: string; role: BaseRole; access: Access };
interface Ctx { db: SupabaseClient; now: Date; members: Map<string, Member[]>; sender: Map<string, string> }

/** The area a trigger's records belong to — members limited to "none" there aren't notified (migration 011 roles). */
const TRIGGER_AREA: Record<string, Area> = {
  bill_due: 'finance', bill_overdue: 'finance', invoice_overdue: 'finance', contract_deadline: 'contracts',
  task_overdue: 'planning', document_added: 'documents', schedule: 'automations', webhook: 'automations',
};

async function loadCtx(db: SupabaseClient, rules: DbRule[], now: Date): Promise<Ctx> {
  const ws = [...new Set(rules.map((r) => r.workspace_id))];
  const [{ data: wsRows }, { data: mem }] = await Promise.all([
    db.from('workspaces').select('id, name, kind, owner_id').in('id', ws),
    db.from('workspace_members').select('workspace_id, user_id, role, access').in('workspace_id', ws)
      .then((r) => (r.error ? db.from('workspace_members').select('workspace_id, user_id, role').in('workspace_id', ws) : r)),
  ]);
  const people = [...new Set([...(wsRows ?? []).map((w) => w.owner_id as string), ...rules.map((r) => r.created_by).filter(Boolean) as string[]])];
  const { data: profiles } = people.length ? await db.from('profiles').select('id, display_name').in('id', people) : { data: [] };
  const nameOf = new Map((profiles ?? []).map((p) => [p.id as string, (p.display_name as string | null) ?? '']));
  const members = new Map<string, Member[]>();
  for (const m of (mem ?? []) as { workspace_id: string; user_id: string; role: BaseRole; access?: Access | null }[]) {
    members.set(m.workspace_id, [...(members.get(m.workspace_id) ?? []), { user_id: m.user_id, role: m.role, access: m.access ?? {} }]);
  }
  const sender = new Map<string, string>();
  for (const w of wsRows ?? []) sender.set(w.id, w.kind === 'business' ? w.name : nameOf.get(w.owner_id) || w.name);
  return { db, now, members, sender };
}

async function runAction(ctx: Ctx, rule: DbRule, e: AutoEvent, a: Action, i: number, runKey: string): Promise<ActionResult> {
  const { db, now } = ctx;
  const base = { i, type: a.type };
  const dedupe = `auto:${rule.id}:${e.key}`.slice(0, 300);
  try {
    switch (a.type) {
      case 'notify': {
        const area = TRIGGER_AREA[rule.trigger] ?? 'automations';
        const users = (ctx.members.get(rule.workspace_id) ?? []).filter((m) => level(m.role, m.access, area) !== 'none').map((m) => m.user_id);
        if (!users.length) return { ...base, ok: true, detail: 'nobody to notify' };
        const { error } = await db.from('notifications').upsert(users.map((u) => ({
          user_id: u, workspace_id: rule.workspace_id, kind: 'automation', title: render(a.title || '{{title}}', e, rule.name).slice(0, 300) || rule.name,
          body: a.body ? render(a.body, e, rule.name).slice(0, 1000) : `Automation “${rule.name}”`, link: e.link, due_at: e.date ? new Date(`${e.date}T09:00:00`).toISOString() : null, dedupe_key: dedupe,
        })), { onConflict: 'user_id,dedupe_key', ignoreDuplicates: true });
        if (error) throw error;
        return { ...base, ok: true, detail: `notified ${users.length} member${users.length === 1 ? '' : 's'}` };
      }
      case 'create_task': {
        const due = a.due_in_days != null ? new Date(now.getTime() + a.due_in_days * 86400000).toISOString().slice(0, 10) : e.date;
        const { data, error } = await db.from('tasks').insert({
          workspace_id: rule.workspace_id, title: (render(a.title || '{{title}}', e, rule.name) || e.title).slice(0, 300), priority: a.priority ?? 'medium',
          due_at: due ? new Date(`${due}T09:00:00`).toISOString() : null, due_all_day: true, created_by: rule.created_by,
          notes: `Created by the automation “${rule.name}”.${e.link !== '/' ? `\n${SITE()}${e.link}` : ''}`,
        }).select('id').single();
        if (error) throw error;
        return { ...base, ok: true, detail: `task ${data.id}` };
      }
      case 'draft_payment_reminder':
      case 'draft_cancellation': {
        const lang = a.lang ?? 'de';
        const sender = ctx.sender.get(rule.workspace_id) ?? '';
        let letter, link: { transaction_id?: string; contract_id?: string };
        if (a.type === 'draft_payment_reminder') {
          if (e.record.type !== 'transaction') return { ...base, ok: false, detail: 'only for unpaid invoices' };
          const x = e.extra ?? {};
          letter = paymentReminderLetter({ lang, level: a.level ?? 1, sender, recipient: e.counterparty, invoiceNumber: (x.invoice_number as string) ?? null, invoiceDate: (x.booking_date as string) ?? null, amount: e.amount ?? 0, currency: e.currency, dueDate: e.date, today: now });
          link = { transaction_id: e.record.id! };
        } else {
          if (e.record.type !== 'contract') return { ...base, ok: false, detail: 'only for contracts' };
          const x = e.extra ?? {};
          letter = cancellationLetter({ lang, sender, partner: e.counterparty ?? '', contractTitle: (x.contract_title as string) ?? e.title, contractNumber: (x.contract_number as string) ?? null, endDate: (x.term_end as string) ?? null, today: now });
          link = { contract_id: e.record.id! };
        }
        const { error } = await db.from('drafts').upsert({
          workspace_id: rule.workspace_id, kind: a.type === 'draft_payment_reminder' ? 'payment_reminder' : 'cancellation', lang, title: letter.title.slice(0, 200), recipient: letter.recipient.slice(0, 500),
          subject: letter.subject.slice(0, 300), body: letter.body, automation_id: rule.id, dedupe_key: dedupe, created_by: rule.created_by, ...link,
        }, { onConflict: 'workspace_id,dedupe_key', ignoreDuplicates: true });
        if (error) throw error;
        return { ...base, ok: true, detail: 'draft ready' };
      }
      case 'webhook': {
        const problem = webhookUrlProblem(a.url ?? '');
        if (problem) return { ...base, ok: false, detail: problem };
        const body = JSON.stringify({
          automation: { id: rule.id, name: rule.name, trigger: rule.trigger }, workspace_id: rule.workspace_id, run_key: runKey, sent_at: now.toISOString(),
          event: { key: e.key, trigger: e.trigger, record: e.record, title: e.title, date: e.date, amount: e.amount, currency: e.currency, counterparty: e.counterparty, link: `${SITE()}${e.link}` },
        });
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 10_000);
        try {
          const res = await fetch(a.url!, {
            method: 'POST', redirect: 'manual', signal: ctrl.signal,
            headers: {
              'content-type': 'application/json', 'user-agent': 'LifeOS-Automations/1', 'x-lifeos-event': e.trigger, 'idempotency-key': `${rule.id}:${e.key}`.slice(0, 200),
              'x-lifeos-signature': `sha256=${createHmac('sha256', rule.signing_secret).update(body).digest('hex')}`,
            },
            body,
          });
          if (res.ok) return { ...base, ok: true, detail: `webhook ${res.status}` };
          return { ...base, ok: false, detail: `webhook answered ${res.status}`, retryable: res.status >= 500 || res.status === 429 || res.status === 408 };
        } catch (err) {
          return { ...base, ok: false, detail: err instanceof Error && err.name === 'AbortError' ? 'webhook timed out' : 'webhook not reachable', retryable: true };
        } finally { clearTimeout(timer); }
      }
    }
  } catch (err) {
    return { ...base, ok: false, detail: err instanceof Error ? err.message.slice(0, 300) : 'failed', retryable: true };
  }
}

/** Runs the actions that haven't succeeded yet and records the outcome. */
async function execute(ctx: Ctx, rule: DbRule, e: AutoEvent, runId: number, attempt: number, previous: ActionResult[] = []): Promise<'success' | 'partial' | 'failed' | 'retry'> {
  const results: ActionResult[] = [];
  for (let i = 0; i < rule.actions.length; i++) {
    const done = previous.find((r) => r.i === i && r.ok);
    results.push(done ?? await runAction(ctx, rule, e, rule.actions[i], i, `${runId}`));
  }
  const failed = results.filter((r) => !r.ok);
  const delay = failed.some((r) => r.retryable) ? retryDelayMs(attempt) : null;
  const status = !failed.length ? 'success' : delay != null ? 'retry' : failed.length === results.length ? 'failed' : 'partial';
  await ctx.db.from('automation_runs').update({
    status, results, attempts: attempt, finished_at: new Date().toISOString(), error: failed.map((f) => f.detail).join('; ').slice(0, 1000) || null,
    next_retry_at: delay != null ? new Date(ctx.now.getTime() + delay).toISOString() : null,
  }).eq('id', runId);
  return status;
}

/** Claim the run for (rule, event); returns null when this event was already handled. */
async function claim(db: SupabaseClient, rule: DbRule, e: AutoEvent, manual: boolean): Promise<number | null> {
  const { data, error } = await db.from('automation_runs').upsert({
    automation_id: rule.id, workspace_id: rule.workspace_id, dedupe_key: e.key.slice(0, 300), status: 'running', attempts: 1, manual,
    // everything a retry needs to repeat the actions (letters use `extra`)
    event: { title: e.title, date: e.date, amount: e.amount, currency: e.currency, counterparty: e.counterparty, link: e.link, record: e.record, fields: e.fields, extra: e.extra ?? {} },
  }, { onConflict: 'automation_id,dedupe_key', ignoreDuplicates: true }).select('id');
  if (error) throw error;
  return data?.[0]?.id ?? null;
}

export async function runAutomations(db: SupabaseClient, opts: { workspaceIds?: string[]; ruleIds?: string[]; manual?: boolean; now?: Date } = {}): Promise<RunSummary> {
  const now = opts.now ?? new Date();
  const summary: RunSummary = { rules: 0, events: 0, ran: 0, failed: 0, retried: 0 };
  let q = db.from('automations').select('*').eq('enabled', true).neq('trigger', 'webhook');
  if (opts.workspaceIds) q = q.in('workspace_id', opts.workspaceIds);
  if (opts.ruleIds) q = q.in('id', opts.ruleIds);
  const { data: rulesData, error } = await q.limit(1000);
  if (error) return { ...summary, missing: /does not exist|could not find/i.test(error.message) };
  const rules = (rulesData ?? []) as DbRule[];

  // retries first (they may belong to rules switched off since — those are skipped)
  let rq = db.from('automation_runs').select('id, automation_id, attempts, results, event, dedupe_key').eq('status', 'retry').lte('next_retry_at', now.toISOString());
  if (opts.workspaceIds) rq = rq.in('workspace_id', opts.workspaceIds);
  if (opts.ruleIds) rq = rq.in('automation_id', opts.ruleIds);
  const { data: retries } = await rq.limit(200);
  const all = [...rules];
  const missingRuleIds = [...new Set((retries ?? []).map((r) => r.automation_id as string))].filter((id) => !all.some((r) => r.id === id));
  if (missingRuleIds.length) {
    const { data: more } = await db.from('automations').select('*').in('id', missingRuleIds).eq('enabled', true);
    all.push(...((more ?? []) as DbRule[]));
  }
  if (!all.length) return summary;
  const ctx = await loadCtx(db, all, now);

  for (const r of retries ?? []) {
    const rule = all.find((x) => x.id === r.automation_id);
    if (!rule) continue;
    const ev = r.event as Partial<AutoEvent>;
    const e = { currency: 'EUR', fields: {}, extra: {}, ...ev, key: r.dedupe_key, trigger: rule.trigger, workspace_id: rule.workspace_id } as AutoEvent;
    const status = await execute(ctx, rule, e, r.id, Math.min(MAX_ATTEMPTS, (r.attempts ?? 1) + 1), r.results as ActionResult[]);
    summary.retried++;
    if (status === 'failed' || status === 'partial') summary.failed++;
  }

  const snap = await loadSnapshot(db, [...new Set(rules.map((r) => r.workspace_id))], new Set(rules.map((r) => r.trigger)), now);
  for (const rule of rules) {
    summary.rules++;
    for (const e of eventsFor(rule, snap, now)) {
      summary.events++;
      const runId = await claim(db, rule, e, Boolean(opts.manual));
      if (runId == null) continue;
      const status = await execute(ctx, rule, e, runId, 1);
      summary.ran++;
      if (status === 'failed' || status === 'partial') summary.failed++;
    }
  }
  if (rules.length) await db.from('automations').update({ last_run_at: now.toISOString() }).in('id', rules.map((r) => r.id));
  return summary;
}

/** Incoming webhook: one event for one rule. */
export async function runWebhookEvent(db: SupabaseClient, rule: DbRule, e: AutoEvent): Promise<{ status: string; runId: number | null }> {
  if (!matches(e, rule.conditions)) return { status: 'skipped', runId: null };
  const ctx = await loadCtx(db, [rule], new Date());
  const runId = await claim(db, rule, e, false);
  if (runId == null) return { status: 'duplicate', runId: null };
  const status = await execute(ctx, rule, e, runId, 1);
  await db.from('automations').update({ last_run_at: new Date().toISOString() }).eq('id', rule.id);
  return { status, runId };
}

/** Dry run for the editor: which events would fire now, and which were already handled. Works with the user's client. */
export async function previewRule(db: SupabaseClient, rule: Rule, now = new Date()) {
  const snap = await loadSnapshot(db, [rule.workspace_id], new Set([rule.trigger]), now);
  const events = eventsFor({ ...rule, enabled: true }, snap, now);
  let done = new Set<string>();
  if (rule.id && events.length) {
    const { data } = await db.from('automation_runs').select('dedupe_key').eq('automation_id', rule.id).in('dedupe_key', events.map((e) => e.key));
    done = new Set((data ?? []).map((r) => r.dedupe_key as string));
  }
  return events.map((e) => ({ key: e.key, title: e.title, date: e.date, amount: e.amount, counterparty: e.counterparty, link: e.link, done: done.has(e.key) }));
}
