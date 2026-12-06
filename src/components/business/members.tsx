'use client';
import * as React from 'react';
import useSWR from 'swr';
import { toast } from 'sonner';
import { Copy, LogOut, Trash2, UserPlus } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp } from '@/lib/data';
import type { Workspace } from '@/lib/types';
import { AREAS, level, normaliseAccess, presetOf, ROLE_PRESETS, type Access, type BaseRole, type Level } from '@/lib/domain/business';
import { fmtDate } from '@/lib/domain/dates';
import { errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Badge, Skeleton } from '@/components/ui/misc';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { isMissingTable, MigrationNeeded } from '@/components/finance/wealth';
import { BUSINESS_MIGRATION } from './shared';

interface Person { user_id: string; role: BaseRole; access: Access | null; display_name: string | null; email: string; joined_at: string }
interface Invite { id: string; email: string; role: 'editor' | 'viewer'; access: Access; expires_at: string; accepted_at: string | null; created_at: string }

const LEVEL_LABEL: Record<Level, string> = { none: 'No access', read: 'Read', write: 'Read & write' };

function roleLabel(role: BaseRole, access: Access | null) {
  const p = presetOf(role, access);
  return p === 'owner' ? 'Owner' : p === 'custom' ? 'Custom' : ROLE_PRESETS.find((x) => x.id === p)!.label;
}

