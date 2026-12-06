'use client';
import * as React from 'react';
import useSWR from 'swr';
import { toast } from 'sonner';
import { Archive, Download, Trash2 } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp } from '@/lib/data';
import { backupDue, type BackupFrequency } from '@/lib/domain/experience';
import { errorMessage } from '@/lib/utils';
import { isEnabled } from '@/lib/features';
import { Button } from '@/components/ui/button';
import { Field, Select } from '@/components/ui/form';
import { Card, CardHeader, Skeleton } from '@/components/ui/misc';

const kb = (n: number) => (n > 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

async function runBackup(scheduled: boolean): Promise<{ ok?: boolean; skipped?: boolean; error?: string; name?: string }> {
  const r = await fetch('/api/account/backup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ scheduled }) });
  return r.json().catch(() => ({ error: 'Backup failed' }));
}

/** Creates a due backup in the background, at most once per browser session. */
export function useAutoBackup() {
  const { profile, refreshProfile } = useApp();
  React.useEffect(() => {
    if (!isEnabled('backups') || !backupDue(profile.backup_frequency as BackupFrequency, profile.last_backup_at, new Date())) return;
    try { if (sessionStorage.getItem('lifeos.backup-tried')) return; sessionStorage.setItem('lifeos.backup-tried', '1'); } catch { /* storage blocked */ }
    const t = setTimeout(() => {
      void runBackup(true).then((r) => {
        if (r.ok) { toast.success('Scheduled backup saved', { description: 'Settings → Privacy & data → Backups' }); void refreshProfile(); }
      });
    }, 8000);   // after the app has settled
    return () => clearTimeout(t);
  }, [profile.backup_frequency, profile.last_backup_at, refreshProfile]);
}

/** Settings card: schedule, keep, back up now, list / download / delete stored backups. */
export function BackupSettings() {
  const { user, profile, refreshProfile } = useApp();
  const files = useSWR(['backups', user.id], async () => {
    const { data, error } = await supabase().storage.from('backups').list(user.id, { limit: 100, sortBy: { column: 'name', order: 'desc' } });
    if (error) throw error;
    return (data ?? []).filter((f) => f.name.endsWith('.json.gz'));
  });
  const [busy, setBusy] = React.useState(false);
  const missing = profile.backup_frequency === undefined;

  async function save(patch: { backup_frequency?: string; backup_keep?: number }) {
    const { error } = await supabase().from('profiles').update(patch).eq('id', user.id);
    if (error) return toast.error(errorMessage(error));
    await refreshProfile();
  }
  async function now() {
    setBusy(true);
    const r = await runBackup(false);
    setBusy(false);
    if (!r.ok) return toast.error(r.error ?? 'Backup failed');
    toast.success('Backup saved');
    void refreshProfile();
    void files.mutate();
  }
  async function download(name: string) {
    const { data, error } = await supabase().storage.from('backups').createSignedUrl(`${user.id}/${name}`, 60, { download: name });
    if (error) return toast.error(errorMessage(error));
    window.location.href = data.signedUrl;
  }
  async function remove(name: string) {
    if (!confirm(`Delete the backup ${name}? This can’t be undone.`)) return;
    const { error } = await supabase().storage.from('backups').remove([`${user.id}/${name}`]);
    if (error) return toast.error(errorMessage(error));
    void files.mutate();
  }

  return (
    <Card>
      <CardHeader icon={<Archive />} title="Backups" subtitle="A compressed copy of your data export, stored privately in your Life OS storage. Original files stay in the document vault." />
      <div className="grid gap-3 px-4 pb-4 text-sm">
        {missing ? <p className="text-muted-foreground">Run the database migration 20261211000012_experience.sql to use backups.</p> : (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <Field label="Automatic backup" htmlFor="bk-freq">
                <Select id="bk-freq" className="w-40" value={profile.backup_frequency ?? 'off'} onChange={(e) => save({ backup_frequency: e.target.value })}>
                  <option value="off">Off</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option>
                </Select>
              </Field>
              <Field label="Keep" htmlFor="bk-keep">
                <Select id="bk-keep" className="w-36" value={profile.backup_keep ?? 6} onChange={(e) => save({ backup_keep: Number(e.target.value) })}>
                  {[1, 3, 6, 12, 24].map((n) => <option key={n} value={n}>{n} newest</option>)}
                </Select>
              </Field>
              <Button size="sm" variant="outline" loading={busy} onClick={now}>Back up now</Button>
            </div>
            <p className="text-xs text-muted-foreground">
              {profile.last_backup_at ? `Last backup ${new Date(profile.last_backup_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}. ` : 'No backup yet. '}
              Scheduled backups are made in the background the next time you open Life OS after they’re due. Download one now and then to keep a copy outside Life OS.
            </p>
            {!files.data ? <Skeleton className="h-10" /> : files.data.length > 0 && (
              <ul className="divide-y rounded-lg border">
                {files.data.map((f) => (
                  <li key={f.name} className="flex items-center gap-2 px-3 py-2">
                    <span className="min-w-0 flex-1 truncate font-mono text-xs">{f.name}</span>
                    <span className="text-xs text-muted-foreground">{kb(Number(f.metadata?.size ?? 0))}</span>
                    <Button size="icon-sm" variant="ghost" aria-label={`Download ${f.name}`} onClick={() => download(f.name)}><Download /></Button>
                    <Button size="icon-sm" variant="ghost" aria-label={`Delete ${f.name}`} onClick={() => remove(f.name)}><Trash2 /></Button>
                  </li>
                ))}
              </ul>
            )}
          </>
        )}
      </div>
    </Card>
  );
}
