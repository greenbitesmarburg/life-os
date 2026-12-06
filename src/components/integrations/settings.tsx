'use client';
import * as React from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { CalendarDays, FileDown, Link2, Mail, RefreshCw, Unplug } from 'lucide-react';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import {
  CALENDAR_LABEL, INTEGRATION_COLUMNS, MAIL_LABEL, PROVIDER_LABEL,
  type Feature, type Integration, type IntegrationSettings, type MailImport, type Provider,
} from '@/lib/domain/integrations';
import { cn, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Badge, Card, CardHeader, Checkbox, Skeleton, Switch } from '@/components/ui/misc';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { isMissingTable, MigrationNeeded } from '@/components/finance/wealth';

export const INTEGRATION_MIGRATION = '20261209000010_integrations.sql';

type Status = { google: boolean; microsoft: boolean; encryption: boolean; serviceRole: boolean };
type SyncResult = { id: string; ok: boolean; skipped?: string; error?: string; created: number; updated: number; deleted: number; pushed: number; conflicts: number; imported: number; more: boolean };

const ERRORS: Record<string, string> = {
  not_configured: 'This connection isn’t set up on the server yet (see DEPLOY.md → Integrations).',
  denied: 'You cancelled the permission screen — nothing was connected.',
  expired: 'The sign-in took too long or was opened in another tab. Please try again.',
  no_permission: 'No calendar or mail permission was granted, so nothing was connected.',
  no_refresh: 'The provider didn’t allow offline access. Remove Life OS from your account’s app access and connect again.',
  workspace: 'Pick a workspace you can edit.',
  migration: `Run the SQL migration ${INTEGRATION_MIGRATION} first.`,
  too_many: 'Too many attempts — wait a minute.',
  provider: 'The provider returned an error. Please try again.',
  save: 'The connection could not be saved. Please try again.',
};

