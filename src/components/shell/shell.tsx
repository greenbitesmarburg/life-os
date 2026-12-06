'use client';
import * as React from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { AnimatePresence, motion } from 'framer-motion';
import { useTheme } from 'next-themes';
import { ChevronsLeft, ChevronsRight, Layers, LogOut, Menu as MenuIcon, Monitor, Moon, Search, Settings, Sun, Plus, Check, MoreHorizontal } from 'lucide-react';
import { cn, colorVar } from '@/lib/utils';
import { ALL, useApp } from '@/lib/data';
import { supabase } from '@/lib/supabase/client';
import { Button } from '@/components/ui/button';
import { Menu, MenuContent, MenuItem, MenuLabel, MenuSeparator, MenuTrigger, Tip } from '@/components/ui/menu';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { NAV, SECONDARY, MOBILE } from './nav';
import { CommandPalette } from './command-palette';
import { NotificationBell } from './notification-bell';
import { QuickAddProvider, QuickAddFab } from './quick-add';
import { useNotificationSync } from './use-notification-sync';
import { OfflineBanner, PwaRuntime } from '@/components/experience/pwa';
import { useAutoBackup } from '@/components/experience/backups';
import { AssistantButton, AssistantProvider } from '@/components/assistant/assistant';

export function Shell({ children }: { children: React.ReactNode }) {
  const [collapsed, setCollapsed] = React.useState(false);
  const [paletteOpen, setPaletteOpen] = React.useState(false);
  const [moreOpen, setMoreOpen] = React.useState(false);
  const pathname = usePathname();
  useNotificationSync();
  useAutoBackup();

  React.useEffect(() => {
    try { setCollapsed(localStorage.getItem('lifeos.sidebar') === '1'); } catch { /* ignore */ }
  }, []);
  const toggle = () => setCollapsed((c) => { try { localStorage.setItem('lifeos.sidebar', c ? '0' : '1'); } catch { /* ignore */ } return !c; });

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPaletteOpen((o) => !o); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  React.useEffect(() => setMoreOpen(false), [pathname]);

  return (
    <QuickAddProvider>
      <AssistantProvider>
      <a href="#main" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[60] focus:rounded-md focus:bg-card focus:px-3 focus:py-2">Skip to content</a>
      <div className="flex min-h-dvh">
        <aside className={cn('sticky top-0 hidden h-dvh shrink-0 flex-col border-r bg-sidebar transition-[width] duration-200 md:flex', collapsed ? 'w-[68px]' : 'w-64')}>
          <div className={cn('flex h-14 items-center gap-2 px-4', collapsed && 'justify-center px-0')}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/icon.svg" alt="" className="size-7" />
            {!collapsed && <span className="font-semibold tracking-tight">Life OS</span>}
          </div>
          <nav className="flex-1 space-y-0.5 overflow-y-auto px-2 py-2" aria-label="Main">
            {NAV.map((n) => <NavLink key={n.href} {...n} collapsed={collapsed} />)}
            <WorkspaceList collapsed={collapsed} />
          </nav>
          <div className="space-y-0.5 border-t px-2 py-2">
            {SECONDARY.map((n) => <NavLink key={n.href} {...n} collapsed={collapsed} />)}
            <button onClick={toggle} className={cn('flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm text-muted-foreground hover:bg-muted', collapsed && 'justify-center px-0')} aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}>
              {collapsed ? <ChevronsRight className="size-4" /> : <><ChevronsLeft className="size-4" />Collapse</>}
            </button>
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b bg-background/85 px-3 backdrop-blur md:px-6">
            <div className="md:hidden">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src="/icon.svg" alt="Life OS" className="size-7" />
            </div>
            <WorkspaceSwitcher />
            <button onClick={() => setPaletteOpen(true)} className="ml-auto flex h-9 min-w-0 items-center gap-2 rounded-lg border bg-card px-3 text-sm text-muted-foreground hover:bg-muted md:ml-2 md:w-72" aria-label="Search and commands">
              <Search className="size-4 shrink-0" />
              <span className="hidden truncate sm:inline">Search or jump to…</span>
              <kbd className="ml-auto hidden rounded border bg-muted px-1.5 text-[10px] font-medium md:inline">⌘K</kbd>
            </button>
            <div className="flex items-center gap-1 md:ml-auto">
              <AssistantButton />
              <NotificationBell />
              <ThemeToggle />
              <UserMenu />
            </div>
          </header>
          <main id="main" className="mx-auto w-full max-w-7xl flex-1 px-4 pb-28 pt-5 md:px-6 md:pb-24">
            <PwaRuntime />
            <OfflineBanner />
            <AnimatePresence mode="wait" initial={false}>
              <motion.div key={pathname} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }}>
                {children}
              </motion.div>
            </AnimatePresence>
          </main>
        </div>
      </div>

      {/* mobile bottom navigation */}
      <nav className="fixed inset-x-0 bottom-0 z-40 grid grid-cols-5 border-t bg-card/95 pb-safe backdrop-blur md:hidden" aria-label="Mobile">
        {MOBILE.map((href) => {
          const n = NAV.find((x) => x.href === href)!;
          const active = href === '/' ? pathname === '/' : pathname.startsWith(href);
          return (
            <Link key={href} href={href} className={cn('flex flex-col items-center gap-0.5 py-2 text-[11px]', active ? 'text-primary' : 'text-muted-foreground')} aria-current={active ? 'page' : undefined}>
              <n.icon className="size-5" />{n.label === 'Dashboard' ? 'Home' : n.label}
            </Link>
          );
        })}
        <button onClick={() => setMoreOpen(true)} className="flex flex-col items-center gap-0.5 py-2 text-[11px] text-muted-foreground"><MoreHorizontal className="size-5" />More</button>
      </nav>
      <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent title="Menu">
          <div className="grid grid-cols-3 gap-2">
            {[...NAV, ...SECONDARY].map((n) => (
              <Link key={n.href} href={n.href} className="flex flex-col items-center gap-1.5 rounded-xl border p-3 text-xs hover:bg-muted"><n.icon className="size-5 text-primary" />{n.label}</Link>
            ))}
          </div>
          <div className="mt-5"><WorkspaceList collapsed={false} /></div>
        </SheetContent>
      </Dialog>

      <QuickAddFab />
      <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
      </AssistantProvider>
    </QuickAddProvider>
  );
}

