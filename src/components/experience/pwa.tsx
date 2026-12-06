'use client';
import * as React from 'react';
import { toast } from 'sonner';
import { CloudOff, Download } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate } from '@/lib/data';
import { captureText, flushable } from '@/lib/domain/experience';
import { safeFileName } from '@/lib/domain/integrations';
import { announceQueue, offlineQueue, QUEUE_EVENT } from '@/lib/offline-queue';
import { isEnabled } from '@/lib/features';
import { analyze } from '@/components/ai';
import { Button } from '@/components/ui/button';

/** Registers the service worker (production only) and sends offline captures to the inbox when back online. */
export function PwaRuntime() {
  const { defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const busy = React.useRef(false);

  React.useEffect(() => {
    if (!isEnabled('pwa') || !('serviceWorker' in navigator) || process.env.NODE_ENV !== 'production') return;
    navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => { /* not fatal: the app works without it */ });
  }, []);

  const flush = React.useCallback(async () => {
    if (busy.current || !navigator.onLine || !offlineQueue.supported() || !defaultWorkspaceId) return;
    busy.current = true;
    let sent = 0;
    try {
      const items = flushable(await offlineQueue.list());
      for (const c of items) {
        try {
          let documentId: string | null = null;
          if (c.file) {
            const name = safeFileName(c.file_name || 'capture.jpg');
            const path = `${defaultWorkspaceId}/${crypto.randomUUID()}/${name}`;
            const up = await supabase().storage.from('documents').upload(path, c.file, { contentType: c.file_type || c.file.type || 'application/octet-stream' });
            if (up.error) throw up.error;
            const doc = await supabase().from('documents').insert({ workspace_id: defaultWorkspaceId, title: name.replace(/\.[^.]+$/, ''), doc_type: 'other', storage_path: path, file_name: name, mime_type: c.file_type || 'application/octet-stream', size_bytes: c.file.size, tags: ['offline'] }).select('id').single();
            if (doc.error) { await supabase().storage.from('documents').remove([path]); throw doc.error; }
            documentId = doc.data.id;
          }
          // built-in rules only: nothing leaves the app for an AI provider without the user doing it in the inbox
          const r = c.text.trim() ? await analyze<{ confidence?: number; workspace_id?: string }>('inbox', c.text, { useAi: false, workspaceId: defaultWorkspaceId }).catch(() => null) : null;
          const { error } = await supabase().from('inbox_items').insert({ raw_text: captureText(c), document_id: documentId, workspace_id: r?.result?.workspace_id ?? defaultWorkspaceId, suggestion: r?.result ?? null, confidence: r?.result?.confidence ?? null, provider: r?.provider ?? 'rules' });
          if (error) throw error;
          await offlineQueue.remove(c.id);
          sent++;
        } catch {
          await offlineQueue.put({ ...c, attempts: (c.attempts ?? 0) + 1 });
        }
      }
    } finally {
      busy.current = false;
      if (sent) {
        announceQueue();
        void invalidate('inbox_items', 'documents');
        toast.success(`${sent} offline capture${sent > 1 ? 's' : ''} added to your inbox`, { action: { label: 'Open inbox', onClick: () => { window.location.href = '/inbox'; } } });
      }
    }
  }, [defaultWorkspaceId, invalidate]);

  React.useEffect(() => {
    if (!isEnabled('pwa')) return;
    void flush();
    const on = () => void flush();
    window.addEventListener('online', on);
    window.addEventListener(QUEUE_EVENT, on);
    document.addEventListener('visibilitychange', on);
    return () => { window.removeEventListener('online', on); window.removeEventListener(QUEUE_EVENT, on); document.removeEventListener('visibilitychange', on); };
  }, [flush]);
  return null;
}

/** Number of captures waiting on this device, and whether the device is offline. */
export function useOfflineState() {
  const [online, setOnline] = React.useState(true);
  const [waiting, setWaiting] = React.useState(0);
  React.useEffect(() => {
    const refresh = () => { setOnline(navigator.onLine); if (offlineQueue.supported()) offlineQueue.list().then((l) => setWaiting(l.length)).catch(() => {}); };
    refresh();
    window.addEventListener('online', refresh); window.addEventListener('offline', refresh); window.addEventListener(QUEUE_EVENT, refresh);
    return () => { window.removeEventListener('online', refresh); window.removeEventListener('offline', refresh); window.removeEventListener(QUEUE_EVENT, refresh); };
  }, []);
  return { online, waiting };
}

/** Small banner in the shell while offline or while captures are waiting. */
export function OfflineBanner() {
  const { online, waiting } = useOfflineState();
  if (!isEnabled('pwa') || (online && !waiting)) return null;
  return (
    <div role="status" className="mb-3 flex items-center gap-2 rounded-lg bg-[color-mix(in_oklab,var(--c-amber)_15%,transparent)] px-3 py-2 text-sm">
      <CloudOff className="size-4 text-warning" />
      {online ? `${waiting} offline capture${waiting > 1 ? 's' : ''} waiting to be sent…` : `You’re offline. Quick capture still works${waiting ? ` (${waiting} waiting)` : ''}; everything else needs a connection.`}
    </div>
  );
}

interface InstallEvent extends Event { prompt: () => Promise<void>; userChoice: Promise<{ outcome: string }> }

/** "Install app" where the browser offers it (Chrome, Edge, Android); instructions for iOS. */
export function InstallApp() {
  const [evt, setEvt] = React.useState<InstallEvent | null>(null);
  const [installed, setInstalled] = React.useState(false);
  const [ios, setIos] = React.useState(false);
  React.useEffect(() => {
    setInstalled(window.matchMedia('(display-mode: standalone)').matches);
    setIos(/iphone|ipad|ipod/i.test(navigator.userAgent));
    const h = (e: Event) => { e.preventDefault(); setEvt(e as InstallEvent); };
    window.addEventListener('beforeinstallprompt', h);
    window.addEventListener('appinstalled', () => setInstalled(true));
    return () => window.removeEventListener('beforeinstallprompt', h);
  }, []);
  if (installed) return <p className="text-sm text-muted-foreground">Life OS is installed on this device.</p>;
  if (evt) return <Button size="sm" variant="outline" onClick={async () => { await evt.prompt(); const r = await evt.userChoice; if (r.outcome === 'accepted') setInstalled(true); setEvt(null); }}><Download />Install app</Button>;
  return <p className="text-sm text-muted-foreground">{ios ? 'On iPhone or iPad: open this page in Safari, tap Share, then “Add to Home Screen”.' : 'Use your browser’s “Install app” or “Add to Home screen” menu item.'}</p>;
}
