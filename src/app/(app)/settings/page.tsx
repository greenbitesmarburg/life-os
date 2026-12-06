'use client';
import * as React from 'react';
import { Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { Archive, ArchiveRestore, Download, Plus, ShieldCheck, Sparkles, Trash2, Users } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp } from '@/lib/data';
import { COLOR_NAMES, type Account, type Category, type CategoryScope, type ColorName, type Workspace, type WorkspaceKind } from '@/lib/types';
import { fmtMoney, parseAmount } from '@/lib/domain/money';
import { cn, colorVar, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Badge, Card, CardHeader, PageHeader } from '@/components/ui/misc';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AiConsentDialog, AiUsagePanel, useAiStatus } from '@/components/ai';
import { NotificationPrefsForm } from '@/components/notification-prefs';
import { WorkspaceSelect } from '@/components/forms/common';
import { ActivityLog } from '@/components/activity-log';
import { SmartSearchCard } from '@/components/documents/doc-intel';
import { isEnabled } from '@/lib/features';
import { IntegrationsTab } from '@/components/integrations/settings';
import { MembersDialog } from '@/components/business/members';
import { MfaSettings } from '@/components/experience/mfa';
import { BackupSettings } from '@/components/experience/backups';
import { InstallApp } from '@/components/experience/pwa';

const ACTIVITY = isEnabled('activityLog');
const INTEGRATIONS = isEnabled('integrations');
const TABS = ['profile', 'workspaces', 'categories', 'accounts', 'notifications', ...(INTEGRATIONS ? ['integrations'] : []), 'privacy', ...(ACTIVITY ? ['activity'] : [])] as const;

export default function SettingsPage() {
  return <Suspense><Settings /></Suspense>;
}

function Settings() {
  const params = useSearchParams();
  const router = useRouter();
  const tab = (TABS as readonly string[]).includes(params.get('tab') ?? '') ? params.get('tab')! : 'profile';
  return (
    <div className="mx-auto max-w-4xl">
      <PageHeader title="Settings" />
      <Tabs value={tab} onValueChange={(t) => router.replace(`/settings?tab=${t}`, { scroll: false })}>
        <TabsList className="w-full justify-start overflow-x-auto sm:w-auto">
          <TabsTrigger value="profile">Profile</TabsTrigger>
          <TabsTrigger value="workspaces">Workspaces</TabsTrigger>
          <TabsTrigger value="categories">Categories</TabsTrigger>
          <TabsTrigger value="accounts">Accounts</TabsTrigger>
          <TabsTrigger value="notifications">Notifications</TabsTrigger>
          {INTEGRATIONS && <TabsTrigger value="integrations">Integrations</TabsTrigger>}
          <TabsTrigger value="privacy">Privacy & data</TabsTrigger>
          {ACTIVITY && <TabsTrigger value="activity">Activity</TabsTrigger>}
        </TabsList>
        <TabsContent value="profile"><ProfileTab /></TabsContent>
        <TabsContent value="workspaces"><WorkspacesTab /></TabsContent>
        <TabsContent value="categories"><CategoriesTab /></TabsContent>
        <TabsContent value="accounts"><AccountsTab /></TabsContent>
        <TabsContent value="notifications"><Card><CardHeader title="Notifications" subtitle="Changes save automatically." /><div className="px-4 pb-4"><NotificationPrefsForm /></div></Card></TabsContent>
        {INTEGRATIONS && <TabsContent value="integrations"><IntegrationsTab /></TabsContent>}
        <TabsContent value="privacy"><PrivacyTab /></TabsContent>
        {ACTIVITY && <TabsContent value="activity"><ActivityLog /></TabsContent>}
      </Tabs>
    </div>
  );
}

function ColorPicker({ value, onChange }: { value: string; onChange: (c: ColorName) => void }) {
  return (
    <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Colour">
      {COLOR_NAMES.map((c) => (
        <button key={c} type="button" role="radio" aria-checked={value === c} aria-label={c} onClick={() => onChange(c)}
          className={cn('size-6 rounded-full ring-offset-2 ring-offset-background transition', value === c && 'ring-2 ring-ring')} style={{ background: colorVar(c) }} />
      ))}
    </div>
  );
}

