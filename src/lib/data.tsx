'use client';
import * as React from 'react';
import useSWR, { useSWRConfig, type SWRConfiguration } from 'swr';
import type { User } from '@supabase/supabase-js';
import { supabase } from './supabase/client';
import type { Account, Category, CategoryScope, Profile, Workspace } from './types';
import { DEFAULT_PREFS } from './domain/notifications';

// ───────────────────────── app context ─────────────────────────

export const ALL = 'all';

interface AppCtx {
  user: User;
  profile: Profile;
  workspaces: Workspace[];           // active (non-archived) workspaces
  allWorkspaces: Workspace[];        // including archived
  categories: Category[];
  accounts: Account[];
  selected: string;                  // workspace id or 'all'
  setSelected: (id: string) => void;
  /** workspace ids the current view covers */
  scope: string[];
  /** where new records go by default */
  defaultWorkspaceId: string;
  workspace: (id: string | null | undefined) => Workspace | undefined;
  categoriesFor: (workspaceId: string, scope: CategoryScope, financeKind?: 'income' | 'expense') => Category[];
  accountsFor: (workspaceId: string) => Account[];
  refreshMeta: () => Promise<void>;
  refreshProfile: () => Promise<void>;
}

const Ctx = React.createContext<AppCtx | null>(null);

export function useApp(): AppCtx {
  const v = React.useContext(Ctx);
  if (!v) throw new Error('useApp outside AppProvider');
  return v;
}

async function loadMeta() {
  const db = supabase();
  const [ws, cats, accs] = await Promise.all([
    db.from('workspaces').select('*').order('position').order('created_at'),
    db.from('categories').select('*').order('name'),
    db.from('accounts').select('*').order('created_at'),
  ]);
  if (ws.error) throw ws.error;
  if (cats.error) throw cats.error;
  if (accs.error) throw accs.error;
  return { workspaces: ws.data as Workspace[], categories: cats.data as Category[], accounts: accs.data as Account[] };
}

export function AppProvider({ user, initialProfile, children }: { user: User; initialProfile: Profile; children: React.ReactNode }) {
  const meta = useSWR('meta', loadMeta, { revalidateOnFocus: false });
  const profileSwr = useSWR('profile', async () => {
    const { data, error } = await supabase().from('profiles').select('*').eq('id', user.id).single();
    if (error) throw error;
    return data as Profile;
  }, { fallbackData: initialProfile, revalidateOnFocus: false });

  const [selected, setSelectedState] = React.useState<string>(ALL);
  React.useEffect(() => {
    try { const v = localStorage.getItem('lifeos.workspace'); if (v) setSelectedState(v); } catch { /* storage blocked */ }
  }, []);
  const setSelected = React.useCallback((id: string) => {
    setSelectedState(id);
    try { localStorage.setItem('lifeos.workspace', id); } catch { /* storage blocked */ }
  }, []);

  const allWorkspaces = React.useMemo(() => meta.data?.workspaces ?? [], [meta.data]);
  const workspaces = React.useMemo(() => allWorkspaces.filter((w) => !w.archived), [allWorkspaces]);
  const categories = React.useMemo(() => meta.data?.categories ?? [], [meta.data]);
  const accounts = React.useMemo(() => meta.data?.accounts ?? [], [meta.data]);

  // fall back to "all" if the stored workspace no longer exists
  React.useEffect(() => {
    if (meta.data && selected !== ALL && !workspaces.some((w) => w.id === selected)) setSelected(ALL);
  }, [meta.data, selected, workspaces, setSelected]);

  const scope = React.useMemo(() => (selected === ALL ? workspaces.map((w) => w.id) : [selected]), [selected, workspaces]);
  const personal = workspaces.find((w) => w.kind === 'personal') ?? workspaces[0];
  const defaultWorkspaceId = selected !== ALL ? selected : personal?.id ?? '';

  const value = React.useMemo<AppCtx | null>(() => {
    if (!meta.data) return null;
    const profile = { ...profileSwr.data!, notification_prefs: { ...DEFAULT_PREFS, ...(profileSwr.data?.notification_prefs ?? {}) } };
    return {
      user, profile, workspaces, allWorkspaces, categories, accounts, selected, setSelected, scope, defaultWorkspaceId,
      workspace: (id) => allWorkspaces.find((w) => w.id === id),
      categoriesFor: (wsId, sc, fk) => categories.filter((c) => c.workspace_id === wsId && c.scope === sc && (!fk || !c.finance_kind || c.finance_kind === fk)),
      accountsFor: (wsId) => accounts.filter((a) => a.workspace_id === wsId && !a.archived),
      refreshMeta: async () => { await meta.mutate(); },
      refreshProfile: async () => { await profileSwr.mutate(); },
    };
  }, [meta, profileSwr, user, workspaces, allWorkspaces, categories, accounts, selected, setSelected, scope, defaultWorkspaceId]);

  if (meta.error) {
    return (
      <div className="grid min-h-dvh place-items-center p-6 text-center">
        <div>
          <p className="font-medium">Could not load your workspaces.</p>
          <p className="mt-1 text-sm text-muted-foreground">{String(meta.error.message ?? meta.error)}</p>
          <button className="mt-4 text-sm text-primary underline" onClick={() => meta.mutate()}>Try again</button>
        </div>
      </div>
    );
  }
  if (!value) {
    return <div className="grid min-h-dvh place-items-center"><div className="size-8 animate-spin rounded-full border-2 border-primary border-t-transparent" aria-label="Loading" /></div>;
  }
  return <Ctx.Provider value={value}><Realtime />{children}</Ctx.Provider>;
}

