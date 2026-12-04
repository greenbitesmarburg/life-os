'use client';
import * as React from 'react';
import Link from 'next/link';
import { formatDistanceToNow } from 'date-fns';
import { toast } from 'sonner';
import { CheckCheck, Trash2 } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useInvalidate, useRows } from '@/lib/data';
import type { AppNotification } from '@/lib/types';
import { cn, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardHeader, EmptyState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { markRead, useUnread } from '@/components/shell/notification-bell';
import { NotificationPrefsForm } from '@/components/notification-prefs';

export default function NotificationsPage() {
  const invalidate = useInvalidate();
  const unread = useUnread();
  const [filter, setFilter] = React.useState<'unread' | 'all'>('unread');
  const { data, isLoading } = useRows<AppNotification>('notifications', {
    scoped: false, key: filter,
    build: (b) => (filter === 'unread' ? b.is('read_at', null) : b).order('created_at', { ascending: false }).limit(200),
  });
  const refresh = () => { void invalidate('notifications'); void unread.mutate(); };

  async function read(ids: string[] | 'all') {
    try { await markRead(ids); refresh(); } catch (e) { toast.error(errorMessage(e)); }
  }
  async function clearRead() {
    const { error } = await supabase().from('notifications').delete().not('read_at', 'is', null);
    if (error) return toast.error(errorMessage(error));
    refresh();
    toast.success('Read notifications cleared');
  }

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader title="Notifications" subtitle="Reminders for deadlines, payments, appointments and contract cancellations." />
      <Tabs defaultValue="list">
        <TabsList>
          <TabsTrigger value="list">Reminders</TabsTrigger>
          <TabsTrigger value="prefs">Preferences</TabsTrigger>
        </TabsList>
        <TabsContent value="list">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-lg border p-0.5 text-sm" role="group" aria-label="Filter">
              {(['unread', 'all'] as const).map((f) => (
                <button key={f} onClick={() => setFilter(f)} aria-pressed={filter === f} className={cn('rounded-md px-3 py-1', filter === f && 'bg-accent font-medium text-accent-foreground')}>{f === 'unread' ? 'Unread' : 'All'}</button>
              ))}
            </div>
            <Button size="sm" variant="outline" className="ml-auto" onClick={() => read('all')} disabled={!unread.data?.length}><CheckCheck />Mark all read</Button>
            <Button size="sm" variant="ghost" onClick={clearRead}><Trash2 />Clear read</Button>
          </div>
          {isLoading && !data ? <Skeleton className="h-64" /> : !data?.length ? (
            <EmptyState title={filter === 'unread' ? 'All caught up' : 'No notifications yet'} body="Reminders appear here based on your preferences." />
          ) : (
            <Card className="overflow-hidden">
              <ul>
                {data.map((n) => (
                  <li key={n.id} className={cn('flex items-start gap-3 border-b px-4 py-3 last:border-0', !n.read_at && 'bg-accent/30')}>
                    <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', n.read_at ? 'bg-transparent' : 'bg-primary')} aria-hidden />
                    <div className="min-w-0 flex-1">
                      {n.link ? <Link href={n.link} onClick={() => !n.read_at && read([n.id])} className="text-sm font-medium hover:underline">{n.title}</Link> : <p className="text-sm font-medium">{n.title}</p>}
                      {n.body && <p className="text-sm text-muted-foreground">{n.body}</p>}
                      <p className="mt-0.5 text-xs text-muted-foreground">{formatDistanceToNow(new Date(n.created_at), { addSuffix: true })}</p>
                    </div>
                    {!n.read_at && <Button size="icon-sm" variant="ghost" onClick={() => read([n.id])} aria-label="Mark as read"><CheckCheck /></Button>}
                  </li>
                ))}
              </ul>
            </Card>
          )}
        </TabsContent>
        <TabsContent value="prefs">
          <Card>
            <CardHeader title="What to remind you about" subtitle="Changes save automatically." />
            <div className="px-4 pb-4"><NotificationPrefsForm /></div>
          </Card>
        </TabsContent>
      </Tabs>
    </div>
  );
}