function ProfileTab() {
  const { profile, user, refreshProfile } = useApp();
  const [name, setName] = React.useState(profile.display_name ?? '');
  const [tz, setTz] = React.useState(profile.timezone);
  const [busy, setBusy] = React.useState(false);
  const zones = React.useMemo(() => { try { return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf('timeZone'); } catch { return [profile.timezone]; } }, [profile.timezone]);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    const { error } = await supabase().from('profiles').update({ display_name: name.trim() || null, timezone: tz }).eq('id', user.id);
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    await refreshProfile();
    toast.success('Profile saved');
  }
  return (
    <Card className="p-4">
      <form onSubmit={save} className="grid gap-3 sm:max-w-md">
        <Field label="E-mail" htmlFor="p-mail"><Input id="p-mail" value={user.email ?? ''} disabled /></Field>
        <Field label="Display name" htmlFor="p-name"><Input id="p-name" value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Time zone" htmlFor="p-tz" hint="Used for the daily agenda and reminder times."><Select id="p-tz" value={tz} onChange={(e) => setTz(e.target.value)}>{zones.map((z) => <option key={z} value={z}>{z}</option>)}</Select></Field>
        <Field label="Currency" htmlFor="p-cur" hint="EUR is used throughout this version."><Input id="p-cur" value={profile.currency} disabled /></Field>
        <div><Button type="submit" loading={busy}>Save</Button></div>
      </form>
      {isEnabled('pwa') && <div className="mt-4 grid gap-1.5 border-t pt-4"><p className="text-sm font-medium">App on this device</p><InstallApp /></div>}
    </Card>
  );
}

