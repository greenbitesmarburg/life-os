'use client';
/**
 * Personal assistant (Phase 2 · increment 3). Briefings and common questions are computed in the browser from the
 * user's own records — no AI needed. Free-form questions go to the AI only with the separate assistant consent.
 * Anything the assistant proposes to create is shown as an editable card and only saved when the user confirms.
 */
import * as React from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { addDays, subDays } from 'date-fns';
import { toast } from 'sonner';
import { AlertTriangle, CalendarDays, Check, CheckSquare, ChevronRight, Mic, MicOff, Moon, Send, ShieldCheck, Sparkles, Sun, TrendingUp, Wallet, X } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import { useAllPaid } from '@/lib/hooks';
import { isEnabled } from '@/lib/features';
import { cn, errorMessage } from '@/lib/utils';
import { iso, today } from '@/lib/domain/dates';
import { fmtMoney } from '@/lib/domain/money';
import { totalBalance } from '@/lib/domain/insights';
import {
  answerQuestion, buildBriefing, compactContext, isQuestion, proposeActions,
  type ActionType, type Briefing, type BriefingType, type BriefItem, type Lang, type ProposedAction, type Snapshot,
} from '@/lib/domain/assistant';
import type { Budget, CalEvent, Contact, Contract, Habit, HabitLog, OwnedItem, RecurringTransaction, Task, Transaction } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogFooter, SheetContent } from '@/components/ui/dialog';
import { Input, Select } from '@/components/ui/form';
import { Badge } from '@/components/ui/misc';
import { useAiStatus } from '@/components/ai';

// ───────────────────────── open the panel from anywhere ─────────────────────────

type OpenArg = { ask?: string; briefing?: BriefingType } | undefined;
const Ctx = React.createContext<{ open: (a?: OpenArg) => void; enabled: boolean }>({ open: () => undefined, enabled: false });
export const useAssistant = () => React.useContext(Ctx);

export function AssistantProvider({ children }: { children: React.ReactNode }) {
  const enabled = isEnabled('assistant');
  const [state, setState] = React.useState<{ open: boolean; arg?: OpenArg; n: number }>({ open: false, n: 0 });
  const open = React.useCallback((arg?: OpenArg) => setState((s) => ({ open: true, arg, n: s.n + 1 })), []);
  React.useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') { e.preventDefault(); setState((s) => ({ open: !s.open, n: s.n + 1 })); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [enabled]);
  return (
    <Ctx.Provider value={{ open, enabled }}>
      {children}
      {enabled && (
        <Dialog open={state.open} onOpenChange={(o) => setState((s) => ({ ...s, open: o }))}>
          {state.open && <AssistantSheet arg={state.arg} nonce={state.n} />}
        </Dialog>
      )}
    </Ctx.Provider>
  );
}

export function AssistantButton() {
  const { open, enabled } = useAssistant();
  if (!enabled) return null;
  return (
    <button onClick={() => open()} className="flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground" aria-label="Assistant (⌘J)" title="Assistant (⌘J)">
      <Sparkles className="size-[18px] text-lavender" />
    </button>
  );
}

// ───────────────────────── data ─────────────────────────

