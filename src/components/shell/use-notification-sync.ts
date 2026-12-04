'use client';
import * as React from 'react';
import { useSWRConfig } from 'swr';
import { useApp, useInvalidate } from '@/lib/data';
import type { AppNotification } from '@/lib/types';

/** Generates reminders on load and every 10 minutes while the app is open; shows browser notifications if enabled. */
export function useNotificationSync() {
  const { profile } = useApp();
  const { mutate } = useSWRConfig();
  const invalidate = useInvalidate();
  const browser = profile.notification_prefs.browser;
  React.useEffect(() => {
    let stopped = false;
    async function run() {
      try {
        const r = await fetch('/api/notifications/sync', { method: 'POST' });
        if (!r.ok || stopped) return;
        const { created } = (await r.json()) as { created: AppNotification[] };
        void mutate('unread');
        void invalidate('notifications', 'transactions');
        if (browser && created.length && typeof Notification !== 'undefined' && Notification.permission === 'granted' && document.visibilityState !== 'visible') {
          for (const n of created.slice(0, 3)) new Notification(n.title, { body: n.body ?? undefined, icon: '/icon.svg', tag: n.dedupe_key });
        }
      } catch { /* offline — try again later */ }
    }
    void run();
    const t = setInterval(run, 10 * 60 * 1000);
    return () => { stopped = true; clearInterval(t); };
  }, [browser, mutate, invalidate]);
}