function WorkspacesTab() {
  const { allWorkspaces, refreshMeta, setSelected, selected } = useApp();
  const [edit, setEdit] = React.useState<Partial<Workspace> | null>(null);
  const [people, setPeople] = React.useState<Workspace | null>(null);
  const sharing = isEnabled('business');

  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!edit?.name?.trim()) return;
    const { data: { user } } = await supabase().auth.getUser();
    const row = { name: edit.name.trim(), kind: edit.kind ?? 'business', color: edit.color ?? 'sky', vat_id: edit.vat_id?.trim() || null };
    const res = edit.id
      ? await supabase().from('workspaces').update(row).eq('id', edit.id)
      : await supabase().from('workspaces').insert({ ...row, owner_id: user!.id, position: allWorkspaces.length });
    if (res.error) return toast.error(errorMessage(res.error));
    await refreshMeta();
    setEdit(null);
    toast.success(edit.id ? 'Workspace saved' : 'Workspace created with default categories and an account');
  }
  async function archive(w: Workspace) {
    const { error } = await supabase().from('workspaces').update({ archived: !w.archived }).eq('id', w.id);
    if (error) return toast.error(errorMessage(error));
    if (!w.archived && selected === w.id) setSelected('all');
    await refreshMeta();
  }
  async function remove(w: Workspace) {
    const typed = prompt(`This permanently deletes “${w.name}” with all its tasks, appointments, contracts, transactions and documents (including stored files). This cannot be undone.\n\nType the workspace name to confirm:`);
    if (typed !== w.name) { if (typed !== null) toast.error('Name did not match — nothing was deleted.'); return; }
    const db = supabase();
    const { data: docs, error: e1 } = await db.from('documents').select('storage_path').eq('workspace_id', w.id);
    if (e1) return toast.error(errorMessage(e1));
    const paths = (docs ?? []).map((d) => d.storage_path);
    for (let i = 0; i < paths.length; i += 500) {
      const r = await db.storage.from('documents').remove(paths.slice(i, i + 500));
      if (r.error) return toast.error(errorMessage(r.error));
    }
    const { error } = await db.from('workspaces').delete().eq('id', w.id);
    if (error) return toast.error(errorMessage(error));
    if (selected === w.id) setSelected('all');
    await refreshMeta();
    toast.success('Workspace deleted');
  }

  return (
    <div className="grid gap-3">
      <div className="flex justify-end"><Button size="sm" onClick={() => setEdit({ kind: 'business', color: 'sky', name: '' })}><Plus />New workspace</Button></div>
      <Card className="overflow-hidden">
        <ul>
          {allWorkspaces.map((w) => (
            <li key={w.id} className={cn('flex items-center gap-3 border-b px-4 py-3 last:border-0', w.archived && 'opacity-60')}>
              <span className="size-3 rounded-full" style={{ background: colorVar(w.color) }} />
              <button className="min-w-0 flex-1 text-left" onClick={() => setEdit(w)}>
                <p className="truncate text-sm font-medium">{w.name}</p>
                <p className="text-xs capitalize text-muted-foreground">{w.kind}{w.vat_id ? ` · VAT ${w.vat_id}` : ''}{w.archived ? ' · archived' : ''}</p>
              </button>
              {sharing && w.kind !== 'personal' && <Button size="icon-sm" variant="ghost" onClick={() => setPeople(w)} aria-label={`People in ${w.name}`} title="People & roles"><Users /></Button>}
              <Button size="icon-sm" variant="ghost" onClick={() => archive(w)} aria-label={w.archived ? `Restore ${w.name}` : `Archive ${w.name}`}>{w.archived ? <ArchiveRestore /> : <Archive />}</Button>
              {w.kind !== 'personal' && <Button size="icon-sm" variant="ghost" onClick={() => remove(w)} aria-label={`Delete ${w.name}`}><Trash2 /></Button>}
            </li>
          ))}
        </ul>
      </Card>
      {people && <MembersDialog workspace={people} onClose={() => setPeople(null)} />}
      <p className="text-xs text-muted-foreground">{sharing ? 'Share a business or custom workspace with the people icon: invite by link and choose what each person can see. ' : ''}Archived workspaces are hidden from the switcher and dashboard but keep all their data. Your personal workspace can’t be deleted.</p>
      <Dialog open={Boolean(edit)} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent title={edit?.id ? 'Edit workspace' : 'New workspace'} description={edit?.id ? undefined : 'Each business gets its own categories, accounts, budgets and documents.'}>
          {edit && (
            <form onSubmit={save} className="grid gap-3">
              <Field label="Name" htmlFor="w-name"><Input id="w-name" required autoFocus maxLength={80} value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} /></Field>
              {edit.kind !== 'personal' && (
                <Field label="Type" htmlFor="w-kind"><Select id="w-kind" value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value as WorkspaceKind })}><option value="business">Business</option><option value="custom">Custom (family, project, club…)</option></Select></Field>
              )}
              {edit.kind === 'business' && <Field label="VAT ID (optional)" htmlFor="w-vat"><Input id="w-vat" value={edit.vat_id ?? ''} onChange={(e) => setEdit({ ...edit, vat_id: e.target.value })} placeholder="DE123456789" /></Field>}
              <Field label="Colour"><ColorPicker value={edit.color ?? 'sky'} onChange={(color) => setEdit({ ...edit, color })} /></Field>
              <DialogFooter><Button type="submit">Save</Button></DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

const SCOPES: { value: CategoryScope; label: string }[] = [
  { value: 'finance', label: 'Finance' }, { value: 'task', label: 'Tasks' }, { value: 'event', label: 'Calendar' }, { value: 'contract', label: 'Contracts' }, { value: 'document', label: 'Documents' },
];

