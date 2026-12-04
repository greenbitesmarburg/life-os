'use client';
import * as React from 'react';
import Link from 'next/link';
import useSWR from 'swr';
import { formatDistanceToNow } from 'date-fns';
import { Bell, CheckCheck } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useInvalidate } from '@/lib/data';
import type { AppNotification } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/menu';
import { cn } from '@/lib/utils';

export function useUnread() {
  return useSWR('unread', async () => {
    const { data, error } = await supabase().from('notifications').select('*').is('read_at', null).order('created_at', { ascending: false }).limit(30);
    if (error) throw error;
    return data as AppNotification[];
  });
}

export async function markRead(ids: string[] | 'all') {
  const q = supabase().from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null);
  const { error } = ids === 'all' ? await q : await q.in('id', ids);
  if (error) throw error;
}

export function NotificationBell() {
  const { data, mutate } = useUnread();
  const invalidate = useInvalidate();
  const [open, setOpen] = React.useState(false);
  const count = data?.length ?? 0;
  const readAll = async () => { await markRead('all'); void mutate([], false); void invalidate('notifications'); };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon-sm" className="relative" aria-label={`Notifications${count ? `, ${count} unread` : ''}`}>
          <Bell />
          {count > 0 && <span className="absolute -right-0.5 -top-0.5 grid min-w-4 place-items-center rounded-full bg-destructive px-1 text-[10px] font-semibold leading-4 text-white">{count > 9 ? '9+' : count}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[min(92vw,380px)] p-0">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <p className="text-sm font-semibold">Notifications</p>
          {count > 0 && <Button size="sm" variant="ghost" onClick={readAll}><CheckCheck />Mark all read</Button>}
        </div>
        <ul className="max-h-[60vh] overflow-y-auto">
          {count === 0 && <li className="px-4 py-8 text-center text-sm text-muted-foreground">You’re all caught up.</li>}
          {data?.map((n) => (
            <li key={n.id}>
              <Link href={n.link ?? '/notifications'} onClick={async () => { setOpen(false); await markRead([n.id]); void mutate(); }} className="block border-b px-4 py-3 last:border-0 hover:bg-muted">
                <p className={cn('text-sm font-medium', n.kind.endsWith('overdue') && 'text-destructive')}>{n.title}</p>
                {n.body && <p className="text-xs text-muted-foreground">{n.body}</p>}
                <p className="mt-0.5 text-[11px] text-muted-foreground">{formatDistanceToNow(new Date(n.created_at), { addSuffix: true })}</p>
              </Link>
            </li>
          ))}
        </ul>
        <Link href="/notifications" onClick={() => setOpen(false)} className="block border-t px-4 py-2.5 text-center text-sm text-primary hover:bg-muted">All notifications & settings</Link>
      </PopoverContent>
    </Popover>
  );
}
