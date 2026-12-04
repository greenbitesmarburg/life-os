'use client';
import * as React from 'react';
import { Archive, Landmark, LifeBuoy, Pencil, PiggyBank, Plus, Target, Trash2, TrendingDown, TrendingUp, Wallet } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import { useAllPaid } from '@/lib/hooks';
import type { BalanceCategory, BalanceItem, BalanceSide, GoalContribution, NetWorthSnapshot, SavingsGoal, Transaction } from '@/lib/types';
import { fmtMoney, parseAmount } from '@/lib/domain/money';
import { fmtDate, iso, today } from '@/lib/domain/dates';
import { accountBalances } from '@/lib/domain/finance';
import { ASSET_CATEGORIES, CATEGORY_LABEL, LIABILITY_CATEGORIES, avgMonthlyExpenses, goalProgress, monthKey, netWorth, payoff } from '@/lib/domain/wealth';
import { isEnabled } from '@/lib/features';
import { cn, colorVar, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input, Select, Textarea } from '@/components/ui/form';
import { Badge, Card, CardHeader, EmptyState, Progress, Skeleton, Stat } from '@/components/ui/misc';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { AccountSelect, MoneyInput, WorkspaceSelect } from '@/components/forms/common';
import { NetWorthChart } from '@/components/charts';

const str = (n: number | null | undefined) => (n == null ? '' : String(n).replace('.', ','));

/** Shown instead of an error when migration 005 hasn't been run on the Supabase project yet. */
export function isMissingTable(e: unknown) {
  const m = errorMessage(e);
  return /does not exist|could not find the table|PGRST205|42P01/i.test(m);
}
export function MigrationNeeded({ file }: { file: string }) {
  return (
    <EmptyState icon={<Landmark />} title="One database update needed"
      body={<>Open Supabase → <strong>SQL Editor</strong>, paste the contents of <code className="rounded bg-muted px-1">supabase/migrations/{file}</code> and click <strong>Run</strong>. Then reload this page.</>} />
  );
}