function CategoriesTab() {
  const { workspaces, categories, defaultWorkspaceId, refreshMeta } = useApp();
  const [ws, setWs] = React.useState(defaultWorkspaceId);
  const [scope, setScope] = React.useState<CategoryScope>('finance');
  const [name, setName] = React.useState('');
  const [kind, setKind] = React.useState<'expense' | 'income'>('expense');
  const [color, setColor] = React.useState<ColorName>('sage');
  const list = categories.filter((c) => c.workspace_id === ws && c.scope === scope).sort((a, b) => a.name.localeCompare(b.name));

  async function add(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim()) return;
    const { error } = await supabase().from('categories').insert({ workspace_id: ws, scope, name: name.trim(), color, ...(scope === 'finance' ? { finance_kind: kind } : {}) });
    if (error) return toast.error(errorMessage(error));
    setName('');
    await refreshMeta();
  }
  async function patch(c: Category, p: Partial<Category>) {
    const { error } = await supabase().from('categories').update(p).eq('id', c.id);
    if (error) return toast.error(errorMessage(error));
    await refreshMeta();
  }
  async function remove(c: Category) {
    if (!confirm(`Delete category “${c.name}”? Items using it keep their data but lose the category.`)) return;
    const { error } = await supabase().from('categories').delete().eq('id', c.id);
    if (error) return toast.error(errorMessage(error));
    await refreshMeta();
  }

  return (
    <Card className="p-4">
      <div className="mb-4 grid gap-3 sm:grid-cols-2">
        {workspaces.length > 1 && <WorkspaceSelect value={ws} onChange={setWs} id="c-ws" />}
        <Field label="Used for" htmlFor="c-scope"><Select id="c-scope" value={scope} onChange={(e) => setScope(e.target.value as CategoryScope)}>{SCOPES.map((s) => <option key={s.value} value={s.value}>{s.label}</option>)}</Select></Field>
      </div>
      <ul className="mb-4 divide-y rounded-lg border">
        {list.length === 0 && <li className="px-3 py-3 text-sm text-muted-foreground">No categories yet.</li>}
        {list.map((c) => (
          <li key={c.id} className="flex items-center gap-3 px-3 py-2">
            <span className="size-2.5 shrink-0 rounded-full" style={{ background: colorVar(c.color) }} />
            <Input aria-label="Category name" defaultValue={c.name} className="h-8 flex-1 border-transparent bg-transparent px-1 shadow-none hover:border-input" onBlur={(e) => e.target.value.trim() && e.target.value !== c.name && patch(c, { name: e.target.value.trim() })} />
            {scope === 'finance' && <Badge tone={c.finance_kind === 'income' ? 'success' : 'default'}>{c.finance_kind ?? 'any'}</Badge>}
            <Button size="icon-sm" variant="ghost" onClick={() => remove(c)} aria-label={`Delete ${c.name}`}><Trash2 /></Button>
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="grid gap-3 sm:grid-cols-[1fr_auto_auto] sm:items-end">
        <Field label="New category" htmlFor="c-name"><Input id="c-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="e.g. Marketing" /></Field>
        {scope === 'finance' && <Field label="Kind" htmlFor="c-kind"><Select id="c-kind" value={kind} onChange={(e) => setKind(e.target.value as 'expense' | 'income')}><option value="expense">Expense</option><option value="income">Income</option></Select></Field>}
        <Button type="submit" disabled={!name.trim()}><Plus />Add</Button>
        <div className="sm:col-span-3"><ColorPicker value={color} onChange={setColor} /></div>
      </form>
      {!workspaces.some((w) => w.id === ws) && <p className="mt-2 text-xs text-muted-foreground">Select a workspace.</p>}
    </Card>
  );
}

function AccountsTab() {
  const { accounts, workspace, refreshMeta, defaultWorkspaceId } = useApp();
  const [edit, setEdit] = React.useState<(Partial<Account> & { balance?: string }) | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    if (!edit?.name?.trim()) return;
    const row = { name: edit.name.trim(), type: edit.type ?? 'bank', iban_last4: edit.iban_last4?.trim() || null, opening_balance: parseAmount(edit.balance ?? '0') ?? 0, workspace_id: edit.workspace_id ?? defaultWorkspaceId };
    const res = edit.id ? await supabase().from('accounts').update(row).eq('id', edit.id) : await supabase().from('accounts').insert(row);
    if (res.error) return toast.error(errorMessage(res.error));
    await refreshMeta();
    setEdit(null);
  }
  async function archive(a: Account) {
    const { error } = await supabase().from('accounts').update({ archived: !a.archived }).eq('id', a.id);
    if (error) return toast.error(errorMessage(error));
    await refreshMeta();
  }
  return (
    <div className="grid gap-3">
      <div className="flex justify-end"><Button size="sm" onClick={() => setEdit({ type: 'bank', balance: '0', workspace_id: defaultWorkspaceId })}><Plus />New account</Button></div>
      <Card className="overflow-hidden">
        <ul>
          {accounts.map((a) => (
            <li key={a.id} className={cn('flex items-center gap-3 border-b px-4 py-3 last:border-0', a.archived && 'opacity-60')}>
              <button className="min-w-0 flex-1 text-left" onClick={() => setEdit({ ...a, balance: String(a.opening_balance).replace('.', ',') })}>
                <p className="truncate text-sm font-medium">{a.name}{a.iban_last4 ? ` ··${a.iban_last4}` : ''}</p>
                <p className="text-xs text-muted-foreground"><span className="capitalize">{a.type}</span> · {workspace(a.workspace_id)?.name ?? 'archived workspace'} · opening {fmtMoney(a.opening_balance)}</p>
              </button>
              <Button size="icon-sm" variant="ghost" onClick={() => archive(a)} aria-label={a.archived ? 'Restore' : 'Archive'}>{a.archived ? <ArchiveRestore /> : <Archive />}</Button>
            </li>
          ))}
        </ul>
      </Card>
      <p className="text-xs text-muted-foreground">Balances are calculated from the opening balance plus paid transactions. Only the last four IBAN characters are stored.</p>
      <Dialog open={Boolean(edit)} onOpenChange={(o) => !o && setEdit(null)}>
        <DialogContent title={edit?.id ? 'Edit account' : 'New account'}>
          {edit && (
            <form onSubmit={save} className="grid gap-3">
              {!edit.id && <WorkspaceSelect value={edit.workspace_id ?? defaultWorkspaceId} onChange={(v) => setEdit({ ...edit, workspace_id: v })} id="a-ws" />}
              <Field label="Name" htmlFor="a-name"><Input id="a-name" required autoFocus value={edit.name ?? ''} onChange={(e) => setEdit({ ...edit, name: e.target.value })} placeholder="e.g. Sparkasse Business" /></Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Type" htmlFor="a-type"><Select id="a-type" value={edit.type} onChange={(e) => setEdit({ ...edit, type: e.target.value as Account['type'] })}><option value="bank">Bank</option><option value="card">Card</option><option value="cash">Cash</option><option value="paypal">PayPal</option><option value="other">Other</option></Select></Field>
                <Field label="IBAN last 4 (optional)" htmlFor="a-iban"><Input id="a-iban" maxLength={4} value={edit.iban_last4 ?? ''} onChange={(e) => setEdit({ ...edit, iban_last4: e.target.value })} /></Field>
              </div>
              <Field label="Opening balance (EUR)" htmlFor="a-bal"><Input id="a-bal" inputMode="decimal" value={edit.balance ?? ''} onChange={(e) => setEdit({ ...edit, balance: e.target.value })} /></Field>
              <DialogFooter><Button type="submit">Save</Button></DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}

function PrivacyTab() {
  const { profile, user, refreshProfile } = useApp();
  const ai = useAiStatus();
  const [consentOpen, setConsentOpen] = React.useState(false);
  const [confirmText, setConfirmText] = React.useState('');
  const [deleting, setDeleting] = React.useState(false);
  const [delOpen, setDelOpen] = React.useState(false);

  async function withdraw() {
    const { error } = await supabase().from('profiles').update({ ai_consent: false, ai_consent_at: null }).eq('id', user.id);
    if (error) return toast.error(errorMessage(error));
    await Promise.all([refreshProfile(), ai.mutate()]);
    toast.success('Consent withdrawn — nothing will be sent to the AI.');
  }
  async function deleteAccount() {
    setDeleting(true);
    try {
      const r = await fetch('/api/account/delete', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ confirm: confirmText }) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error ?? 'Deletion failed');
      await supabase().auth.signOut().catch(() => undefined);
      window.location.href = '/login?deleted=1';
    } catch (e) {
      toast.error(errorMessage(e));
      setDeleting(false);
    }
  }

  async function withdrawAssistant() {
    const { error } = await supabase().from('profiles').update({ ai_assistant_consent_at: null }).eq('id', profile.id);
    if (error) return toast.error(errorMessage(error));
    await refreshProfile();
    toast.success('The assistant will no longer send your records to AI');
  }

  return (
    <div className="grid gap-4">
      {isEnabled('mfa') && <MfaSettings />}
      {isEnabled('backups') && <BackupSettings />}
      <Card>
        <CardHeader icon={<Sparkles />} title="AI assistant" subtitle={ai.data?.configured ? `Providers in order: ${ai.data.model}` : 'No AI provider configured on this server — built-in rules are used.'} />
        <div className="grid gap-3 px-4 pb-4 text-sm">
          <p>Status: {profile.ai_consent ? <Badge tone="success">consent given{profile.ai_consent_at ? ` ${new Date(profile.ai_consent_at).toLocaleDateString()}` : ''}</Badge> : <Badge>no consent — AI is never called</Badge>}</p>
          <p className="text-muted-foreground">Only recognised text of items you explicitly analyse with AI is sent to the AI provider. Original files never leave your storage. OCR runs on your device.</p>
          <p>Assistant answers from your records: {profile.ai_assistant_consent_at ? <><Badge tone="success">allowed {new Date(profile.ai_assistant_consent_at).toLocaleDateString()}</Badge> <Button variant="link" size="sm" className="h-auto p-0" onClick={withdrawAssistant}>Withdraw</Button></> : <Badge>not allowed — the assistant uses built-in rules</Badge>}</p>
          <SmartSearchCard />
          <AiUsagePanel status={ai.data} />
          <div>{profile.ai_consent ? <Button variant="outline" size="sm" onClick={withdraw}>Withdraw consent</Button> : <Button size="sm" onClick={() => setConsentOpen(true)}><Sparkles />Enable AI assistant</Button>}</div>
        </div>
      </Card>

      <Card>
        <CardHeader icon={<ShieldCheck />} title="Your data" subtitle="Export or erase everything. See the privacy notice for details." />
        <div className="grid gap-4 px-4 pb-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-md text-muted-foreground">Download all your records as JSON, with 7-day links to your original files. Keep it as a backup or take it elsewhere.</p>
            <Button variant="outline" size="sm" asChild><a href="/api/account/export" download><Download />Export my data</a></Button>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-destructive/30 p-3">
            <p className="max-w-md text-muted-foreground"><strong className="text-foreground">Delete account.</strong> Permanently removes your account, all workspaces, records and stored files. This cannot be undone — export first if you want a copy.</p>
            <Button variant="destructive" size="sm" onClick={() => { setConfirmText(''); setDelOpen(true); }}><Trash2 />Delete account</Button>
          </div>
          <Link href="/privacy" className="text-primary hover:underline">Privacy notice</Link>
        </div>
      </Card>

      <AiConsentDialog open={consentOpen} onOpenChange={setConsentOpen} />
      <Dialog open={delOpen} onOpenChange={setDelOpen}>
        <DialogContent title="Delete your account?" description="All workspaces, tasks, appointments, contracts, transactions, documents and files are deleted permanently.">
          <Field label="Type DELETE to confirm" htmlFor="del-confirm"><Input id="del-confirm" value={confirmText} onChange={(e) => setConfirmText(e.target.value)} autoComplete="off" /></Field>
          <DialogFooter>
            <Button variant="outline" onClick={() => setDelOpen(false)}>Cancel</Button>
            <Button variant="destructive" disabled={confirmText !== 'DELETE'} loading={deleting} onClick={deleteAccount}>Delete everything</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