function NavLink({ href, label, icon: Icon, collapsed }: { href: string; label: string; icon: React.ComponentType<{ className?: string }>; collapsed: boolean }) {
  const pathname = usePathname();
  const active = href === '/' ? pathname === '/' : pathname.startsWith(href);
  const link = (
    <Link href={href} aria-current={active ? 'page' : undefined} className={cn('relative flex items-center gap-3 rounded-lg px-3 py-2 text-sm transition-colors', active ? 'bg-card font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:bg-muted hover:text-foreground', collapsed && 'justify-center px-0')}>
      {active && <motion.span layoutId="nav-active" className="absolute inset-y-1.5 left-0 w-0.5 rounded-full bg-primary" />}
      <Icon className="size-4 shrink-0" />
      {!collapsed && label}
      {collapsed && <span className="sr-only">{label}</span>}
    </Link>
  );
  return collapsed ? <Tip label={label}>{link}</Tip> : link;
}

function WorkspaceList({ collapsed }: { collapsed: boolean }) {
  const { workspaces, selected, setSelected } = useApp();
  const router = useRouter();
  if (collapsed) return null;
  return (
    <div className="pt-5">
      <div className="mb-1 flex items-center justify-between px-3">
        <span className="text-xs font-medium uppercase tracking-wider text-muted-foreground">Workspaces</span>
        <button onClick={() => router.push('/settings?tab=workspaces')} className="rounded p-0.5 text-muted-foreground hover:bg-muted" aria-label="Manage workspaces"><Plus className="size-3.5" /></button>
      </div>
      <button onClick={() => setSelected(ALL)} className={cn('flex w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-sm hover:bg-muted', selected === ALL ? 'font-medium text-foreground' : 'text-muted-foreground')}>
        <Layers className="size-3.5" /> All workspaces {selected === ALL && <Check className="ml-auto size-3.5" />}
      </button>
      {workspaces.map((w) => (
        <button key={w.id} onClick={() => setSelected(w.id)} className={cn('flex w-full items-center gap-2.5 rounded-lg px-3 py-1.5 text-sm hover:bg-muted', selected === w.id ? 'font-medium text-foreground' : 'text-muted-foreground')}>
          <span className="size-2.5 rounded-full" style={{ background: colorVar(w.color) }} />
          <span className="truncate">{w.name}</span>
          {selected === w.id && <Check className="ml-auto size-3.5" />}
        </button>
      ))}
    </div>
  );
}