export function WealthTab({ txs }: { txs: Transaction[] | undefined }) {
  const { accounts, scope, workspaces, defaultWorkspaceId } = useApp();
  const items = useRows<BalanceItem>('balance_items', { build: (q) => q.eq('archived', false).order('value', { ascending: false }) });
  const goals = useRows<SavingsGoal>('savings_goals', { build: (q) => q.eq('archived', false).order('created_at') });
  const contribs = useRows<GoalContribution>('goal_contributions', { paged: true, build: (q) => q.order('contributed_on').order('id') });
  const snaps = useRows<NetWorthSnapshot>('net_worth_snapshots', { build: (q) => q.order('month') });
  const paid = useAllPaid();
  const [editItem, setEditItem] = React.useState<Partial<BalanceItem> | null>(null);
  const [editGoal, setEditGoal] = React.useState<Partial<SavingsGoal> | null>(null);
  const [contribGoal, setContribGoal] = React.useState<SavingsGoal | null>(null);

  const scopedAccounts = accounts.filter((a) => scope.includes(a.workspace_id) && !a.archived);
  const balances = React.useMemo(() => (paid.data ? accountBalances(scopedAccounts, paid.data as Transaction[]) : null), [paid.data, scopedAccounts]);
  const nw = React.useMemo(() => (items.data && balances ? netWorth(items.data, balances.map((b) => b.balance)) : null), [items.data, balances]);

  // record this month's snapshot per workspace (history chart) — only when it changed
  const lastWritten = React.useRef('');
  React.useEffect(() => {
    if (!items.data || !balances || !snaps.data) return;
    const month = monthKey();
    const rows = workspaces.filter((w) => scope.includes(w.id)).map((w) => {
      const n = netWorth(items.data!.filter((i) => i.workspace_id === w.id), balances.filter((b) => b.account.workspace_id === w.id).map((b) => b.balance));
      return { workspace_id: w.id, month, assets: n.assets, liabilities: n.liabilities };
    }).filter((r) => {
      const s = snaps.data!.find((x) => x.workspace_id === r.workspace_id && x.month === month);
      return !s || Number(s.assets) !== r.assets || Number(s.liabilities) !== r.liabilities;
    });
    const sig = JSON.stringify(rows);
    if (!rows.length || sig === lastWritten.current) return;
    lastWritten.current = sig;
    void supabase().from('net_worth_snapshots').upsert(rows.map((r) => ({ ...r, updated_at: new Date().toISOString() })), { onConflict: 'workspace_id,month' }).then(({ error }) => { if (!error) void snaps.mutate(); });
  }, [items.data, balances, snaps.data, workspaces, scope]); // eslint-disable-line react-hooks/exhaustive-deps

  const err = items.error ?? goals.error ?? contribs.error ?? snaps.error ?? paid.error;
  if (err) return isMissingTable(err) ? <MigrationNeeded file="20261204000005_wealth_goals_audit.sql" /> : <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{errorMessage(err)}</p>;
  if (!nw || !balances || !goals.data || !contribs.data || !snaps.data || !txs) return <div className="grid gap-4"><Skeleton className="h-48" /><Skeleton className="h-64" /></div>;

  const history = Object.values(snaps.data.reduce<Record<string, { month: string; net: number }>>((acc, s) => {
    const e = acc[s.month] ?? { month: s.month, net: 0 };
    e.net += Number(s.assets) - Number(s.liabilities);
    acc[s.month] = e;
    return acc;
  }, {})).sort((a, b) => a.month.localeCompare(b.month)).slice(-24);
  const assets = items.data!.filter((i) => i.side === 'asset');
  const debts = items.data!.filter((i) => i.side === 'liability');
  const monthlyDebt = debts.reduce((s, d) => s + Number(d.monthly_payment ?? 0), 0);
  const showGoals = isEnabled('goals');
  const emergency = goals.data.filter((g) => g.kind === 'emergency_fund');
  const others = goals.data.filter((g) => g.kind === 'goal');
  const balanceOfAccount = (id: string | null) => (id ? balances.find((b) => b.account.id === id)?.balance ?? null : null);

  return (
    <div className="grid gap-4">
      {/* net worth */}
      <Card className="overflow-hidden">
        <CardHeader title="Net worth" icon={<Landmark className="size-4" />} subtitle="Everything you own minus everything you owe" />
        <div className="grid gap-4 px-4 pb-4 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
          <div className="grid content-start gap-3">
            <p className={cn('text-4xl font-semibold tracking-tight tabular-nums', nw.net < 0 && 'text-destructive')}>{fmtMoney(nw.net)}</p>
            <div className="grid grid-cols-2 gap-3">
              <Stat label="Assets" value={fmtMoney(nw.assets)} tone="good" />
              <Stat label="Liabilities" value={fmtMoney(nw.liabilities)} tone={nw.liabilities ? 'bad' : 'neutral'} />
            </div>
            {nw.byCategory.length > 0 && (
              <div className="grid gap-1.5 pt-1">
                {nw.byCategory.slice(0, 6).map((c) => (
                  <div key={`${c.side}${c.category}`} className="flex items-center gap-2 text-xs">
                    <span className={cn('size-2 rounded-full', c.side === 'asset' ? 'bg-[var(--c-sage)]' : 'bg-[var(--c-rose)]')} />
                    <span className="min-w-0 flex-1 truncate text-muted-foreground">{c.category}</span>
                    <span className="tabular-nums">{c.side === 'liability' ? '−' : ''}{fmtMoney(c.value)}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="min-w-0">
            {history.length >= 2 ? <NetWorthChart data={history} /> : (
              <div className="grid h-full min-h-32 place-items-center rounded-lg border border-dashed px-4 text-center text-xs text-muted-foreground">
                Your net-worth history builds up month by month — a point is saved each month you open this page.
              </div>
            )}
          </div>
        </div>
      </Card>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* assets */}
        <Card className="overflow-hidden">
          <CardHeader title="Assets" icon={<TrendingUp className="size-4" />} subtitle={fmtMoney(nw.assets)}
            action={<Button size="sm" variant="outline" onClick={() => setEditItem({ side: 'asset', category: 'savings', workspace_id: defaultWorkspaceId })}><Plus />Add</Button>} />
          <ul className="border-t">
            {balances.filter((b) => b.balance !== 0).map((b) => (
              <li key={b.account.id} className="flex items-center gap-3 border-b px-4 py-2.5 text-sm last:border-0">
                <Wallet className="size-4 shrink-0 text-muted-foreground" />
                <div className="min-w-0 flex-1"><p className="truncate">{b.account.name}</p><p className="text-xs text-muted-foreground">Account · balance from your transactions</p></div>
                <span className={cn('tabular-nums', b.balance < 0 && 'text-destructive')}>{fmtMoney(b.balance, b.account.currency)}</span>
              </li>
            ))}
            {assets.map((i) => <ItemRow key={i.id} i={i} onEdit={() => setEditItem(i)} />)}
            {assets.length === 0 && <li className="px-4 py-3 text-xs text-muted-foreground">Add savings, investments, pension, property or a car to see your full picture.</li>}
          </ul>
        </Card>

        {/* liabilities */}
        <Card className="overflow-hidden">
          <CardHeader title="Liabilities" icon={<TrendingDown className="size-4" />} subtitle={`${fmtMoney(nw.liabilities)}${monthlyDebt ? ` · ${fmtMoney(monthlyDebt)} / month in repayments` : ''}`}
            action={<Button size="sm" variant="outline" onClick={() => setEditItem({ side: 'liability', category: 'loan', workspace_id: defaultWorkspaceId })}><Plus />Add</Button>} />
          <ul className="border-t">
            {debts.map((i) => <ItemRow key={i.id} i={i} onEdit={() => setEditItem(i)} />)}
            {debts.length === 0 && <li className="px-4 py-3 text-xs text-muted-foreground">No debts recorded. Add loans, a mortgage, credit cards or leasing to track when they're paid off.</li>}
          </ul>
        </Card>
      </div>

      {showGoals && (
        <>
          <div className="mt-2 flex items-center justify-between gap-2">
            <h2 className="flex items-center gap-2 text-base font-semibold"><Target className="size-4" />Savings goals</h2>
            <Button size="sm" onClick={() => setEditGoal({ kind: 'goal', workspace_id: defaultWorkspaceId })}><Plus />New goal</Button>
          </div>
          <EmergencyFundCard goals={emergency} txs={txs} contribs={contribs.data} balanceOf={balanceOfAccount} onCreate={(g) => setEditGoal(g)} onEdit={setEditGoal} onAdd={setContribGoal} />
          {others.length === 0 ? <EmptyState icon={<PiggyBank />} title="No savings goals yet" body="A holiday, a new laptop, a down payment, a new oven for the café — set a target and a date, and see what you need to put aside each month." /> : (
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
              {others.map((g) => <GoalCard key={g.id} g={g} contribs={contribs.data!} balance={balanceOfAccount(g.account_id)} onEdit={() => setEditGoal(g)} onAdd={() => setContribGoal(g)} />)}
            </div>
          )}
        </>
      )}

      {editItem && <ItemDialog initial={editItem} onClose={() => setEditItem(null)} />}
      {editGoal && <GoalDialog initial={editGoal} onClose={() => setEditGoal(null)} />}
      {contribGoal && <ContributionDialog goal={contribGoal} onClose={() => setContribGoal(null)} />}
    </div>
  );
}

function ItemRow({ i, onEdit }: { i: BalanceItem; onEdit: () => void }) {
  const p = i.side === 'liability' ? payoff(Number(i.value), i.monthly_payment, i.interest_rate) : null;
  return (
    <li className="flex items-center gap-3 border-b px-4 py-2.5 text-sm last:border-0">
      {i.side === 'asset' ? <PiggyBank className="size-4 shrink-0 text-muted-foreground" /> : <Landmark className="size-4 shrink-0 text-muted-foreground" />}
      <div className="min-w-0 flex-1">
        <p className="truncate">{i.name}</p>
        <p className="text-xs text-muted-foreground">
          {CATEGORY_LABEL[i.category]}
          {i.interest_rate != null && ` · ${str(i.interest_rate)} %`}
          {i.side === 'liability' && i.monthly_payment ? (p ? ` · paid off ${fmtDate(p.date, 'MMM yyyy')} (${fmtMoney(p.interest)} interest)` : ' · payment doesn\'t cover the interest') : ''}
          {i.side === 'asset' && ` · valued ${fmtDate(i.valued_at)}`}
        </p>
      </div>
      <span className="tabular-nums">{i.side === 'liability' ? '−' : ''}{fmtMoney(i.value, i.currency)}</span>
      <Button size="icon-sm" variant="ghost" onClick={onEdit} aria-label={`Edit ${i.name}`}><Pencil /></Button>
    </li>
  );
}

function GoalRing({ pct, color }: { pct: number; color: string }) {
  const r = 26, c = 2 * Math.PI * r;
  return (
    <div className="relative grid size-16 shrink-0 place-items-center" role="img" aria-label={`${Math.round(pct * 100)} % saved`}>
      <svg viewBox="0 0 64 64" className="absolute inset-0 -rotate-90">
        <circle cx="32" cy="32" r={r} fill="none" stroke="var(--muted)" strokeWidth="6" />
        <circle cx="32" cy="32" r={r} fill="none" stroke={colorVar(color)} strokeWidth="6" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - pct)} className="transition-[stroke-dashoffset] duration-700 ease-out motion-reduce:transition-none" />
      </svg>
      <span className="text-xs font-semibold tabular-nums">{Math.round(pct * 100)}%</span>
    </div>
  );
}

const STATE_BADGE = { done: ['success', 'Reached'], on_track: ['sage', 'On track'], behind: ['warn', 'Behind'], overdue: ['danger', 'Date passed'], no_date: ['default', 'No date'] } as const;

function GoalCard({ g, contribs, balance, onEdit, onAdd }: { g: SavingsGoal; contribs: GoalContribution[]; balance: number | null; onEdit: () => void; onAdd: () => void }) {
  const p = goalProgress(g, contribs, balance);
  const [tone, label] = STATE_BADGE[p.state];
  return (
    <Card className="p-4">
      <div className="flex items-start gap-3">
        <GoalRing pct={p.pct} color={g.color} />
        <div className="min-w-0 flex-1">
          <p className="truncate font-medium">{g.name}</p>
          <p className="text-sm tabular-nums">{fmtMoney(p.saved)} <span className="text-muted-foreground">of {fmtMoney(g.target_amount)}</span></p>
          <Badge tone={tone} className="mt-1">{label}</Badge>
        </div>
        <Button size="icon-sm" variant="ghost" onClick={onEdit} aria-label={`Edit ${g.name}`}><Pencil /></Button>
      </div>
      <p className="mt-3 text-xs text-muted-foreground">
        {p.achieved ? 'Target reached — well done.' : <>
          {g.target_date && <>By {fmtDate(g.target_date)}{p.monthlyNeeded != null && <> · needs <strong className="font-medium text-foreground">{fmtMoney(p.monthlyNeeded)}/month</strong></>}. </>}
          {p.pace > 0 ? <>You're saving ~{fmtMoney(p.pace)}/month{p.eta && <>, reaching it around {fmtDate(p.eta, 'MMM yyyy')}</>}.</> : g.account_id ? 'Follows the linked account balance.' : 'No money added in the last 3 months.'}
        </>}
      </p>
      {!g.account_id && !p.achieved && <Button size="sm" variant="outline" className="mt-3 w-full" onClick={onAdd}><Plus />Add money</Button>}
    </Card>
  );
}

function EmergencyFundCard({ goals, txs, contribs, balanceOf, onCreate, onEdit, onAdd }: {
  goals: SavingsGoal[]; txs: Transaction[]; contribs: GoalContribution[]; balanceOf: (id: string | null) => number | null;
  onCreate: (g: Partial<SavingsGoal>) => void; onEdit: (g: SavingsGoal) => void; onAdd: (g: SavingsGoal) => void;
}) {
  const { workspaces, scope, defaultWorkspaceId, workspace } = useApp();
  const ws = workspace(defaultWorkspaceId);
  const wsTx = txs.filter((t) => t.workspace_id === defaultWorkspaceId);
  const monthly = avgMonthlyExpenses(wsTx);
  const months = ws?.kind === 'business' ? 3 : 6;
  if (goals.length === 0) {
    return (
      <Card className="flex flex-wrap items-center gap-3 border-dashed p-4">
        <LifeBuoy className="size-5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1 text-sm">
          <p className="font-medium">Emergency fund{workspaces.filter((w) => scope.includes(w.id)).length > 1 && ws ? ` · ${ws.name}` : ''}</p>
          <p className="text-xs text-muted-foreground">{monthly > 0 ? <>You spend about {fmtMoney(monthly)} a month. A common rule is {months} months of expenses: <strong className="font-medium text-foreground">{fmtMoney(monthly * months)}</strong>.</> : 'A buffer for surprises — commonly 3–6 months of expenses.'}</p>
        </div>
        <Button size="sm" onClick={() => onCreate({ kind: 'emergency_fund', name: 'Emergency fund', workspace_id: defaultWorkspaceId, target_amount: monthly > 0 ? Math.ceil((monthly * months) / 100) * 100 : undefined, color: 'sky' })}>Set up</Button>
      </Card>
    );
  }
  return (
    <div className="grid gap-3 md:grid-cols-2">
      {goals.map((g) => {
        const p = goalProgress(g, contribs, balanceOf(g.account_id));
        const m = avgMonthlyExpenses(txs.filter((t) => t.workspace_id === g.workspace_id));
        return (
          <Card key={g.id} className="flex items-center gap-4 p-4">
            <GoalRing pct={p.pct} color={g.color} />
            <div className="min-w-0 flex-1">
              <p className="flex items-center gap-1.5 font-medium"><LifeBuoy className="size-4" />{g.name}<span className="text-xs font-normal text-muted-foreground">· {workspace(g.workspace_id)?.name}</span></p>
              <p className="text-sm tabular-nums">{fmtMoney(p.saved)} <span className="text-muted-foreground">of {fmtMoney(g.target_amount)}</span></p>
              <p className="text-xs text-muted-foreground">{m > 0 ? `Covers ${(p.saved / m).toFixed(1).replace('.', ',')} months of spending (≈ ${fmtMoney(m)}/month).` : 'Add expenses to see how many months it covers.'}</p>
            </div>
            <div className="flex flex-col gap-1">
              <Button size="icon-sm" variant="ghost" onClick={() => onEdit(g)} aria-label="Edit emergency fund"><Pencil /></Button>
              {!g.account_id && <Button size="icon-sm" variant="ghost" onClick={() => onAdd(g)} aria-label="Add money"><Plus /></Button>}
            </div>
          </Card>
        );
      })}
    </div>
  );
}

function ItemDialog({ initial, onClose }: { initial: Partial<BalanceItem>; onClose: () => void }) {
  const invalidate = useInvalidate();
  const editing = Boolean(initial.id);
  const [ws, setWs] = React.useState(initial.workspace_id ?? '');
  const [side, setSide] = React.useState<BalanceSide>(initial.side ?? 'asset');
  const [category, setCategory] = React.useState<BalanceCategory>(initial.category ?? 'other');
  const [name, setName] = React.useState(initial.name ?? '');
  const [value, setValue] = React.useState(str(initial.value));
  const [rate, setRate] = React.useState(str(initial.interest_rate));
  const [payment, setPayment] = React.useState(str(initial.monthly_payment));
  const [valuedAt, setValuedAt] = React.useState(initial.valued_at ?? iso(today()));
  const [notes, setNotes] = React.useState(initial.notes ?? '');
  const [busy, setBusy] = React.useState(false);
  const cats = side === 'asset' ? ASSET_CATEGORIES : LIABILITY_CATEGORIES;

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const v = parseAmount(value);
    if (v == null || v < 0) return toast.error('Enter the current value (0 or more).');
    setBusy(true);
    const row = { workspace_id: ws, side, category, name: name.trim(), value: v, interest_rate: parseAmount(rate), monthly_payment: side === 'liability' ? parseAmount(payment) : null, valued_at: valuedAt, notes: notes.trim() || null };
    const { error } = editing ? await supabase().from('balance_items').update(row).eq('id', initial.id!) : await supabase().from('balance_items').insert(row);
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    void invalidate('balance_items');
    toast.success(editing ? 'Saved' : side === 'asset' ? 'Asset added' : 'Debt added');
    onClose();
  }
  async function remove() {
    if (!confirm(`Delete “${initial.name}”?`)) return;
    const { error } = await supabase().from('balance_items').delete().eq('id', initial.id!);
    if (error) return toast.error(errorMessage(error));
    void invalidate('balance_items'); onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={editing ? `Edit ${side === 'asset' ? 'asset' : 'debt'}` : side === 'asset' ? 'New asset' : 'New debt'} description={side === 'asset' ? 'Something you own, at today\'s value.' : 'Something you owe, with the amount still outstanding.'}>
        <form onSubmit={save} className="grid gap-3">
          {!editing && (
            <div role="radiogroup" aria-label="Type" className="inline-flex w-fit rounded-lg bg-muted p-0.5 text-sm">
              {(['asset', 'liability'] as const).map((s) => <button key={s} type="button" role="radio" aria-checked={side === s} onClick={() => { setSide(s); setCategory(s === 'asset' ? 'savings' : 'loan'); }} className={cn('rounded-md px-3 py-1', side === s ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground')}>{s === 'asset' ? 'I own' : 'I owe'}</button>)}
            </div>
          )}
          <div className="grid grid-cols-2 gap-3">
            <WorkspaceSelect value={ws} onChange={setWs} id="bi-ws" />
            <Field label="Kind" htmlFor="bi-cat"><Select id="bi-cat" value={category} onChange={(e) => setCategory(e.target.value as BalanceCategory)}>{cats.map((c) => <option key={c} value={c}>{CATEGORY_LABEL[c]}</option>)}</Select></Field>
          </div>
          <Field label="Name" htmlFor="bi-name"><Input id="bi-name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder={side === 'asset' ? 'e.g. ETF portfolio, Tagesgeld, VW Golf' : 'e.g. Car loan, KfW loan, Visa'} /></Field>
          <div className="grid grid-cols-2 gap-3">
            <Field label={side === 'asset' ? 'Current value' : 'Still owed'} htmlFor="bi-val"><MoneyInput id="bi-val" required value={value} onChange={setValue} /></Field>
            <Field label="Valued on" htmlFor="bi-date"><Input id="bi-date" type="date" value={valuedAt} onChange={(e) => setValuedAt(e.target.value)} /></Field>
            <Field label="Interest % per year" htmlFor="bi-rate" hint="optional"><Input id="bi-rate" inputMode="decimal" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="e.g. 4,9" /></Field>
            {side === 'liability' && <Field label="Monthly payment" htmlFor="bi-pay" hint="for the payoff date"><MoneyInput id="bi-pay" value={payment} onChange={setPayment} /></Field>}
          </div>
          <Field label="Notes" htmlFor="bi-notes"><Textarea id="bi-notes" rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
          <DialogFooter>
            {editing && <Button type="button" variant="ghost" className="mr-auto text-destructive" onClick={remove}><Trash2 />Delete</Button>}
            <Button type="submit" loading={busy}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function GoalDialog({ initial, onClose }: { initial: Partial<SavingsGoal>; onClose: () => void }) {
  const invalidate = useInvalidate();
  const editing = Boolean(initial.id);
  const emergency = initial.kind === 'emergency_fund';
  const [ws, setWs] = React.useState(initial.workspace_id ?? '');
  const [name, setName] = React.useState(initial.name ?? '');
  const [target, setTarget] = React.useState(str(initial.target_amount));
  const [date, setDate] = React.useState(initial.target_date ?? '');
  const [account, setAccount] = React.useState<string | null>(initial.account_id ?? null);
  const [start, setStart] = React.useState(str(initial.starting_amount));
  const [color, setColor] = React.useState(initial.color ?? 'sage');
  const [busy, setBusy] = React.useState(false);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    const t = parseAmount(target);
    if (!t || t <= 0) return toast.error('Enter a target amount.');
    setBusy(true);
    const row = { workspace_id: ws, kind: initial.kind ?? 'goal', name: name.trim(), target_amount: t, target_date: date || null, account_id: account, starting_amount: parseAmount(start) ?? 0, color };
    const { error } = editing ? await supabase().from('savings_goals').update(row).eq('id', initial.id!) : await supabase().from('savings_goals').insert(row);
    setBusy(false);
    if (error) return toast.error(/savings_goals_one_emergency/.test(error.message) ? 'This workspace already has an emergency fund.' : errorMessage(error));
    void invalidate('savings_goals');
    toast.success(editing ? 'Saved' : emergency ? 'Emergency fund set up' : 'Goal created');
    onClose();
  }
  async function archive() {
    const { error } = await supabase().from('savings_goals').update({ archived: true }).eq('id', initial.id!);
    if (error) return toast.error(errorMessage(error));
    void invalidate('savings_goals'); toast.success('Goal archived'); onClose();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={editing ? `Edit ${emergency ? 'emergency fund' : 'goal'}` : emergency ? 'Emergency fund' : 'New savings goal'} description="Progress comes from the money you add here — or from the balance of a linked savings account.">
        <form onSubmit={save} className="grid gap-3">
          <div className="grid grid-cols-2 gap-3">
            <WorkspaceSelect value={ws} onChange={(v) => { setWs(v); setAccount(null); }} id="g-ws" />
            <Field label="Name" htmlFor="g-name"><Input id="g-name" required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Summer holiday" /></Field>
            <Field label="Target amount" htmlFor="g-target"><MoneyInput id="g-target" required value={target} onChange={setTarget} /></Field>
            <Field label="Target date" htmlFor="g-date" hint="optional"><Input id="g-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
          </div>
          <AccountSelect workspaceId={ws} value={account} onChange={setAccount} id="g-acc" label="Linked savings account (optional)" />
          {!account && <Field label="Already saved" htmlFor="g-start"><MoneyInput id="g-start" value={start} onChange={setStart} /></Field>}
          <Field label="Colour" htmlFor="g-color">
            <div id="g-color" className="flex gap-2">
              {['sage', 'sky', 'lavender', 'amber', 'rose', 'teal'].map((c) => <button key={c} type="button" aria-label={c} aria-pressed={color === c} onClick={() => setColor(c)} className={cn('size-6 rounded-full ring-offset-2 ring-offset-background', color === c && 'ring-2 ring-foreground')} style={{ background: colorVar(c) }} />)}
            </div>
          </Field>
          <DialogFooter>
            {editing && <Button type="button" variant="ghost" className="mr-auto" onClick={archive}><Archive />Archive</Button>}
            <Button type="submit" loading={busy}>Save</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ContributionDialog({ goal, onClose }: { goal: SavingsGoal; onClose: () => void }) {
  const invalidate = useInvalidate();
  const [amount, setAmount] = React.useState('');
  const [withdraw, setWithdraw] = React.useState(false);
  const [on, setOn] = React.useState(iso(today()));
  const [note, setNote] = React.useState('');
  const [busy, setBusy] = React.useState(false);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    const a = parseAmount(amount);
    if (!a || a <= 0) return toast.error('Enter an amount.');
    setBusy(true);
    const { error } = await supabase().from('goal_contributions').insert({ goal_id: goal.id, workspace_id: goal.workspace_id, amount: withdraw ? -a : a, contributed_on: on, note: note.trim() || null });
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    void invalidate('goal_contributions');
    toast.success(withdraw ? 'Withdrawal recorded' : `${fmtMoney(a)} added to ${goal.name}`);
    onClose();
  }
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent title={`Add money · ${goal.name}`} description="Record money you put aside (or took out) for this goal.">
        <form onSubmit={save} className="grid gap-3">
          <div role="radiogroup" aria-label="Direction" className="inline-flex w-fit rounded-lg bg-muted p-0.5 text-sm">
            {[false, true].map((w) => <button key={String(w)} type="button" role="radio" aria-checked={withdraw === w} onClick={() => setWithdraw(w)} className={cn('rounded-md px-3 py-1', withdraw === w ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground')}>{w ? 'Take out' : 'Put in'}</button>)}
          </div>
          <div className="grid grid-cols-2 gap-3">
            <Field label="Amount" htmlFor="c-amt"><MoneyInput id="c-amt" required autoFocus value={amount} onChange={setAmount} /></Field>
            <Field label="Date" htmlFor="c-on"><Input id="c-on" type="date" value={on} onChange={(e) => setOn(e.target.value)} /></Field>
          </div>
          <Field label="Note" htmlFor="c-note"><Input id="c-note" value={note} onChange={(e) => setNote(e.target.value)} placeholder="optional" /></Field>
          <DialogFooter><Button type="submit" loading={busy}>Save</Button></DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