async function api<T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> {
  const res = await fetch(url, { ...init, headers: init?.json !== undefined ? { 'content-type': 'application/json' } : undefined, body: init?.json !== undefined ? JSON.stringify(init.json) : init?.body });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status})`);
  return body as T;
}

export function summarise(r: SyncResult[]): string {
  const sum = (k: keyof SyncResult) => r.reduce((s, x) => s + (Number(x[k]) || 0), 0);
  const parts = [
    sum('created') && `${sum('created')} new`, sum('updated') && `${sum('updated')} updated`, sum('deleted') && `${sum('deleted')} removed`,
    sum('pushed') && `${sum('pushed')} sent`, sum('imported') && `${sum('imported')} attachment${sum('imported') === 1 ? '' : 's'} imported`,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'Everything is up to date';
}

/** Runs a sync and refreshes what it touches. */
export function useSyncNow() {
  const invalidate = useInvalidate();
  const [busy, setBusy] = React.useState(false);
  const run = React.useCallback(async (opts: { id?: string; auto?: boolean } = {}) => {
    setBusy(true);
    try {
      const { results } = await api<{ results: SyncResult[] }>('/api/integrations/sync', { method: 'POST', json: opts });
      if (results.length) void invalidate('events', 'integrations', 'mail_imports', 'documents');
      return results;
    } finally { setBusy(false); }
  }, [invalidate]);
  return { run, busy };
}

export function IntegrationsTab() {
  const params = useSearchParams();
  const router = useRouter();
  const status = useSWR<Status>('/api/integrations/status', (u: string) => api<Status>(u));
  const list = useRows<Integration>('integrations', { select: INTEGRATION_COLUMNS, scoped: false, build: (q) => q.order('created_at') });
  const sync = useSyncNow();
  const handled = React.useRef(false);

  React.useEffect(() => {   // back from Google / Microsoft
    if (handled.current) return;
    const connected = params.get('connected');
    const error = params.get('error');
    if (!connected && !error) return;
    handled.current = true;
    if (error) toast.error(ERRORS[error] ?? 'Could not connect.');
    if (connected) {
      toast.success('Connected — importing now…');
      sync.run({ id: connected }).then((r) => { const e = r.find((x) => x.error); if (e) toast.error(e.error!); else toast.success(summarise(r)); }).catch((e) => toast.error(errorMessage(e)));
    }
    router.replace('/settings?tab=integrations', { scroll: false });
  }, [params, router, sync]);

  if (list.error) return isMissingTable(list.error) ? <Card className="p-4"><MigrationNeeded file={INTEGRATION_MIGRATION} /></Card> : <p className="text-sm text-destructive">{errorMessage(list.error)}</p>;
  return (
    <div className="grid gap-4">
      <ConnectCard status={status.data} />
      {!list.data ? <Skeleton className="h-40" /> : list.data.map((it) => <ConnectionCard key={it.id} it={it} />)}
      <p className="text-xs text-muted-foreground">
        Connections are personal: only you see them. Imported appointments and attachments go into the workspace you choose, where its members can see them.
        Tokens are stored encrypted and used only to sync. Disconnecting revokes access{' '}
        (Microsoft: also remove “Life OS” at <a className="underline" href="https://myapps.microsoft.com" target="_blank" rel="noreferrer">myapps.microsoft.com</a>).
      </p>
    </div>
  );
}

function ConnectCard({ status }: { status?: Status }) {
  const { workspaces, defaultWorkspaceId } = useApp();
  const [features, setFeatures] = React.useState<Set<Feature>>(new Set(['calendar']));
  const [ws, setWs] = React.useState(defaultWorkspaceId);
  const toggle = (f: Feature, on: boolean) => setFeatures((s) => { const n = new Set(s); if (on) n.add(f); else n.delete(f); return n; });
  const ready = (p: Provider) => Boolean(status?.[p] && status.encryption && status.serviceRole);
  const go = (p: Provider) => { window.location.href = `/api/integrations/${p}/connect?features=${[...features].join(',')}&ws=${encodeURIComponent(ws)}`; };

  return (
    <Card>
      <CardHeader title="Connect an account" icon={<Link2 />} subtitle="Bring your calendar in (and send changes back), and collect invoices and letters from your mail." />
      <div className="grid gap-4 px-4 pb-4">
        <div className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <label className="flex items-center gap-2"><Checkbox checked={features.has('calendar')} onCheckedChange={(v) => toggle('calendar', v === true)} />Calendar (two-way)</label>
          <label className="flex items-center gap-2"><Checkbox checked={features.has('mail')} onCheckedChange={(v) => toggle('mail', v === true)} />Mail attachments (read-only)</label>
        </div>
        <div className="max-w-xs">
          <Field label="Put imported items into" htmlFor="int-ws">
            <Select id="int-ws" value={ws} onChange={(e) => setWs(e.target.value)}>{workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}</Select>
          </Field>
        </div>
        <div className="flex flex-wrap gap-2">
          {(['google', 'microsoft'] as Provider[]).map((p) => (
            <Button key={p} variant="outline" disabled={!features.size || !ws || !ready(p)} onClick={() => go(p)}>
              {p === 'google' ? 'Connect Google' : 'Connect Microsoft 365 / Outlook'}
            </Button>
          ))}
        </div>
        {status && (!status.google || !status.microsoft || !status.encryption || !status.serviceRole) && (
          <p className="text-xs text-muted-foreground">
            {!status.encryption || !status.serviceRole ? 'The server needs INTEGRATIONS_ENCRYPTION_KEY and SUPABASE_SERVICE_ROLE_KEY. ' : ''}
            {!status.google && 'Google needs GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET. '}
            {!status.microsoft && 'Microsoft needs MICROSOFT_CLIENT_ID / MICROSOFT_CLIENT_SECRET. '}
            Step-by-step setup: DEPLOY.md → Integrations.
          </p>
        )}
        <p className="text-xs text-muted-foreground">You’ll see exactly what Life OS asks for on the next screen; it only asks for what you ticked here.</p>
      </div>
    </Card>
  );
}

function ConnectionCard({ it }: { it: Integration }) {
  const { workspaces } = useApp();
  const invalidate = useInvalidate();
  const sync = useSyncNow();
  const s = it.settings as IntegrationSettings;
  const [saving, setSaving] = React.useState(false);
  const [filter, setFilter] = React.useState(s.mail_filter ?? '');
  const [pickCal, setPickCal] = React.useState(false);
  const [confirmCal, setConfirmCal] = React.useState<{ id: string; name: string } | null>(null);
  const [disconnect, setDisconnect] = React.useState(false);
  const hasCal = it.features.includes('calendar');
  const hasMail = it.features.includes('mail');
  type Cals = { calendars: { id: string; name: string; primary: boolean; canEdit: boolean }[] };
  const cals = useSWR<Cals>(pickCal ? `/api/integrations/connection/${it.id}/calendars` : null, (u: string) => api<Cals>(u));

  async function patch(body: { workspace_id?: string; settings?: Partial<IntegrationSettings> }, ok = 'Saved') {
    setSaving(true);
    try { await api(`/api/integrations/connection/${it.id}`, { method: 'PATCH', json: body }); await invalidate('integrations'); toast.success(ok); }
    catch (e) { toast.error(errorMessage(e)); }
    finally { setSaving(false); }
  }
  async function syncNow() {
    try {
      const r = await sync.run({ id: it.id });
      const e = r.find((x) => x.error);
      if (e) toast.error(e.error!); else if (r[0]?.skipped === 'busy') toast('A sync is already running — try again in a moment.');
      else toast.success(summarise(r) + (r.some((x) => x.more) ? ' — more next time' : ''));
    } catch (e) { toast.error(errorMessage(e)); }
  }
  const tone = it.status === 'active' ? (it.last_error ? 'warn' : 'success') : 'danger';
  const label = it.status === 'active' ? (it.last_error ? 'problem' : 'connected') : it.status === 'error' ? 'reconnect needed' : 'revoked';

  return (
    <Card>
      <CardHeader
        title={<span className="flex flex-wrap items-center gap-2">{PROVIDER_LABEL[it.provider]} <Badge tone={tone}>{label}</Badge></span>}
        subtitle={<>{it.account_email} · {it.last_sync_at ? `last synced ${new Date(it.last_sync_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}` : 'not synced yet'}</>}
        action={<Button size="sm" variant="outline" onClick={syncNow} loading={sync.busy} disabled={it.status !== 'active'}><RefreshCw />Sync now</Button>}
      />
      <div className="grid gap-4 px-4 pb-4">
        {it.last_error && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{it.last_error}</p>}
        {it.status === 'error' && (
          <Button size="sm" className="w-fit" onClick={() => { window.location.href = `/api/integrations/${it.provider}/connect?features=${it.features.join(',')}&ws=${it.workspace_id}`; }}>Reconnect</Button>
        )}
        <div className="max-w-xs">
          <Field label="Imported items go to" htmlFor={`ws-${it.id}`} hint="Already imported items stay where they are.">
            <Select id={`ws-${it.id}`} value={it.workspace_id} disabled={saving} onChange={(e) => patch({ workspace_id: e.target.value }, 'Workspace changed')}>
              {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
            </Select>
          </Field>
        </div>

        {hasCal && (
          <section className="grid gap-1 rounded-lg border p-3">
            <h3 className="flex items-center gap-2 text-sm font-medium"><CalendarDays className="size-4" />{CALENDAR_LABEL[it.provider]}</h3>
            <Toggle id={`sc-${it.id}`} label="Sync this calendar" checked={s.sync_calendar !== false} disabled={saving} onChange={(v) => patch({ settings: { sync_calendar: v } })} />
            <div className="flex flex-wrap items-center gap-2 py-1 text-sm">
              <span className="text-muted-foreground">Calendar:</span> <span className="font-medium">{s.calendar_name ?? 'Default calendar'}</span>
              <Button size="sm" variant="ghost" onClick={() => setPickCal((v) => !v)}>{pickCal ? 'Close' : 'Change'}</Button>
            </div>
            {pickCal && (
              <div className="mb-2 grid gap-1">
                {cals.error && <p className="text-xs text-destructive">{errorMessage(cals.error)}</p>}
                {!cals.data && !cals.error && <Skeleton className="h-8" />}
                {cals.data?.calendars.map((c) => (
                  <button key={c.id || 'default'} type="button" disabled={c.id === (s.calendar_id ?? '') || saving}
                    onClick={() => setConfirmCal({ id: c.id, name: c.name })}
                    className={cn('flex items-center justify-between rounded-md border px-2.5 py-1.5 text-left text-sm hover:bg-muted/50 disabled:opacity-60', c.id === (s.calendar_id ?? '') && 'border-primary')}>
                    <span>{c.name}{c.primary && <span className="text-muted-foreground"> · main</span>}</span>
                    {!c.canEdit && <Badge tone="outline">read-only</Badge>}
                  </button>
                ))}
              </div>
            )}
            <Toggle id={`tw-${it.id}`} label="Send changes back" hint="Edits and deletions of imported appointments in Life OS update the calendar too. If both sides change, the later change wins." checked={Boolean(s.two_way)} disabled={saving} onChange={(v) => patch({ settings: { two_way: v } })} />
            <Toggle id={`pn-${it.id}`} label="Add new appointments to this calendar" hint={`New appointments you create in “${workspaces.find((w) => w.id === it.workspace_id)?.name ?? 'the workspace'}” from now on are added there.`} checked={Boolean(s.push_new)} disabled={saving || !s.two_way} onChange={(v) => patch({ settings: { push_new: v } })} />
            {it.provider === 'google' && <p className="text-xs text-muted-foreground">Repeating series are imported once with their rule; changes to a single occurrence of a series stay in Google.</p>}
            {it.provider === 'microsoft' && <p className="text-xs text-muted-foreground">Appointments from 30 days ago to a year ahead are imported, repeating ones as single occurrences.</p>}
          </section>
        )}

        {hasMail && (
          <section className="grid gap-1 rounded-lg border p-3">
            <h3 className="flex items-center gap-2 text-sm font-medium"><Mail className="size-4" />{MAIL_LABEL[it.provider]} attachments</h3>
            <Toggle id={`im-${it.id}`} label="Import PDF and image attachments into Documents" hint="Read-only: mails are never changed or deleted. Starts with the last 14 days; files up to 10 MB; duplicates are skipped." checked={Boolean(s.import_mail)} disabled={saving} onChange={(v) => patch({ settings: { import_mail: v } })} />
            <Field label="Only mails whose subject or sender contains (comma-separated, empty = all)" htmlFor={`mf-${it.id}`}>
              <Input id={`mf-${it.id}`} value={filter} maxLength={300} placeholder="Rechnung, invoice, Vertrag" onChange={(e) => setFilter(e.target.value)}
                onBlur={() => { if (filter !== (s.mail_filter ?? '')) void patch({ settings: { mail_filter: filter } }, 'Filter saved'); }} />
            </Field>
            <MailLog id={it.id} />
          </section>
        )}

        <Button size="sm" variant="ghost" className="w-fit text-destructive" onClick={() => setDisconnect(true)}><Unplug />Disconnect</Button>
      </div>

      <Dialog open={Boolean(confirmCal)} onOpenChange={(o) => !o && setConfirmCal(null)}>
        <DialogContent title="Switch calendar?" description="Appointments imported from the current calendar are removed from Life OS (they stay in the calendar itself), then the new one is imported.">
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirmCal(null)}>Cancel</Button>
            <Button loading={saving} onClick={async () => { const c = confirmCal!; setConfirmCal(null); setPickCal(false); await patch({ settings: { calendar_id: c.id, calendar_name: c.name } }, `Switched to ${c.name}`); void syncNow(); }}>Switch</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      <DisconnectDialog it={it} open={disconnect} onOpenChange={setDisconnect} />
    </Card>
  );
}

function Toggle({ id, label, hint, checked, onChange, disabled }: { id: string; label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 py-1.5">
      <label htmlFor={id} className="text-sm">{label}{hint && <span className="block text-xs text-muted-foreground">{hint}</span>}</label>
      <Switch id={id} checked={checked} disabled={disabled} onCheckedChange={onChange} />
    </div>
  );
}

const MAIL_TONE: Record<MailImport['status'], 'success' | 'default' | 'outline' | 'danger'> = { imported: 'success', duplicate: 'default', skipped: 'outline', failed: 'danger' };

function MailLog({ id }: { id: string }) {
  const log = useRows<MailImport>('mail_imports', { scoped: false, key: id, build: (q) => q.eq('integration_id', id).order('created_at', { ascending: false }).limit(8) });
  if (!log.data?.length) return <p className="pt-1 text-xs text-muted-foreground">Nothing imported yet.</p>;
  return (
    <ul className="mt-1 divide-y rounded-md border text-xs">
      {log.data.map((m) => (
        <li key={m.id} className="flex flex-wrap items-center gap-2 px-2.5 py-1.5">
          <Badge tone={MAIL_TONE[m.status]}>{m.status}</Badge>
          <span className="min-w-0 flex-1 truncate">{m.file_name} <span className="text-muted-foreground">· {m.subject ?? m.sender}</span></span>
          {m.detail && m.status !== 'imported' && <span className="text-muted-foreground">{m.detail}</span>}
          {m.document_id && <Link href={`/documents?open=${m.document_id}`} className="inline-flex items-center gap-1 text-primary hover:underline"><FileDown className="size-3" />Open</Link>}
        </li>
      ))}
    </ul>
  );
}

function DisconnectDialog({ it, open, onOpenChange }: { it: Integration; open: boolean; onOpenChange: (o: boolean) => void }) {
  const invalidate = useInvalidate();
  const [events, setEvents] = React.useState<'keep' | 'delete'>('keep');
  const [busy, setBusy] = React.useState(false);
  async function go() {
    setBusy(true);
    try {
      const r = await api<{ revoked: boolean; removed: number }>(`/api/integrations/connection/${it.id}?events=${events}`, { method: 'DELETE' });
      await invalidate('integrations', 'events');
      toast.success(`Disconnected${r.removed ? ` · ${r.removed} appointments removed` : ''}${it.provider === 'microsoft' ? ' — also remove Life OS at myapps.microsoft.com' : ''}`);
      onOpenChange(false);
    } catch (e) { toast.error(errorMessage(e)); }
    finally { setBusy(false); }
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title={`Disconnect ${it.account_email}?`} description="Life OS stops syncing and deletes the stored access. Nothing is deleted in your Google or Microsoft account. Imported documents stay.">
        <div className="grid gap-2 text-sm">
          <label className="flex items-center gap-2"><input type="radio" name="ev" checked={events === 'keep'} onChange={() => setEvents('keep')} />Keep imported appointments as normal Life OS appointments</label>
          <label className="flex items-center gap-2"><input type="radio" name="ev" checked={events === 'delete'} onChange={() => setEvents('delete')} />Remove imported appointments from Life OS</label>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="destructive" loading={busy} onClick={go}>Disconnect</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
