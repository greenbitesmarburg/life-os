'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { Command } from 'cmdk';
import * as D from '@radix-ui/react-dialog';
import useSWR from 'swr';
import { CalendarDays, CheckSquare, FileText, Layers, Moon, ScrollText, Search, Sparkles, Sun, Wallet } from 'lucide-react';
import { useTheme } from 'next-themes';
import { supabase } from '@/lib/supabase/client';
import { ALL, useApp } from '@/lib/data';
import { fmtDate } from '@/lib/domain/dates';
import { colorVar } from '@/lib/utils';
import { NAV, SECONDARY } from './nav';
import { useQuickAdd, type QuickKind } from './quick-add';
import { useAssistant } from '@/components/assistant/assistant';

const KIND_ICON: Record<string, React.ComponentType<{ className?: string }>> = { task: CheckSquare, event: CalendarDays, contract: ScrollText, transaction: Wallet, document: FileText };
const KIND_LINK: Record<string, (id: string, at: string | null) => string> = {
  task: (id) => `/tasks?open=${id}`,
  event: (_id, at) => `/calendar?date=${at?.slice(0, 10) ?? ''}`,
  contract: (id) => `/contracts?open=${id}`,
  transaction: (id) => `/finance?tab=transactions&open=${id}`,
  document: (id) => `/documents?open=${id}`,
};

interface Hit { kind: string; id: string; workspace_id: string; title: string; subtitle: string | null; at: string | null }