function WorkspaceSwitcher() {
  const { workspaces, selected, setSelected, workspace } = useApp();
  const current = selected === ALL ? null : workspace(selected);
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="ghost" size="sm" className="h-9 max-w-[46vw] gap-2 px-2.5 md:max-w-xs">
          {current ? <span className="size-2.5 shrink-0 rounded-full" style={{ background: colorVar(current.color) }} /> : <Layers />}
          <span className="truncate">{current?.name ?? 'All workspaces'}</span>
        </Button>
      </MenuTrigger>
      <MenuContent align="start">
        <MenuLabel>View</MenuLabel>
        <MenuItem onSelect={() => setSelected(ALL)}><Layers />All workspaces{selected === ALL && <Check className="ml-auto" />}</MenuItem>
        <MenuSeparator />
        {workspaces.map((w) => (
          <MenuItem key={w.id} onSelect={() => setSelected(w.id)}>
            <span className="size-2.5 rounded-full" style={{ background: colorVar(w.color) }} />
            <span className="truncate">{w.name}</span>
            <span className="ml-auto text-xs capitalize text-muted-foreground">{selected === w.id ? <Check /> : w.kind}</span>
          </MenuItem>
        ))}
        <MenuSeparator />
        <MenuItem asChild><Link href="/settings?tab=workspaces"><Plus />New workspace</Link></MenuItem>
      </MenuContent>
    </Menu>
  );
}

function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  return (
    <Menu>
      <MenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" aria-label="Theme"><Sun className="dark:hidden" /><Moon className="hidden dark:block" /></Button>
      </MenuTrigger>
      <MenuContent>
        {[{ v: 'light', l: 'Light', i: Sun }, { v: 'dark', l: 'Dark', i: Moon }, { v: 'system', l: 'System', i: Monitor }].map(({ v, l, i: I }) => (
          <MenuItem key={v} onSelect={() => setTheme(v)}><I />{l}{theme === v && <Check className="ml-auto" />}</MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

function UserMenu() {
  const { profile, user } = useApp();
  const router = useRouter();
  const initials = (profile.display_name ?? user.email ?? '?').slice(0, 2).toUpperCase();
  return (
    <Menu>
      <MenuTrigger asChild>
        <button className="grid size-8 place-items-center rounded-full bg-accent text-xs font-semibold text-accent-foreground" aria-label="Account menu">{initials}</button>
      </MenuTrigger>
      <MenuContent>
        <MenuLabel className="max-w-[14rem] truncate">{user.email}</MenuLabel>
        <MenuItem asChild><Link href="/settings"><Settings />Settings</Link></MenuItem>
        <MenuItem asChild className="md:hidden"><Link href="/notifications"><MenuIcon />Notifications</Link></MenuItem>
        <MenuSeparator />
        <MenuItem onSelect={async () => { await supabase().auth.signOut(); router.replace('/login'); router.refresh(); }}><LogOut />Sign out</MenuItem>
      </MenuContent>
    </Menu>
  );
}
