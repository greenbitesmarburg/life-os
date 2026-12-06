'use client';
import * as React from 'react';
import { toast } from 'sonner';
import { Copy, Eye, KeyRound, Pencil, Play, Plus, Trash2, Wand2, X } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import {
  ACTIONS, TRIGGERS, describeRule, validateRule, type Action, type ActionType, type Condition, type ConditionField, type ConditionOp, type TriggerParams, type TriggerType,
} from '@/lib/domain/automation';
import { fmtDate } from '@/lib/domain/dates';
import { fmtMoney } from '@/lib/domain/money';
import type { Automation, DocumentType } from '@/lib/types';
import { cn, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Badge, Card, EmptyState, Skeleton, Switch } from '@/components/ui/misc';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { WorkspaceSelect } from '@/components/forms/common';
import { DOC_TYPES } from '@/components/documents/upload-dialog';
import { isMissingTable, MigrationNeeded } from '@/components/finance/wealth';

export const AUTOMATION_MIGRATION = '20261208000009_automations.sql';
type Draft = Pick<Automation, 'name' | 'workspace_id' | 'trigger' | 'params' | 'conditions' | 'actions' | 'enabled'> & { id?: string; hook_token_hash?: string | null; signing_secret?: string; last_run_at?: string | null; created_at?: string };

// ───────────────────────── presets ─────────────────────────
const PRESETS: { name: string; hint: string; rule: Omit<Draft, 'workspace_id' | 'enabled'> }[] = [
  { name: 'Bill reminders', hint: 'Notify me 3 days before a bill is due', rule: { name: 'Bill reminders', trigger: 'bill_due', params: { days: 3 }, conditions: [], actions: [{ type: 'notify', title: 'Pay {{counterparty}} ({{amount}}) by {{date}}' }] } },
  { name: 'Chase unpaid invoices', hint: 'A week late → draft a friendly payment reminder', rule: { name: 'Payment reminder after 7 days', trigger: 'invoice_overdue', params: { days: 7 }, conditions: [], actions: [{ type: 'draft_payment_reminder', lang: 'de', level: 1 }, { type: 'notify', title: 'Payment reminder ready for {{counterparty}}' }] } },
  { name: 'Final reminder', hint: '21 days late → draft the final reminder', rule: { name: 'Final reminder after 21 days', trigger: 'invoice_overdue', params: { days: 21 }, conditions: [], actions: [{ type: 'draft_payment_reminder', lang: 'de', level: 3 }] } },
  { name: 'Cancel in time', hint: '30 days before a deadline → cancellation letter + task', rule: { name: 'Cancellation letters', trigger: 'contract_deadline', params: { days: 30 }, conditions: [], actions: [{ type: 'draft_cancellation', lang: 'de' }, { type: 'create_task', title: 'Decide: cancel {{counterparty}} by {{date}}?', priority: 'high' }] } },
  { name: 'Overdue tasks', hint: '3 days overdue → notify me', rule: { name: 'Overdue tasks', trigger: 'task_overdue', params: { days: 3 }, conditions: [], actions: [{ type: 'notify', title: 'Still open: {{title}}' }] } },
  { name: 'Weekly money check', hint: 'Every Monday → a task to review finances', rule: { name: 'Weekly money check', trigger: 'schedule', params: { every: 'week', weekday: 1 }, conditions: [], actions: [{ type: 'create_task', title: 'Review this week’s bills and payments', due_in_days: 0 }] } },
  { name: 'New invoices to n8n', hint: 'Send each new invoice document to an n8n workflow', rule: { name: 'Invoices to n8n', trigger: 'document_added', params: { doc_type: 'invoice' }, conditions: [], actions: [{ type: 'webhook', url: '' }] } },
  { name: 'Tasks from n8n', hint: 'n8n calls a private URL → a task is created', rule: { name: 'Tasks from n8n', trigger: 'webhook', params: {}, conditions: [], actions: [{ type: 'create_task', title: '{{title}}' }] } },
];