export function CommandPalette({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const router = useRouter();
  const { workspaces, setSelected, workspace, scope } = useApp();
  const { open: quick } = useQuickAdd();
  const assistant = useAssistant();
  const { setTheme, resolvedTheme } = useTheme();
  const [q, setQ] = React.useState('');
  const [debounced, setDebounced] = React.useState('');
  React.useEffect(() => { const t = setTimeout(() => setDebounced(q.trim()), 200); return () => clearTimeout(t); }, [q]);
  React.useEffect(() => { if (!open) setQ(''); }, [open]);

  const { data: hits, isLoading } = useSWR(debounced.length >= 2 ? ['search', debounced, scope.join(',')] : null, async () => {
    const { data, error } = await supabase().rpc('search_all', { q: debounced, ws: scope });
    if (error) throw error;
    return data as Hit[];
  });

  const go = (href: string) => { onOpenChange(false); router.push(href); };
  const run = (fn: () => void) => { onOpenChange(false); setTimeout(fn, 50); };

  return (
    <D.Root open={open} onOpenChange={onOpenChange}>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-50 bg-black/40 backdrop-blur-[2px]" />
        <D.Content className="fixed left-1/2 top-[12vh] z-50 w-[calc(100vw-2rem)] max-w-xl -translate-x-1/2 overflow-hidden rounded-xl border bg-card shadow-2xl outline-none" aria-describedby={undefined}>
          <D.Title className="sr-only">Search and commands</D.Title>
          <Command shouldFilter={false} loop className="[&_[cmdk-group-heading]]:px-3 [&_[cmdk-group-heading]]:pb-1 [&_[cmdk-group-heading]]:pt-3 [&_[cmdk-group-heading]]:text-xs [&_[cmdk-group-heading]]:font-medium [&_[cmdk-group-heading]]:text-muted-foreground">
            <div className="flex items-center gap-2 border-b px-3">
              <Search className="size-4 text-muted-foreground" />
              <Command.Input value={q} onValueChange={setQ} placeholder="Search tasks, payments, contracts, documents… or type a command" className="h-12 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground" />
            </div>
            <Command.List className="max-h-[60vh] overflow-y-auto p-1.5">
              <Command.Empty className="px-3 py-8 text-center text-sm text-muted-foreground">{isLoading ? 'Searching…' : 'Nothing found.'}</Command.Empty>
              {hits && hits.length > 0 && (
                <Command.Group heading="Results">
                  {hits.map((h) => {
                    const Icon = KIND_ICON[h.kind] ?? FileText;
                    const ws = workspace(h.workspace_id);
                    return (
                      <Item key={h.kind + h.id} value={h.kind + h.id} onSelect={() => go(KIND_LINK[h.kind](h.id, h.at))}>
                        <Icon className="size-4 text-muted-foreground" />
                        <span className="min-w-0 flex-1 truncate">{h.title}</span>
                        <span className="hidden truncate text-xs text-muted-foreground sm:inline">{h.subtitle}{h.at ? ` · ${fmtDate(h.at)}` : ''}</span>
                        {ws && <span className="size-2 rounded-full" style={{ background: colorVar(ws.color) }} title={ws.name} />}
                      </Item>
                    );
                  })}
                </Command.Group>
              )}
              {filter(q, [
                ['New task', 'task'], ['New appointment', 'event'], ['New expense', 'expense'], ['New income', 'income'],
                ['Scan invoice', 'scan'], ['New contract', 'contract'], ['Upload document', 'document'], ['Inbox note', 'note'],
              ]).length > 0 && (
                <Command.Group heading="Create">
                  {filter(q, [
                    ['New task', 'task'], ['New appointment', 'event'], ['New expense', 'expense'], ['New income', 'income'],
                    ['Scan invoice', 'scan'], ['New contract', 'contract'], ['Upload document', 'document'], ['Inbox note', 'note'],
                  ]).map(([label, kind]) => <Item key={kind} value={label} onSelect={() => run(() => quick(kind as QuickKind))}>{label}</Item>)}
                </Command.Group>
              )}
              {assistant.enabled && (
                <Command.Group heading="Assistant">
                  {q.trim().length > 2 && <Item value={'ask:' + q} onSelect={() => run(() => assistant.open({ ask: q.trim() }))}><Sparkles className="size-4 text-lavender" /><span className="min-w-0 flex-1 truncate">Ask assistant: “{q.trim()}”</span><kbd className="text-[10px] text-muted-foreground">⌘J</kbd></Item>}
                  {([['Morning briefing', 'daily'], ['Evening review', 'evening'], ['Weekly review', 'weekly'], ['Monthly summary', 'monthly']] as const).filter(([l]) => match(q, l) || match(q, 'briefing review summary')).map(([label, type]) => (
                    <Item key={type} value={'brief:' + type} onSelect={() => run(() => assistant.open({ briefing: type }))}><Sparkles className="size-4 text-muted-foreground" />{label}</Item>
                  ))}
                </Command.Group>
              )}
              <Command.Group heading="Go to">
                {[...NAV, ...SECONDARY].filter((n) => match(q, n.label)).map((n) => <Item key={n.href} value={n.label} onSelect={() => go(n.href)}><n.icon className="size-4 text-muted-foreground" />{n.label}</Item>)}
              </Command.Group>
              <Command.Group heading="Workspace">
                {match(q, 'All workspaces') && <Item value="all-ws" onSelect={() => run(() => setSelected(ALL))}><Layers className="size-4 text-muted-foreground" />All workspaces</Item>}
                {workspaces.filter((w) => match(q, w.name)).map((w) => <Item key={w.id} value={'ws' + w.id} onSelect={() => run(() => setSelected(w.id))}><span className="size-2.5 rounded-full" style={{ background: colorVar(w.color) }} />Switch to {w.name}</Item>)}
                {match(q, 'theme dark light') && <Item value="theme" onSelect={() => run(() => setTheme(resolvedTheme === 'dark' ? 'light' : 'dark'))}>{resolvedTheme === 'dark' ? <Sun className="size-4" /> : <Moon className="size-4" />}Toggle dark mode</Item>}
              </Command.Group>
            </Command.List>
          </Command>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}

function match(q: string, label: string) {
  return !q.trim() || label.toLowerCase().includes(q.trim().toLowerCase());
}
function filter(q: string, list: [string, string][]) {
  return list.filter(([l]) => match(q, l));
}
function Item({ children, ...props }: React.ComponentProps<typeof Command.Item>) {
  return <Command.Item className="flex cursor-pointer items-center gap-2.5 rounded-lg px-3 py-2 text-sm data-[selected=true]:bg-muted" {...props}>{children}</Command.Item>;
}