async function sha256Hex(s: string) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Role picker: a preset, or per-area levels. Returns the base role and the stored limits. */
function RolePicker({ role, access, onChange, idPrefix }: { role: Exclude<BaseRole, 'owner'>; access: Access; onChange: (role: Exclude<BaseRole, 'owner'>, access: Access) => void; idPrefix: string }) {
  const preset = presetOf(role, access);
  const [custom, setCustom] = React.useState(preset === 'custom');
  return (
    <div className="grid gap-2">
      <Field label="Role" htmlFor={`${idPrefix}-role`} hint={custom ? 'Set each area separately.' : ROLE_PRESETS.find((p) => p.id === preset)?.description}>
        <Select id={`${idPrefix}-role`} value={custom ? 'custom' : preset} onChange={(e) => {
          if (e.target.value === 'custom') { setCustom(true); return; }
          setCustom(false);
          const p = ROLE_PRESETS.find((x) => x.id === e.target.value)!;
          onChange(p.role, p.access);
        }}>
          {ROLE_PRESETS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          <option value="custom">Custom…</option>
        </Select>
      </Field>
      {custom && (
        <div className="grid gap-1.5 rounded-lg border p-2">
          {AREAS.map((a) => (
            <label key={a.value} className="flex items-center gap-2 text-sm">
              <span className="flex-1"><span className="font-medium">{a.label}</span> <span className="text-xs text-muted-foreground">{a.covers}</span></span>
              <Select aria-label={a.label} className="h-8 w-36 text-xs" value={level(role, access, a.value)}
                onChange={(e) => onChange('editor', normaliseAccess('editor', { ...Object.fromEntries(AREAS.map((x) => [x.value, level(role, access, x.value)])), [a.value]: e.target.value as Level }))}>
                {(['write', 'read', 'none'] as Level[]).map((l) => <option key={l} value={l}>{LEVEL_LABEL[l]}</option>)}
              </Select>
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

/** Members, roles and invitation links of one shared workspace. Owners manage; everyone else sees the list and can leave. */
export function MembersDialog({ workspace, onClose }: { workspace: Workspace; onClose: () => void }) {
  const { refreshMeta } = useApp();
  const me = useSWR('me', async () => (await supabase().auth.getUser()).data.user?.id ?? null);
  const people = useSWR(['people', workspace.id], async () => {
    const { data, error } = await supabase().rpc('workspace_people', { ws: workspace.id });
    if (error) throw error;
    return data as Person[];
  });
  const isOwner = me.data === workspace.owner_id;
  const invites = useSWR(isOwner ? ['invites', workspace.id] : null, async () => {
    const { data, error } = await supabase().from('workspace_invites').select('id, email, role, access, expires_at, accepted_at, created_at').eq('workspace_id', workspace.id).is('accepted_at', null).order('created_at', { ascending: false });
    if (error) throw error;
    return data as Invite[];
  });
  const [editing, setEditing] = React.useState<Person | null>(null);
  const [link, setLink] = React.useState<string | null>(null);
  const missing = (people.error && isMissingTable(people.error)) || (people.error && /workspace_people/.test(errorMessage(people.error)));

  async function saveMember(p: Person, role: Exclude<BaseRole, 'owner'>, access: Access) {
    const { error } = await supabase().from('workspace_members').update({ role, access: normaliseAccess(role, access) }).eq('workspace_id', workspace.id).eq('user_id', p.user_id);
    if (error) return toast.error(errorMessage(error));
    toast.success('Role saved');
    setEditing(null);
    void people.mutate();
  }
  async function removeMember(p: Person) {
    if (!confirm(`Remove ${p.display_name || p.email} from “${workspace.name}”? They lose access right away; what they created stays.`)) return;
    const { error } = await supabase().from('workspace_members').delete().eq('workspace_id', workspace.id).eq('user_id', p.user_id);
    if (error) return toast.error(errorMessage(error));
    void people.mutate();
  }
  async function leave() {
    if (!confirm(`Leave “${workspace.name}”? You need a new invitation to come back.`)) return;
    const { error } = await supabase().from('workspace_members').delete().eq('workspace_id', workspace.id).eq('user_id', me.data!);
    if (error) return toast.error(errorMessage(error));
    toast.success(`You left ${workspace.name}`);
    await refreshMeta();
    onClose();
  }
  async function revoke(i: Invite) {
    const { error } = await supabase().from('workspace_invites').delete().eq('id', i.id);
    if (error) return toast.error(errorMessage(error));
    void invites.mutate();
  }

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent wide title={`People in ${workspace.name}`} description={isOwner ? 'Invite people by link and decide what each of them can see and change.' : 'Who has access to this workspace.'}>
        {missing ? <MigrationNeeded file={BUSINESS_MIGRATION} /> : (
          <div className="grid gap-4">
            {!people.data ? <Skeleton className="h-24" /> : (
              <ul className="divide-y rounded-lg border">
                {people.data.map((p) => (
                  <li key={p.user_id} className="grid gap-2 px-3 py-2.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="truncate text-sm font-medium">{p.display_name || p.email}{p.user_id === me.data && <span className="font-normal text-muted-foreground"> (you)</span>}</p>
                        <p className="truncate text-xs text-muted-foreground">{p.email} · joined {fmtDate(p.joined_at)}</p>
                      </div>
                      <Badge tone={p.role === 'owner' ? 'lavender' : 'outline'}>{roleLabel(p.role, p.access)}</Badge>
                      {isOwner && p.role !== 'owner' && <>
                        <Button size="sm" variant="ghost" onClick={() => setEditing(editing?.user_id === p.user_id ? null : p)}>Change role</Button>
                        <Button size="icon-sm" variant="ghost" aria-label={`Remove ${p.display_name || p.email}`} onClick={() => removeMember(p)}><Trash2 /></Button>
                      </>}
                      {!isOwner && p.user_id === me.data && <Button size="sm" variant="ghost" onClick={leave}><LogOut />Leave</Button>}
                    </div>
                    {p.role !== 'owner' && presetOf(p.role, p.access) === 'custom' && editing?.user_id !== p.user_id && (
                      <p className="text-xs text-muted-foreground">{AREAS.map((a) => `${a.label}: ${LEVEL_LABEL[level(p.role, p.access, a.value)].toLowerCase()}`).join(' · ')}</p>
                    )}
                    {editing?.user_id === p.user_id && <MemberEditor person={p} onSave={(r, a) => saveMember(p, r, a)} onCancel={() => setEditing(null)} />}
                  </li>
                ))}
              </ul>
            )}

            {isOwner && (
              <>
                <InviteForm workspaceId={workspace.id} onCreated={(l) => { setLink(l); void invites.mutate(); }} />
                {link && (
                  <div className="grid gap-1.5 rounded-lg border border-primary/40 bg-primary/5 p-3 text-sm">
                    <p className="font-medium">Invitation link — copy it now, it’s shown only once</p>
                    <div className="flex gap-2"><Input readOnly value={link} onFocus={(e) => e.target.select()} aria-label="Invitation link" />
                      <Button size="sm" variant="outline" onClick={() => { void navigator.clipboard.writeText(link); toast.success('Link copied'); }}><Copy />Copy</Button></div>
                    <p className="text-xs text-muted-foreground">Send it yourself (e-mail, chat). It works once, for that e-mail address only, for 14 days. The person needs an account with the same e-mail.</p>
                  </div>
                )}
                {!!invites.data?.length && (
                  <div className="grid gap-1.5">
                    <p className="text-sm font-medium">Open invitations</p>
                    <ul className="divide-y rounded-lg border text-sm">
                      {invites.data.map((i) => {
                        const expired = new Date(i.expires_at) < new Date();
                        return (
                          <li key={i.id} className="flex items-center gap-2 px-3 py-2">
                            <span className="min-w-0 flex-1 truncate">{i.email}</span>
                            <Badge tone="outline">{roleLabel(i.role, i.access)}</Badge>
                            <span className={expired ? 'text-xs text-destructive' : 'text-xs text-muted-foreground'}>{expired ? 'expired' : `until ${fmtDate(i.expires_at)}`}</span>
                            <Button size="sm" variant="ghost" onClick={() => revoke(i)}>{expired ? 'Remove' : 'Revoke'}</Button>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function MemberEditor({ person, onSave, onCancel }: { person: Person; onSave: (role: Exclude<BaseRole, 'owner'>, access: Access) => void; onCancel: () => void }) {
  const [role, setRole] = React.useState<Exclude<BaseRole, 'owner'>>(person.role === 'viewer' ? 'viewer' : 'editor');
  const [access, setAccess] = React.useState<Access>(person.access ?? {});
  return (
    <div className="grid gap-2 rounded-lg bg-muted/40 p-2">
      <RolePicker idPrefix={`m-${person.user_id}`} role={role} access={access} onChange={(r, a) => { setRole(r); setAccess(a); }} />
      <div className="flex justify-end gap-2"><Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button><Button size="sm" onClick={() => onSave(role, access)}>Save role</Button></div>
    </div>
  );
}

function InviteForm({ workspaceId, onCreated }: { workspaceId: string; onCreated: (link: string) => void }) {
  const [email, setEmail] = React.useState('');
  const [role, setRole] = React.useState<'editor' | 'viewer'>('editor');
  const [access, setAccess] = React.useState<Access>({});
  const [busy, setBusy] = React.useState(false);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const mail = email.trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(mail)) return toast.error('Enter a valid e-mail address.');
    setBusy(true);
    const bytes = crypto.getRandomValues(new Uint8Array(24));
    const token = btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const { error } = await supabase().from('workspace_invites').insert({ workspace_id: workspaceId, email: mail, role, access: normaliseAccess(role, access), token_hash: await sha256Hex(token) });
    setBusy(false);
    if (error) return toast.error(errorMessage(error));
    setEmail('');
    onCreated(`${window.location.origin}/invite/${token}`);
  }
  return (
    <form onSubmit={submit} className="grid gap-2 rounded-lg border p-3">
      <p className="flex items-center gap-1.5 text-sm font-medium"><UserPlus className="size-4" />Invite someone</p>
      <Field label="E-mail" htmlFor="inv-mail"><Input id="inv-mail" type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@company.com" /></Field>
      <RolePicker idPrefix="inv" role={role} access={access} onChange={(r, a) => { setRole(r === 'viewer' ? 'viewer' : 'editor'); setAccess(a); }} />
      <div className="flex justify-end"><Button type="submit" size="sm" loading={busy}>Create invitation link</Button></div>
    </form>
  );
}