function useSnapshot(): { snapshot: Snapshot | null; hrefOf: (id: string) => string | null } {
  const { workspaces, scope, categories, accounts } = useApp();
  const recent = React.useMemo(() => iso(subDays(today(), 35)), []);
  const evFrom = React.useMemo(() => subDays(today(), 7).toISOString(), []);
  const evTo = React.useMemo(() => addDays(today(), 60).toISOString(), []);
  const since = React.useMemo(() => iso(new Date(today().getFullYear(), today().getMonth() - 2, 1)), []);
  const tasks = useRows<Task>('tasks', { key: `assistant:${recent}`, build: (q) => q.is('parent_id', null).or(`status.neq.done,completed_at.gte.${recent}`).order('due_at', { ascending: true, nullsFirst: false }).limit(1000) });
  const events = useRows<CalEvent>('events', { key: `range:${evFrom}:${evTo}`, build: (q) => q.lte('start_at', evTo).or(`recurrence.not.is.null,end_at.gte.${evFrom},start_at.gte.${evFrom}`) });
  const txs = useRows<Transaction>('transactions', { key: `assistant:${since}`, paged: true, build: (q) => q.or(`status.eq.open,booking_date.gte.${since},paid_at.gte.${since}`).order('booking_date', { ascending: false }).order('id') });
  const recurring = useRows<RecurringTransaction>('recurring_transactions', { build: (q) => q.eq('active', true) });
  const contracts = useRows<Contract>('contracts', { build: (q) => q.in('status', ['active', 'cancellation_planned', 'cancellation_sent']) });
  const budgets = useRows<Budget>('budgets');
  const paid = useAllPaid();
  // life module (migration 007): optional — an error (e.g. table missing) just means "no data"
  const life = isEnabled('life');
  const habitSince = React.useMemo(() => iso(subDays(today(), 60)), []);
  const contacts = useRows<Contact>('contacts', { enabled: life, build: (q) => q.eq('archived', false) }, { shouldRetryOnError: false });
  const items = useRows<OwnedItem>('owned_items', { enabled: life, build: (q) => q.eq('archived', false) }, { shouldRetryOnError: false });
  const habits = useRows<Habit>('habits', { enabled: life, build: (q) => q.eq('archived', false) }, { shouldRetryOnError: false });
  const logs = useRows<HabitLog>('habit_logs', { enabled: life, key: `assistant:${habitSince}`, build: (q) => q.gte('day', habitSince).limit(5000) }, { shouldRetryOnError: false });
  const lifeReady = !life || ((contacts.data || contacts.error) && (items.data || items.error) && (habits.data || habits.error) && (logs.data || logs.error));

  const snapshot = React.useMemo<Snapshot | null>(() => {
    if (!tasks.data || !events.data || !txs.data || !recurring.data || !contracts.data || !budgets.data || !lifeReady) return null;
    const habitDays: Record<string, string[]> = {};
    for (const l of logs.data ?? []) (habitDays[l.habit_id] ??= []).push(l.day);
    const balance = paid.data ? totalBalance(accounts.filter((a) => scope.includes(a.workspace_id) && !a.archived).map((a) => Number(a.opening_balance)), paid.data) : null;
    return {
      workspaces: workspaces.filter((w) => scope.includes(w.id)).map((w) => ({ id: w.id, name: w.name, kind: w.kind })),
      tasks: tasks.data, events: events.data, transactions: txs.data, recurring: recurring.data, contracts: contracts.data, budgets: budgets.data,
      categories, balance,
      contacts: contacts.data ?? [], items: items.data ?? [], habits: habits.data ?? [], habitDays,
    };
  }, [tasks.data, events.data, txs.data, recurring.data, contracts.data, budgets.data, paid.data, accounts, categories, workspaces, scope, lifeReady, contacts.data, items.data, habits.data, logs.data]);

  const hrefOf = React.useCallback((id: string) => {
    if (!snapshot) return null;
    if (snapshot.tasks.some((t) => t.id === id)) return `/tasks?open=${id}`;
    const tx = snapshot.transactions.find((t) => t.id === id);
    if (tx) return tx.status === 'open' ? `/finance?tab=open&open=${id}` : `/finance?tab=transactions&open=${id}`;
    if (snapshot.contracts.some((c) => c.id === id)) return `/contracts?open=${id}`;
    const ev = snapshot.events.find((e) => e.id === id);
    if (ev) return `/calendar?date=${ev.start_at.slice(0, 10)}`;
    if (snapshot.recurring.some((r) => r.id === id)) return '/finance?tab=recurring';
    if (snapshot.contacts?.some((c) => c.id === id)) return `/life?tab=people&open=${id}`;
    if (snapshot.items?.some((c) => c.id === id)) return `/life?tab=things&open=${id}`;
    return null;
  }, [snapshot]);
  return { snapshot, hrefOf };
}

// ───────────────────────── panel ─────────────────────────

type Msg =
  | { id: number; role: 'user'; text: string }
  | { id: number; role: 'answer'; text: string; items: BriefItem[]; provider: string; sources?: string[]; confidence?: number }
  | { id: number; role: 'briefing'; briefing: Briefing; summary?: string; summarizing?: boolean }
  | { id: number; role: 'actions'; actions: ProposedAction[]; provider: string }
  | { id: number; role: 'note'; text: string; tone?: 'warn' | 'info'; consent?: boolean };
type NewMsg = Msg extends infer M ? (M extends Msg ? Omit<M, 'id'> : never) : never;
type Turn = { role: 'user' | 'assistant'; text: string };

const LANG_KEY = 'lifeos.assistant.lang';
const VOICE_KEY = 'lifeos.assistant.voice-notice';
const store = { get: (k: string) => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } } };

function AssistantSheet({ arg, nonce }: { arg?: OpenArg; nonce: number }) {
  const { profile, workspaces, defaultWorkspaceId, categories } = useApp();
  const ai = useAiStatus();
  const { snapshot, hrefOf } = useSnapshot();
  const [lang, setLangState] = React.useState<Lang>(() => (store.get(LANG_KEY) === 'de' ? 'de' : (store.get(LANG_KEY) === 'en' ? 'en' : (typeof navigator !== 'undefined' && navigator.language.startsWith('de') ? 'de' : 'en'))));
  const setLang = (l: Lang) => { setLangState(l); store.set(LANG_KEY, l); };
  const [msgs, setMsgs] = React.useState<Msg[]>([]);
  const [input, setInput] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  const [consentOpen, setConsentOpen] = React.useState(false);
  const pending = React.useRef<string | null>(null);
  const nextId = React.useRef(1);
  const endRef = React.useRef<HTMLDivElement>(null);
  const L = (en: string, de: string) => (lang === 'de' ? de : en);
  const aiAllowed = Boolean(profile.ai_consent && profile.ai_assistant_consent_at && ai.data?.configured);

  const push = React.useCallback((m: NewMsg) => setMsgs((list) => [...list, { ...m, id: nextId.current++ } as Msg]), []);
  React.useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' }); }, [msgs]);

  const briefing = React.useCallback((type: BriefingType) => {
    if (!snapshot) return;
    push({ role: 'briefing', briefing: buildBriefing(snapshot, type, lang) });
  }, [snapshot, lang, push]);

  async function callAi(body: Record<string, unknown>) {
    const r = await fetch('/api/assistant', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error(j.error ?? 'Assistant unavailable'), { code: j.code });
    return j;
  }

  async function ask(text: string) {
    const q = text.trim();
    if (!q || !snapshot) return;
    push({ role: 'user', text: q });
    setInput('');
    if (!isQuestion(q)) {
      const ctx = { workspaces: workspaces.map((w) => ({ id: w.id, name: w.name })), currentWorkspaceId: defaultWorkspaceId, categories };
      const actions = proposeActions(q, ctx);
      if (actions.length) return push({ role: 'actions', actions, provider: 'rules' });
    }
    const local = answerQuestion(q, snapshot, lang);
    if (local) return push({ role: 'answer', text: local.text, items: local.items, provider: 'rules' });
    if (!aiAllowed) {
      if (!ai.data?.configured) return push({ role: 'note', tone: 'info', text: L('I can answer questions about overdue items, your agenda, spending, income, open bills, your balance, contract deadlines and scheduling conflicts. Free-form questions need an AI provider on the server.', 'Ich beantworte Fragen zu Überfälligem, Terminen, Ausgaben, Einnahmen, offenen Rechnungen, Kontostand, Kündigungsfristen und Terminkonflikten. Für freie Fragen braucht der Server einen KI-Anbieter.') });
      pending.current = q;
      return push({ role: 'note', tone: 'info', consent: true, text: L('That question needs the AI. Allow the assistant to send a summary of your records to the AI provider?', 'Für diese Frage brauche ich die KI. Darf der Assistent eine Zusammenfassung deiner Daten an den KI-Anbieter senden?') });
    }
    await askAi(q);
  }

  async function askAi(q: string) {
    if (!snapshot) return;
    setBusy(true);
    try {
      const history = msgs.flatMap((m): Turn[] => (m.role === 'user' ? [{ role: 'user', text: m.text.slice(0, 500) }] : m.role === 'answer' ? [{ role: 'assistant', text: m.text.slice(0, 500) }] : [])).slice(-6);
      const j = await callAi({ mode: 'ask', lang, question: q, context: compactContext(snapshot), history });
      push({ role: 'answer', text: j.answer, items: [], provider: j.provider, sources: j.sources, confidence: j.confidence });
      if (j.actions?.length) {
        push({ role: 'actions', provider: j.provider, actions: j.actions.map((a: Omit<ProposedAction, 'id' | 'priority' | 'confidence' | 'category_name'>, i: number) => ({ ...a, id: `ai${i}-${Date.now().toString(36)}`, workspace_id: a.workspace_id ?? defaultWorkspaceId, category_name: null, priority: 'medium', confidence: 0.6 })) });
      }
    } catch (e) {
      const code = (e as { code?: string }).code;
      push({ role: 'note', tone: 'warn', consent: code === 'consent', text: errorMessage(e) });
    } finally { setBusy(false); }
  }

  async function summarize(id: number, b: Briefing) {
    setMsgs((l) => l.map((m) => (m.id === id && m.role === 'briefing' ? { ...m, summarizing: true } : m)));
    try {
      const data = { title: b.title, headline: b.headline, sections: b.sections.map((s) => ({ title: s.title, note: s.note, items: s.items.map((i) => [i.text, i.sub].filter(Boolean).join(' — ')) })) };
      const j = await callAi({ mode: 'narrate', lang, context: data });
      setMsgs((l) => l.map((m) => (m.id === id && m.role === 'briefing' ? { ...m, summary: j.summary, summarizing: false } : m)));
    } catch (e) {
      setMsgs((l) => l.map((m) => (m.id === id && m.role === 'briefing' ? { ...m, summarizing: false } : m)));
      toast.error(errorMessage(e));
    }
  }

  // open with a question or a briefing (command palette, shortcuts)
  const handled = React.useRef(-1);
  React.useEffect(() => {
    if (!snapshot || handled.current === nonce) return;
    handled.current = nonce;
    if (arg?.ask) void ask(arg.ask);
    else if (arg?.briefing) briefing(arg.briefing);
    else if (!msgs.length) briefing(new Date().getHours() >= 18 ? 'evening' : 'daily');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [snapshot, nonce]);

  const chips: { label: string; icon: React.ReactNode; run: () => void }[] = [
    { label: L('Morning briefing', 'Morgenbriefing'), icon: <Sun />, run: () => briefing('daily') },
    { label: L('Evening review', 'Abendrückblick'), icon: <Moon />, run: () => briefing('evening') },
    { label: L('Weekly review', 'Wochenrückblick'), icon: <CalendarDays />, run: () => briefing('weekly') },
    { label: L('Monthly summary', 'Monatsübersicht'), icon: <TrendingUp />, run: () => briefing('monthly') },
    { label: L('Overdue', 'Überfällig'), icon: <AlertTriangle />, run: () => void ask(L("What's overdue?", 'Was ist überfällig?')) },
  ];

  return (
    <SheetContent title={L('Assistant', 'Assistent')} description={aiAllowed ? L('Answers from your records · AI on', 'Antworten aus deinen Daten · KI an') : L('Answers from your records · no AI', 'Antworten aus deinen Daten · ohne KI')} className="md:w-[560px]">
      <div className="flex min-h-full flex-col">
        <div className="mb-3 flex items-center gap-2">
          <div className="flex rounded-lg border p-0.5 text-xs" role="group" aria-label={L('Language', 'Sprache')}>
            {(['en', 'de'] as const).map((l) => (
              <button key={l} onClick={() => setLang(l)} aria-pressed={lang === l} className={cn('rounded-md px-2 py-1 font-medium', lang === l ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted')}>{l.toUpperCase()}</button>
            ))}
          </div>
          {!aiAllowed && ai.data?.configured && <Button size="sm" variant="ghost" className="ml-auto text-lavender" onClick={() => setConsentOpen(true)}><Sparkles />{L('Enable AI answers', 'KI-Antworten erlauben')}</Button>}
        </div>
        <div className="-mx-1 mb-3 flex gap-1.5 overflow-x-auto px-1 pb-1">
          {chips.map((c) => (
            <button key={c.label} onClick={c.run} disabled={!snapshot} className="flex shrink-0 items-center gap-1.5 rounded-full border bg-card px-3 py-1.5 text-xs font-medium hover:bg-muted disabled:opacity-50 [&_svg]:size-3.5 [&_svg]:text-muted-foreground">{c.icon}{c.label}</button>
          ))}
        </div>

        <div className="flex-1 space-y-3" aria-live="polite">
          {!snapshot && <p className="py-10 text-center text-sm text-muted-foreground">{L('Loading your records…', 'Lade deine Daten…')}</p>}
          {msgs.map((m) => {
            switch (m.role) {
              case 'user': return <div key={m.id} className="ml-auto w-fit max-w-[85%] rounded-2xl rounded-br-sm bg-primary px-3.5 py-2 text-sm text-primary-foreground">{m.text}</div>;
              case 'answer': return <AnswerView key={m.id} m={m} lang={lang} hrefOf={hrefOf} />;
              case 'briefing': return <BriefingView key={m.id} b={m.briefing} summary={m.summary} summarizing={m.summarizing} canSummarize={aiAllowed} onSummarize={() => summarize(m.id, m.briefing)} lang={lang} />;
              case 'actions': return <ActionCards key={m.id} actions={m.actions} provider={m.provider} lang={lang} />;
              case 'note': return (
                <div key={m.id} className={cn('rounded-xl border px-3.5 py-2.5 text-sm', m.tone === 'warn' ? 'border-warning/40 bg-warning/5' : 'bg-muted/40')}>
                  <p>{m.text}</p>
                  {m.consent && <Button size="sm" className="mt-2" onClick={() => setConsentOpen(true)}><ShieldCheck />{L('Review & allow', 'Ansehen & erlauben')}</Button>}
                </div>
              );
            }
          })}
          {busy && <div className="flex w-fit items-center gap-2 rounded-2xl bg-muted px-3.5 py-2 text-sm text-muted-foreground"><Sparkles className="size-4 animate-pulse text-lavender" />{L('Thinking…', 'Denke nach…')}</div>}
          <div ref={endRef} />
        </div>

        <Composer lang={lang} value={input} onChange={setInput} onSubmit={() => void ask(input)} disabled={!snapshot || busy} />
      </div>
      <AssistantConsentDialog open={consentOpen} onOpenChange={setConsentOpen} lang={lang} onGranted={() => { const q = pending.current; pending.current = null; if (q) void askAi(q); }} />
    </SheetContent>
  );
}

// ───────────────────────── messages ─────────────────────────

const toneClass = { info: '', good: 'text-success', warn: 'text-warning', bad: 'text-destructive' } as const;

function ItemList({ items }: { items: BriefItem[] }) {
  const router = useRouter();
  return (
    <ul className="divide-y rounded-lg border bg-card">
      {items.map((i, k) => {
        const inner = (
          <>
            <span className={cn('min-w-0 flex-1', i.tone && toneClass[i.tone])}>
              <span className="block truncate">{i.text}</span>
              {i.sub && <span className="block truncate text-xs text-muted-foreground">{i.sub}</span>}
            </span>
            {i.href && <ChevronRight className="size-4 shrink-0 text-muted-foreground" />}
          </>
        );
        return (
          <li key={k}>
            {i.href
              ? <button onClick={() => router.push(i.href!)} className="flex w-full items-center gap-2 px-3 py-2 text-left text-sm hover:bg-muted/60">{inner}</button>
              : <div className="flex items-center gap-2 px-3 py-2 text-sm">{inner}</div>}
          </li>
        );
      })}
    </ul>
  );
}

function ProviderTag({ provider, lang }: { provider: string; lang: Lang }) {
  return provider === 'rules'
    ? <Badge tone="outline">{lang === 'de' ? 'aus deinen Daten' : 'from your records'}</Badge>
    : <Badge tone="lavender"><Sparkles />AI · {provider}</Badge>;
}

function AnswerView({ m, lang, hrefOf }: { m: Extract<Msg, { role: 'answer' }>; lang: Lang; hrefOf: (id: string) => string | null }) {
  const sources = (m.sources ?? []).map((id) => hrefOf(id)).filter((h): h is string => Boolean(h));
  return (
    <div className="max-w-[95%] space-y-2">
      <div className="whitespace-pre-line rounded-2xl rounded-bl-sm bg-muted px-3.5 py-2.5 text-sm">{m.text}</div>
      {m.items.length > 0 && <ItemList items={m.items} />}
      <div className="flex flex-wrap items-center gap-1.5">
        <ProviderTag provider={m.provider} lang={lang} />
        {m.provider !== 'rules' && m.confidence != null && m.confidence < 0.5 && <Badge tone="warn">{lang === 'de' ? 'unsicher – bitte prüfen' : 'low confidence — please check'}</Badge>}
        {[...new Set(sources)].slice(0, 6).map((h, i) => <Link key={h} href={h} className="text-xs text-primary underline-offset-2 hover:underline">{lang === 'de' ? 'Quelle' : 'Source'} {i + 1}</Link>)}
      </div>
    </div>
  );
}

function BriefingView({ b, summary, summarizing, canSummarize, onSummarize, lang }: { b: Briefing; summary?: string; summarizing?: boolean; canSummarize: boolean; onSummarize: () => void; lang: Lang }) {
  return (
    <div className="space-y-3 rounded-2xl border bg-muted/30 p-3.5">
      <div>
        <h3 className="font-semibold">{b.title}</h3>
        <p className="text-sm text-muted-foreground">{b.headline}</p>
      </div>
      {summary && <p className="rounded-lg bg-[color-mix(in_oklab,var(--c-lavender)_10%,transparent)] px-3 py-2 text-sm">{summary}</p>}
      {b.sections.map((s) => (
        <section key={s.key} className="space-y-1.5">
          <div className="flex items-baseline justify-between gap-2"><h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{s.title}</h4>{s.note && <span className="text-xs text-muted-foreground">{s.note}</span>}</div>
          {s.items.length > 0 ? <ItemList items={s.items} /> : null}
        </section>
      ))}
      <div className="flex items-center gap-2">
        <ProviderTag provider="rules" lang={lang} />
        {canSummarize && !summary && <Button size="sm" variant="ghost" className="ml-auto text-lavender" loading={summarizing} onClick={onSummarize}><Sparkles />{lang === 'de' ? 'Mit KI zusammenfassen' : 'Summarise with AI'}</Button>}
      </div>
    </div>
  );
}

// ───────────────────────── proposed records (confirm before saving) ─────────────────────────

const TYPE_ICON: Record<ActionType, React.ReactNode> = { task: <CheckSquare />, event: <CalendarDays />, expense: <Wallet />, income: <Wallet /> };

function ActionCards({ actions, provider, lang }: { actions: ProposedAction[]; provider: string; lang: Lang }) {
  return (
    <div className="space-y-2">
      <p className="text-xs text-muted-foreground">{lang === 'de' ? 'Vorschlag – nichts wird gespeichert, bis du bestätigst.' : 'Proposed — nothing is saved until you confirm.'} <ProviderTag provider={provider} lang={lang} /></p>
      {actions.map((a) => <ActionCard key={a.id} initial={a} lang={lang} />)}
    </div>
  );
}

function ActionCard({ initial, lang }: { initial: ProposedAction; lang: Lang }) {
  const { workspaces, defaultWorkspaceId, categoriesFor, accountsFor } = useApp();
  const invalidate = useInvalidate();
  const [a, setA] = React.useState<ProposedAction>({ ...initial, workspace_id: initial.workspace_id ?? defaultWorkspaceId });
  const [state, setState] = React.useState<'edit' | 'saving' | 'saved' | 'discarded'>('edit');
  const [savedHref, setSavedHref] = React.useState<string | null>(null);
  const L = (en: string, de: string) => (lang === 'de' ? de : en);
  const set = <K extends keyof ProposedAction>(k: K, v: ProposedAction[K]) => setA((x) => ({ ...x, [k]: v }));
  const money = a.type === 'expense' || a.type === 'income';
  const labels: Record<ActionType, string> = { task: L('Task', 'Aufgabe'), event: L('Appointment', 'Termin'), expense: L('Expense', 'Ausgabe'), income: L('Income', 'Einnahme') };

  async function confirm() {
    const ws = a.workspace_id ?? defaultWorkspaceId;
    if (!a.title.trim()) return toast.error(L('Give it a title.', 'Bitte einen Titel angeben.'));
    if (money && (!a.amount || a.amount <= 0)) return toast.error(L('Enter an amount.', 'Bitte einen Betrag eingeben.'));
    if (a.type === 'event' && !a.date) return toast.error(L('Appointments need a date.', 'Termine brauchen ein Datum.'));
    setState('saving');
    try {
      const db = supabase();
      const startAt = a.date ? new Date(`${a.date}T${a.time ?? '00:00'}:00`).toISOString() : null;
      let id: string, href: string;
      if (a.type === 'task') {
        const r = await db.from('tasks').insert({ workspace_id: ws, title: a.title.trim(), due_at: startAt, due_all_day: !a.time, priority: a.priority }).select('id').single();
        if (r.error) throw r.error; id = r.data.id; href = `/tasks?open=${id}`;
      } else if (a.type === 'event') {
        const r = await db.from('events').insert({ workspace_id: ws, title: a.title.trim(), start_at: startAt, end_at: a.time ? new Date(new Date(startAt!).getTime() + 3600_000).toISOString() : null, all_day: !a.time }).select('id').single();
        if (r.error) throw r.error; id = r.data.id; href = `/calendar?date=${a.date}`;
      } else {
        const date = a.date ?? iso(today());
        const future = date > iso(today());
        const category = a.category_name ? categoriesFor(ws, 'finance', a.type).find((c) => c.name === a.category_name) ?? null : null;
        const r = await db.from('transactions').insert({
          workspace_id: ws, kind: a.type, status: future ? 'open' : 'paid', amount: a.amount, booking_date: future ? iso(today()) : date, due_date: future ? date : null,
          counterparty: a.counterparty, description: a.title.trim(), category_id: category?.id ?? null, account_id: accountsFor(ws)[0]?.id ?? null, source: 'manual',
        }).select('id').single();
        if (r.error) throw r.error; id = r.data.id; href = future ? `/finance?tab=open&open=${id}` : `/finance?tab=transactions&open=${id}`;
      }
      void invalidate('tasks', 'events', 'transactions');
      setSavedHref(href); setState('saved');
      toast.success(`${labels[a.type]} ${L('created', 'angelegt')}`);
    } catch (e) {
      setState('edit');
      toast.error(errorMessage(e));
    }
  }

  if (state === 'discarded') return <p className="text-xs text-muted-foreground line-through">{a.title}</p>;
  if (state === 'saved') return (
    <div className="flex items-center gap-2 rounded-xl border border-success/40 bg-success/5 px-3 py-2 text-sm">
      <Check className="size-4 text-success" /><span className="min-w-0 flex-1 truncate">{labels[a.type]}: {a.title}</span>
      {savedHref && <Link href={savedHref} className="text-xs text-primary hover:underline">{L('Open', 'Öffnen')}</Link>}
    </div>
  );
  return (
    <div className="space-y-2 rounded-xl border bg-card p-3">
      <div className="flex items-center gap-2 [&_svg]:size-4 [&_svg]:text-muted-foreground">
        {TYPE_ICON[a.type]}
        <Select value={a.type} onChange={(e) => set('type', e.target.value as ActionType)} className="h-8 w-auto text-xs" aria-label={L('Type', 'Art')}>
          {(Object.keys(labels) as ActionType[]).map((t) => <option key={t} value={t}>{labels[t]}</option>)}
        </Select>
        {workspaces.length > 1 && (
          <Select value={a.workspace_id ?? ''} onChange={(e) => set('workspace_id', e.target.value)} className="h-8 w-auto min-w-0 flex-1 text-xs" aria-label="Workspace">
            {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
          </Select>
        )}
      </div>
      <Input value={a.title} onChange={(e) => set('title', e.target.value)} aria-label={L('Title', 'Titel')} className="h-9" />
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
        <Input type="date" value={a.date ?? ''} onChange={(e) => set('date', e.target.value || null)} aria-label={L('Date', 'Datum')} className="h-9" />
        {!money && <Input type="time" value={a.time ?? ''} onChange={(e) => set('time', e.target.value || null)} aria-label={L('Time', 'Uhrzeit')} className="h-9" />}
        {money && <Input type="number" inputMode="decimal" step="0.01" min="0" value={a.amount ?? ''} onChange={(e) => set('amount', e.target.value ? Number(e.target.value) : null)} aria-label={L('Amount', 'Betrag')} placeholder="€" className="h-9" />}
        {money && <Input value={a.counterparty ?? ''} onChange={(e) => set('counterparty', e.target.value || null)} placeholder={L('Payee', 'Empfänger')} aria-label={L('Payee', 'Empfänger')} className="col-span-2 h-9 sm:col-span-1" />}
      </div>
      {money && a.amount ? <p className="text-xs text-muted-foreground">{a.date && a.date > iso(today()) ? L(`Saved as open, due ${a.date}`, `Wird als offen gespeichert, fällig ${a.date}`) : L('Saved as paid', 'Wird als bezahlt gespeichert')} · {fmtMoney(a.amount)}</p> : null}
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={() => setState('discarded')}><X />{L('Discard', 'Verwerfen')}</Button>
        <Button size="sm" onClick={confirm} loading={state === 'saving'}><Check />{L('Confirm', 'Bestätigen')}</Button>
      </div>
    </div>
  );
}

// ───────────────────────── input with voice ─────────────────────────

type Recognition = { lang: string; interimResults: boolean; continuous: boolean; start(): void; stop(): void; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; onerror: ((e: { error: string }) => void) | null };

function Composer({ lang, value, onChange, onSubmit, disabled }: { lang: Lang; value: string; onChange: (v: string) => void; onSubmit: () => void; disabled: boolean }) {
  const [listening, setListening] = React.useState(false);
  const [notice, setNotice] = React.useState(false);
  const rec = React.useRef<Recognition | null>(null);
  const L = (en: string, de: string) => (lang === 'de' ? de : en);
  const Speech = typeof window !== 'undefined' ? ((window as unknown as { SpeechRecognition?: new () => Recognition; webkitSpeechRecognition?: new () => Recognition }).SpeechRecognition ?? (window as unknown as { webkitSpeechRecognition?: new () => Recognition }).webkitSpeechRecognition) : undefined;

  function start() {
    if (!Speech) return;
    if (!store.get(VOICE_KEY)) { setNotice(true); return; }
    const r = new Speech();
    r.lang = lang === 'de' ? 'de-DE' : 'en-GB';
    r.interimResults = true; r.continuous = false;
    r.onresult = (e) => onChange(Array.from(e.results).map((x) => x[0].transcript).join(''));
    r.onend = () => setListening(false);
    r.onerror = (e) => { setListening(false); if (e.error !== 'aborted' && e.error !== 'no-speech') toast.error(L('Voice input failed', 'Spracheingabe fehlgeschlagen')); };
    rec.current = r; setListening(true); r.start();
  }
  React.useEffect(() => () => rec.current?.stop(), []);

  return (
    <div className="sticky bottom-0 -mx-5 mt-4 border-t bg-card px-5 pt-3">
      {notice && (
        <div className="mb-2 rounded-lg bg-muted/60 p-3 text-xs">
          <p>{L('Voice input uses your browser’s speech recognition. In Chrome and Edge the audio is processed by the browser vendor’s servers (e.g. Google); Safari may process it on your device. Only the recognised text is used here.', 'Die Spracheingabe nutzt die Spracherkennung deines Browsers. In Chrome und Edge wird das Audio auf Servern des Browser-Herstellers (z. B. Google) verarbeitet; Safari kann es auf dem Gerät verarbeiten. Hier wird nur der erkannte Text verwendet.')}</p>
          <div className="mt-2 flex justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => setNotice(false)}>{L('Cancel', 'Abbrechen')}</Button>
            <Button size="sm" onClick={() => { store.set(VOICE_KEY, '1'); setNotice(false); setTimeout(start, 0); }}>{L('OK, use voice', 'OK, Sprache nutzen')}</Button>
          </div>
        </div>
      )}
      <form onSubmit={(e) => { e.preventDefault(); if (!disabled) onSubmit(); }} className="flex items-center gap-2">
        <Input value={value} onChange={(e) => onChange(e.target.value)} placeholder={L('Ask or add: “What’s due this week?” · “Dentist Friday 10:00”', 'Frag oder füge hinzu: „Was ist diese Woche fällig?“ · „Zahnarzt Freitag 10 Uhr“')} aria-label={L('Message', 'Nachricht')} className="h-10 flex-1" />
        {Speech && (
          <Button type="button" size="icon" variant={listening ? 'destructive' : 'outline'} onClick={() => (listening ? rec.current?.stop() : start())} aria-label={listening ? L('Stop voice input', 'Spracheingabe stoppen') : L('Voice input', 'Spracheingabe')}>
            {listening ? <MicOff /> : <Mic />}
          </Button>
        )}
        <Button type="submit" size="icon" disabled={disabled || !value.trim()} aria-label={L('Send', 'Senden')}><Send /></Button>
      </form>
      <p className="py-2 text-[11px] text-muted-foreground">{L('Lines or “;” create several items at once. ⌘J opens the assistant.', 'Mehrere Zeilen oder „;“ legen mehrere Einträge an. ⌘J öffnet den Assistenten.')}</p>
    </div>
  );
}

// ───────────────────────── separate consent for the assistant ─────────────────────────

export function AssistantConsentDialog({ open, onOpenChange, lang, onGranted }: { open: boolean; onOpenChange: (o: boolean) => void; lang: Lang; onGranted?: () => void }) {
  const { user, profile, refreshProfile } = useApp();
  const ai = useAiStatus();
  const [busy, setBusy] = React.useState(false);
  const L = (en: string, de: string) => (lang === 'de' ? de : en);
  async function grant() {
    setBusy(true);
    const now = new Date().toISOString();
    const { error } = await supabase().from('profiles').update({ ai_assistant_consent_at: now, ...(profile.ai_consent ? {} : { ai_consent: true, ai_consent_at: now }) }).eq('id', user.id);
    setBusy(false);
    if (error) return toast.error(/ai_assistant_consent_at/.test(error.message) ? L('Run database migration 006 first (see DEPLOY.md).', 'Bitte zuerst Datenbank-Migration 006 ausführen (siehe DEPLOY.md).') : error.message);
    await Promise.all([refreshProfile(), ai.mutate()]);
    onOpenChange(false);
    onGranted?.();
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={L('Let the assistant use AI?', 'Darf der Assistent KI nutzen?')} description={L('Optional. Briefings and common questions always work without AI.', 'Optional. Briefings und häufige Fragen funktionieren immer ohne KI.')}>
        <div className="space-y-3 text-sm">
          <p className="flex gap-2"><Sparkles className="mt-0.5 size-4 shrink-0 text-lavender" />{L('For questions the built-in rules can’t answer, the server sends a compact summary of your records in the selected workspaces — open tasks, appointments for the next weeks, open bills, payments of the last two months (payee, amount, date, category), recurring payments, contract deadlines, budgets and your total balance — to', 'Für Fragen, die die eingebauten Regeln nicht beantworten, sendet der Server eine kompakte Zusammenfassung deiner Daten in den gewählten Bereichen – offene Aufgaben, Termine der nächsten Wochen, offene Rechnungen, Zahlungen der letzten zwei Monate (Empfänger, Betrag, Datum, Kategorie), wiederkehrende Zahlungen, Kündigungsfristen, Budgets und deinen Gesamtkontostand – an')} <strong>{ai.data?.model ?? L('the configured AI provider', 'den eingestellten KI-Anbieter')}</strong>.</p>
          <p className="flex gap-2"><ShieldCheck className="mt-0.5 size-4 shrink-0 text-primary" />{L('No documents, files, notes, IBANs or account numbers are sent. The AI can only suggest — anything it proposes to create needs your confirmation. Answers are cached for 30 minutes, usage is counted per day.', 'Keine Dokumente, Dateien, Notizen, IBANs oder Kontonummern werden gesendet. Die KI macht nur Vorschläge – angelegt wird nichts ohne deine Bestätigung. Antworten werden 30 Minuten zwischengespeichert, die Nutzung wird pro Tag gezählt.')}</p>
          <p className="text-muted-foreground">{L('Free tiers of cloud AI providers may use submitted content to improve their products. You can withdraw this at any time in Settings → Privacy & AI.', 'Kostenlose Stufen von Cloud-KI-Anbietern können Inhalte zur Verbesserung ihrer Produkte nutzen. Du kannst das jederzeit unter Einstellungen → Datenschutz & KI widerrufen.')}</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{L('Not now', 'Nicht jetzt')}</Button>
          <Button onClick={grant} loading={busy}><Sparkles />{L('Allow', 'Erlauben')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
