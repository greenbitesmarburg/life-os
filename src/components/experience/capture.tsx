'use client';
import * as React from 'react';
import Link from 'next/link';
import { toast } from 'sonner';
import { ArrowRight, Inbox, Send } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate } from '@/lib/data';
import { announceQueue, offlineQueue } from '@/lib/offline-queue';
import { analyze } from '@/components/ai';
import { errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/form';
import { Card, CardHeader } from '@/components/ui/misc';
import { useOfflineState } from './pwa';

/** Dashboard card: jot something down for the inbox. Offline it's kept on the device and sent later. */
export function CaptureWidget() {
  const { defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const { online, waiting } = useOfflineState();
  const [text, setText] = React.useState('');
  const [busy, setBusy] = React.useState(false);

  async function submit(e?: React.FormEvent) {
    e?.preventDefault();
    const t = text.trim();
    if (!t) return;
    setBusy(true);
    try {
      if (!navigator.onLine) {
        await offlineQueue.add({ text: t });
        announceQueue();
        toast.success('Saved on this device — it goes to your inbox when you’re back online');
      } else {
        const r = await analyze<{ confidence?: number; workspace_id?: string }>('inbox', t, { useAi: false, workspaceId: defaultWorkspaceId }).catch(() => null);
        const { error } = await supabase().from('inbox_items').insert({ raw_text: t, workspace_id: r?.result?.workspace_id ?? defaultWorkspaceId, suggestion: r?.result ?? null, confidence: r?.result?.confidence ?? null, provider: r?.provider ?? 'rules' });
        if (error) throw error;
        void invalidate('inbox_items');
        toast.success('Added to your inbox', { action: { label: 'Open', onClick: () => { window.location.href = '/inbox'; } } });
      }
      setText('');
    } catch (err) {
      toast.error(errorMessage(err));
    } finally { setBusy(false); }
  }

  return (
    <Card>
      <CardHeader icon={<Inbox />} title="Quick capture" subtitle={online ? 'Lands in your inbox with a suggestion' : 'Offline — kept on this device for now'}
        action={<Button asChild size="sm" variant="ghost"><Link href="/inbox">Inbox<ArrowRight /></Link></Button>} />
      <form onSubmit={submit} className="grid gap-2 px-4 pb-4">
        <Textarea aria-label="Quick capture" rows={3} value={text} onChange={(e) => setText(e.target.value)} placeholder="Pay electricity bill 84,20 € by the 15th…"
          onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) void submit(); }} />
        <div className="flex items-center gap-2">
          <Button type="submit" size="sm" loading={busy} disabled={!text.trim()}><Send />Capture</Button>
          {waiting > 0 && <span className="text-xs text-muted-foreground">{waiting} waiting on this device</span>}
        </div>
      </form>
    </Card>
  );
}