const FIELD_LABEL: Record<ConditionField, string> = { amount: 'Amount', counterparty: 'Payee / partner', title: 'Title', doc_type: 'Document type', category: 'Category', priority: 'Priority' };
const OP_LABEL: Record<ConditionOp, string> = { gte: 'at least', lte: 'at most', eq: 'is', contains: 'contains', not_contains: 'doesn’t contain' };
const FIELDS_FOR: Record<TriggerType, ConditionField[]> = {
  bill_due: ['amount', 'counterparty', 'category'], bill_overdue: ['amount', 'counterparty', 'category'], invoice_overdue: ['amount', 'counterparty', 'category'],
  contract_deadline: ['amount', 'counterparty', 'title', 'category'], task_overdue: ['title', 'priority', 'category'], document_added: ['title', 'doc_type'],
  schedule: [], webhook: ['title', 'amount', 'counterparty'],
};
const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

async function sha256Hex(s: string) {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(h)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(32));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
const copy = (t: string, what = 'Copied') => navigator.clipboard.writeText(t).then(() => toast.success(what), () => toast.error('Copy failed'));

// ───────────────────────── list ─────────────────────────
export function RulesTab() {
  const { workspace, selected, defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const rules = useRows<Automation>('automations', { build: (q) => q.order('created_at') });
  const [edit, setEdit] = React.useState<Draft | null>(null);
  const [running, setRunning] = React.useState<string | null>(null);
  const [hookUrl, setHookUrl] = React.useState<string | null>(null);

  if (rules.error) return isMissingTable(rules.error) ? <MigrationNeeded file={AUTOMATION_MIGRATION} /> : <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{errorMessage(rules.error)}</p>;
  if (!rules.data) return <div className="grid gap-3"><Skeleton className="h-20" /><Skeleton className="h-20" /></div>;

  async function toggle(r: Automation, enabled: boolean) {
    const { error } = await supabase().from('automations').update({ enabled }).eq('id', r.id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('automations');
  }
  async function remove(r: Automation) {
    if (!confirm(`Delete the automation “${r.name}” and its run log? Drafts it created are kept.`)) return;
    const { error } = await supabase().from('automations').delete().eq('id', r.id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('automations', 'automation_runs');
  }
  async function runNow(ruleId?: string) {
    setRunning(ruleId ?? 'all');
    try {
      const r = await fetch('/api/automations/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(ruleId ? { ruleId } : {}) });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? 'Run failed');
      toast.success(j.ran ? `Ran for ${j.ran} new event${j.ran === 1 ? '' : 's'}${j.failed ? ` · ${j.failed} with errors` : ''}` : j.events ? 'Nothing new — every event was handled before' : 'Nothing to do right now');
      void invalidate('automation_runs', 'automations', 'drafts', 'tasks', 'notifications');
    } catch (e) { toast.error(errorMessage(e)); } finally { setRunning(null); }
  }

  const startFrom = (p?: (typeof PRESETS)[number]) => setEdit({ ...(p?.rule ?? { name: '', trigger: 'bill_due', params: { days: 3 }, conditions: [], actions: [{ type: 'notify' }] }), workspace_id: selected === 'all' ? defaultWorkspaceId : selected, enabled: true });

  return (
    <div className="grid gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" onClick={() => startFrom()}><Plus />New automation</Button>
        {rules.data.length > 0 && <Button size="sm" variant="outline" loading={running === 'all'} onClick={() => runNow()}><Play />Run all now</Button>}
        <p className="text-xs text-muted-foreground">Rules also run automatically once a day. Each rule acts only once per bill, contract, task or document.</p>
      </div>

      {rules.data.length === 0 ? (
        <EmptyState icon={<Wand2 />} title="No automations yet" body="Start from an idea below — you can change everything before saving." />
      ) : (
        <ul className="grid gap-2">
          {rules.data.map((r) => {
            const ws = workspace(r.workspace_id);
            return (
              <li key={r.id}>
                <Card className={cn('flex flex-wrap items-center gap-3 p-3', !r.enabled && 'opacity-60')}>
                  <Switch checked={r.enabled} onCheckedChange={(v) => toggle(r, v)} aria-label={`${r.enabled ? 'Pause' : 'Resume'} ${r.name}`} />
                  <button className="min-w-0 flex-1 text-left" onClick={() => setEdit(r)}>
                    <p className="truncate text-sm font-medium">{r.name}{selected === 'all' && ws && <span className="ml-2 text-xs font-normal text-muted-foreground">{ws.name}</span>}</p>
                    <p className="truncate text-xs text-muted-foreground">{describeRule(r)}</p>
                  </button>
                  <span className="text-xs text-muted-foreground">{r.last_run_at ? `checked ${fmtDate(r.last_run_at)}` : 'not run yet'}</span>
                  {r.trigger !== 'webhook' && <Button size="icon-sm" variant="ghost" aria-label={`Run ${r.name} now`} loading={running === r.id} disabled={!r.enabled} onClick={() => runNow(r.id)}><Play /></Button>}
                  <Button size="icon-sm" variant="ghost" aria-label={`Edit ${r.name}`} onClick={() => setEdit(r)}><Pencil /></Button>
                  <Button size="icon-sm" variant="ghost" aria-label={`Delete ${r.name}`} onClick={() => remove(r)}><Trash2 /></Button>
                </Card>
              </li>
            );
          })}
        </ul>
      )}

      <section>
        <h2 className="mb-2 text-sm font-medium">Ideas</h2>
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {PRESETS.map((p) => (
            <button key={p.name} onClick={() => startFrom(p)} className="rounded-lg border p-3 text-left text-sm transition-colors hover:border-primary/40 hover:bg-muted/40">
              <p className="font-medium">{p.name}</p>
              <p className="text-xs text-muted-foreground">{p.hint}</p>
            </button>
          ))}
        </div>
      </section>

      {edit && <RuleEditor value={edit} onClose={() => setEdit(null)} onSaved={(url) => { setEdit(null); void invalidate('automations'); if (url) setHookUrl(url); }} />}
      <Dialog open={Boolean(hookUrl)} onOpenChange={(o) => !o && setHookUrl(null)}>
        <DialogContent title="Your private webhook URL" description="Copy it now — for your security it is shown only once. You can create a new one at any time, which disables this one.">
          <div className="grid gap-3 text-sm">
            <code className="break-all rounded-lg bg-muted p-3 text-xs">{hookUrl}</code>
            <p className="text-muted-foreground">In n8n, add an <strong>HTTP Request</strong> node: method POST, this URL, JSON body such as <code className="rounded bg-muted px-1">{'{"id": "…", "title": "…", "amount": 12.5, "date": "2026-12-24"}'}</code>. The <code>id</code> prevents duplicates.</p>
          </div>
          <DialogFooter><Button onClick={() => copy(hookUrl!, 'URL copied')}><Copy />Copy URL</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

// ───────────────────────── editor ─────────────────────────
interface PreviewEvent { key: string; title: string; date: string | null; amount: number | null; counterparty: string | null; done: boolean }

function RuleEditor({ value, onClose, onSaved }: { value: Draft; onClose: () => void; onSaved: (hookUrl?: string) => void }) {
  const [r, setR] = React.useState<Draft>(value);
  const [busy, setBusy] = React.useState(false);
  const [preview, setPreview] = React.useState<PreviewEvent[] | null>(null);
  const [previewing, setPreviewing] = React.useState(false);
  const [showSecret, setShowSecret] = React.useState(false);
  const set = (p: Partial<Draft>) => { setR((x) => ({ ...x, ...p })); setPreview(null); };
  const setParam = (p: Partial<TriggerParams>) => set({ params: { ...r.params, ...p } });
  const errors = validateRule(r);
  const fields = FIELDS_FOR[r.trigger];
  const usable = (Object.keys(ACTIONS) as ActionType[]).filter((t) => !ACTIONS[t].for || ACTIONS[t].for!.includes(r.trigger));

  function setTrigger(t: TriggerType) {
    const keepActions = r.actions.filter((a) => !ACTIONS[a.type].for || ACTIONS[a.type].for!.includes(t));
    set({ trigger: t, params: TRIGGERS[t].defaultDays != null ? { days: TRIGGERS[t].defaultDays } : t === 'schedule' ? { every: 'day' } : {}, conditions: r.conditions.filter((c) => FIELDS_FOR[t].includes(c.field)), actions: keepActions.length ? keepActions : [{ type: 'notify' }] });
  }
  const setAction = (i: number, p: Partial<Action>) => set({ actions: r.actions.map((a, k) => (k === i ? { ...a, ...p } : a)) });
  const setCond = (i: number, p: Partial<Condition>) => set({ conditions: r.conditions.map((c, k) => (k === i ? { ...c, ...p } : c)) });

  async function runPreview() {
    setPreviewing(true);
    try {
      const res = await fetch('/api/automations/run', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ preview: { id: r.id, workspace_id: r.workspace_id, name: r.name || 'Preview', trigger: r.trigger, params: r.params, conditions: r.conditions, last_run_at: r.last_run_at ?? null, created_at: r.created_at } }) });
      const j = await res.json();
      if (!res.ok) throw new Error(j.error ?? 'Preview failed');
      setPreview(j.events);
    } catch (e) { toast.error(errorMessage(e)); } finally { setPreviewing(false); }
  }

  async function save(rotateHook = false) {
    if (errors.length) return toast.error(errors[0]);
    setBusy(true);
    try {
      let token: string | null = null;
      const row: Record<string, unknown> = { name: r.name.trim(), workspace_id: r.workspace_id, trigger: r.trigger, params: r.params, conditions: r.conditions, actions: r.actions.map(cleanAction), enabled: r.enabled };
      if (r.trigger === 'webhook' && (!r.hook_token_hash || rotateHook)) { token = newToken(); row.hook_token_hash = await sha256Hex(token); }
      if (r.trigger !== 'webhook') row.hook_token_hash = null;
      const res = r.id ? await supabase().from('automations').update(row).eq('id', r.id) : await supabase().from('automations').insert(row);
      if (res.error) throw res.error;
      toast.success('Automation saved');
      onSaved(token ? `${window.location.origin}/api/automations/hook/${token}` : undefined);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent wide title={r.id ? 'Edit automation' : 'New automation'} description="When something happens → if it matches → do this.">
        <div className="grid max-h-[68vh] gap-4 overflow-y-auto pr-1">
          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Name" htmlFor="a-name"><Input id="a-name" value={r.name} onChange={(e) => set({ name: e.target.value })} placeholder="e.g. Bill reminders" /></Field>
            {!r.id && <WorkspaceSelect id="a-ws" value={r.workspace_id} onChange={(workspace_id) => set({ workspace_id })} />}
          </div>

          <section className="grid gap-2 rounded-lg border p-3">
            <h3 className="text-sm font-medium">1 · When</h3>
            <Select aria-label="Trigger" value={r.trigger} onChange={(e) => setTrigger(e.target.value as TriggerType)}>
              {(Object.keys(TRIGGERS) as TriggerType[]).map((t) => <option key={t} value={t}>{TRIGGERS[t].label}</option>)}
            </Select>
            <p className="text-xs text-muted-foreground">{TRIGGERS[r.trigger].hint}</p>
            {TRIGGERS[r.trigger].defaultDays != null && (
              <label className="flex items-center gap-2 text-sm">N =
                <Input type="number" min={0} max={365} className="w-24" value={r.params.days ?? ''} onChange={(e) => setParam({ days: e.target.value === '' ? undefined : Number(e.target.value) })} aria-label="Days" /> days
              </label>
            )}
            {r.trigger === 'document_added' && (
              <Select aria-label="Document type" value={r.params.doc_type ?? ''} onChange={(e) => setParam({ doc_type: e.target.value as DocumentType | '' })}>
                <option value="">Any type</option>{DOC_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </Select>
            )}
            {r.trigger === 'schedule' && (
              <div className="flex flex-wrap gap-2">
                <Select aria-label="Every" className="w-auto" value={r.params.every ?? 'day'} onChange={(e) => setParam({ every: e.target.value as TriggerParams['every'] })}><option value="day">Every day</option><option value="week">Every week</option><option value="month">Every month</option></Select>
                {r.params.every === 'week' && <Select aria-label="Weekday" className="w-auto" value={r.params.weekday ?? 1} onChange={(e) => setParam({ weekday: Number(e.target.value) })}>{WEEKDAYS.map((w, i) => <option key={w} value={i}>on {w}</option>)}</Select>}
                {r.params.every === 'month' && <Select aria-label="Day of month" className="w-auto" value={r.params.day ?? 1} onChange={(e) => setParam({ day: Number(e.target.value) })}>{Array.from({ length: 28 }, (_, i) => <option key={i} value={i + 1}>on day {i + 1}</option>)}</Select>}
              </div>
            )}
            {r.trigger === 'webhook' && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <KeyRound className="size-3.5" />{r.hook_token_hash ? 'A private URL exists. It is shown only once when created.' : 'A private URL is created when you save.'}
                {r.id && r.hook_token_hash && <Button size="sm" variant="outline" loading={busy} onClick={() => save(true)}>Create new URL</Button>}
              </div>
            )}
          </section>

          <section className="grid gap-2 rounded-lg border p-3">
            <h3 className="text-sm font-medium">2 · Only if <span className="font-normal text-muted-foreground">(optional)</span></h3>
            {!fields.length ? <p className="text-xs text-muted-foreground">No conditions for this trigger.</p> : (
              <>
                {r.conditions.map((c, i) => (
                  <div key={i} className="flex flex-wrap items-center gap-2">
                    <Select aria-label="Field" className="w-auto" value={c.field} onChange={(e) => setCond(i, { field: e.target.value as ConditionField, op: e.target.value === 'amount' ? 'gte' : 'contains' })}>{fields.map((f) => <option key={f} value={f}>{FIELD_LABEL[f]}</option>)}</Select>
                    <Select aria-label="Comparison" className="w-auto" value={c.op} onChange={(e) => setCond(i, { op: e.target.value as ConditionOp })}>
                      {(c.field === 'amount' ? ['gte', 'lte', 'eq'] : ['contains', 'not_contains', 'eq'] as ConditionOp[]).map((o) => <option key={o} value={o}>{OP_LABEL[o as ConditionOp]}</option>)}
                    </Select>
                    <Input aria-label="Value" className="w-40 flex-1" type={c.field === 'amount' ? 'number' : 'text'} value={c.value} onChange={(e) => setCond(i, { value: c.field === 'amount' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value })} />
                    <Button size="icon-sm" variant="ghost" aria-label="Remove condition" onClick={() => set({ conditions: r.conditions.filter((_, k) => k !== i) })}><X /></Button>
                  </div>
                ))}
                {r.conditions.length < 10 && <Button size="sm" variant="ghost" className="w-fit" onClick={() => set({ conditions: [...r.conditions, { field: fields[0], op: fields[0] === 'amount' ? 'gte' : 'contains', value: '' }] })}><Plus />Add condition</Button>}
              </>
            )}
          </section>

          <section className="grid gap-3 rounded-lg border p-3">
            <h3 className="text-sm font-medium">3 · Then</h3>
            {r.actions.map((a, i) => (
              <div key={i} className="grid gap-2 rounded-md bg-muted/40 p-2.5">
                <div className="flex items-center gap-2">
                  <Select aria-label="Action" value={a.type} onChange={(e) => setAction(i, { type: e.target.value as ActionType })}>{usable.map((t) => <option key={t} value={t}>{ACTIONS[t].label}</option>)}</Select>
                  {r.actions.length > 1 && <Button size="icon-sm" variant="ghost" aria-label="Remove action" onClick={() => set({ actions: r.actions.filter((_, k) => k !== i) })}><X /></Button>}
                </div>
                {(a.type === 'notify' || a.type === 'create_task') && (
                  <Input aria-label="Title" value={a.title ?? ''} onChange={(e) => setAction(i, { title: e.target.value })} placeholder="Title — default: {{title}} · also {{counterparty}} {{amount}} {{date}}" />
                )}
                {a.type === 'create_task' && (
                  <div className="flex flex-wrap gap-2">
                    <Select aria-label="Priority" className="w-auto" value={a.priority ?? 'medium'} onChange={(e) => setAction(i, { priority: e.target.value as Action['priority'] })}>{['low', 'medium', 'high', 'urgent'].map((p) => <option key={p} value={p}>{p} priority</option>)}</Select>
                    <Select aria-label="Due" className="w-auto" value={a.due_in_days == null ? 'event' : String(a.due_in_days)} onChange={(e) => setAction(i, { due_in_days: e.target.value === 'event' ? undefined : Number(e.target.value) })}>
                      <option value="event">due on the event’s date</option><option value="0">due the same day</option><option value="1">due the next day</option><option value="7">due in a week</option>
                    </Select>
                  </div>
                )}
                {(a.type === 'draft_payment_reminder' || a.type === 'draft_cancellation') && (
                  <div className="flex flex-wrap gap-2">
                    <Select aria-label="Language" className="w-auto" value={a.lang ?? 'de'} onChange={(e) => setAction(i, { lang: e.target.value as 'de' | 'en' })}><option value="de">German letter</option><option value="en">English letter</option></Select>
                    {a.type === 'draft_payment_reminder' && <Select aria-label="Stage" className="w-auto" value={a.level ?? 1} onChange={(e) => setAction(i, { level: Number(e.target.value) as 1 | 2 | 3 })}><option value={1}>Friendly reminder</option><option value={2}>First reminder notice</option><option value={3}>Final reminder</option></Select>}
                    <p className="w-full text-xs text-muted-foreground">Drafts are never sent automatically — check and send them from the Drafts tab.</p>
                  </div>
                )}
                {a.type === 'webhook' && (
                  <>
                    <Input aria-label="Webhook URL" value={a.url ?? ''} onChange={(e) => setAction(i, { url: e.target.value })} placeholder="https://your-n8n.example.com/webhook/…" />
                    <p className="text-xs text-muted-foreground">Sends the event (title, date, amount, payee and a link — not your documents) as JSON. Signed with HMAC-SHA256 in the <code>X-LifeOS-Signature</code> header; failed calls are retried after 15 minutes and 1 hour.</p>
                    {r.signing_secret && (
                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <span className="text-muted-foreground">Signing secret:</span>
                        <code className="rounded bg-muted px-1.5 py-0.5">{showSecret ? r.signing_secret : '••••••••••••'}</code>
                        <Button size="icon-sm" variant="ghost" aria-label="Show secret" onClick={() => setShowSecret((v) => !v)}><Eye /></Button>
                        <Button size="icon-sm" variant="ghost" aria-label="Copy secret" onClick={() => copy(r.signing_secret!, 'Secret copied')}><Copy /></Button>
                      </div>
                    )}
                  </>
                )}
              </div>
            ))}
            {r.actions.length < 5 && <Button size="sm" variant="ghost" className="w-fit" onClick={() => set({ actions: [...r.actions, { type: 'notify' }] })}><Plus />Add action</Button>}
          </section>

          <section className="grid gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Button size="sm" variant="outline" onClick={runPreview} loading={previewing} disabled={r.trigger === 'webhook'}><Eye />Test — what would happen now?</Button>
              <span className="text-xs text-muted-foreground">Nothing is changed by a test.</span>
            </div>
            {preview && (preview.length === 0 ? <p className="text-sm text-muted-foreground">Nothing matches right now.</p> : (
              <ul className="space-y-1 text-sm">
                {preview.map((e) => (
                  <li key={e.key} className="flex items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{e.title}</span>
                    {e.amount != null && <span className="tabular-nums text-muted-foreground">{fmtMoney(e.amount)}</span>}
                    {e.date && <span className="text-xs text-muted-foreground">{fmtDate(e.date)}</span>}
                    {e.done ? <Badge>already done</Badge> : <Badge tone="success">would run</Badge>}
                  </li>
                ))}
              </ul>
            ))}
            {errors.length > 0 && <ul className="text-xs text-destructive">{errors.map((e) => <li key={e}>{e}</li>)}</ul>}
          </section>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={() => save()} loading={busy} disabled={errors.length > 0}>Save</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Keep only the settings that belong to the action type. */
function cleanAction(a: Action): Action {
  switch (a.type) {
    case 'notify': return { type: 'notify', ...(a.title?.trim() ? { title: a.title.trim() } : {}) };
    case 'create_task': return { type: 'create_task', ...(a.title?.trim() ? { title: a.title.trim() } : {}), priority: a.priority ?? 'medium', ...(a.due_in_days != null ? { due_in_days: a.due_in_days } : {}) };
    case 'draft_payment_reminder': return { type: a.type, lang: a.lang ?? 'de', level: a.level ?? 1 };
    case 'draft_cancellation': return { type: a.type, lang: a.lang ?? 'de' };
    case 'webhook': return { type: 'webhook', url: (a.url ?? '').trim() };
  }
}