// ───────────────────────── table queries ─────────────────────────

type Builder = ReturnType<ReturnType<ReturnType<typeof supabase>['from']>['select']>;

/**
 * Loads rows of a workspace-scoped table for the current workspace selection.
 * The SWR key starts with the table name so mutations can revalidate every view of that table.
 */
const PAGE = 1000;
const PAGED_MAX = 50_000;

export function useRows<T>(
  table: string,
  opts: { select?: string; key?: string; build?: (q: Builder) => Builder; scoped?: boolean; enabled?: boolean; paged?: boolean } = {},
  config?: SWRConfiguration,
) {
  const { scope } = useApp();
  const scoped = opts.scoped ?? true;
  const key = opts.enabled === false ? null : [table, scoped ? scope.join(',') : '-', opts.key ?? ''];
  return useSWR<T[]>(
    key,
    async () => {
      const make = () => {
        let q = supabase().from(table).select(opts.select ?? '*') as Builder;
        if (scoped) q = q.in('workspace_id', scope.length ? scope : ['00000000-0000-0000-0000-000000000000']);
        return opts.build ? opts.build(q) : q;
      };
      if (!opts.paged) {
        const { data, error } = await make();
        if (error) throw error;
        return (data ?? []) as T[];
      }
      // The Supabase API returns at most 1000 rows per request; page through so long histories aren't cut off.
      const out: T[] = [];
      for (let from = 0; from < PAGED_MAX; from += PAGE) {
        const { data, error } = await make().range(from, from + PAGE - 1);
        if (error) throw error;
        out.push(...((data ?? []) as T[]));
        if (!data || data.length < PAGE) break;
      }
      return out;
    },
    { keepPreviousData: true, ...config },
  );
}

/** Revalidate every cached query of the given tables. */
export function useInvalidate() {
  const { mutate } = useSWRConfig();
  return React.useCallback(
    (...tables: string[]) => mutate((key) => Array.isArray(key) && tables.includes(key[0] as string), undefined, { revalidate: true }),
    [mutate],
  );
}

function Realtime() {
  const invalidate = useInvalidate();
  const { mutate } = useSWRConfig();
  React.useEffect(() => {
    const db = supabase();
    const tables = ['tasks', 'notifications', 'inbox_items', 'transactions', 'events'];
    const ch = db.channel('lifeos-changes');
    for (const t of tables) {
      ch.on('postgres_changes', { event: '*', schema: 'public', table: t }, () => {
        void invalidate(t);
        if (t === 'notifications') void mutate('unread');
      });
    }
    ch.subscribe();
    return () => { void db.removeChannel(ch); };
  }, [invalidate, mutate]);
  return null;
}
