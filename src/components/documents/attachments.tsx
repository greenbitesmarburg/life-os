'use client';
import * as React from 'react';
import useSWR from 'swr';
import { toast } from 'sonner';
import { ExternalLink, Link2, Paperclip, Plus, Unlink } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useInvalidate } from '@/lib/data';
import { signedUrl } from '@/lib/actions';
import { errorMessage } from '@/lib/utils';
import type { DocumentRow } from '@/lib/types';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/form';
import { UploadDialog } from './upload-dialog';

type Target = { task_id: string } | { transaction_id: string } | { contract_id: string } | { event_id: string };

/** Documents linked to a record, with upload and "link existing" — used by tasks, finance, contracts and events. */
export function Attachments({ target, workspaceId }: { target: Target; workspaceId: string }) {
  const [col, id] = Object.entries(target)[0] as [string, string];
  const invalidate = useInvalidate();
  const key = ['document_links', col, id];
  const { data, mutate } = useSWR(key, async () => {
    const { data, error } = await supabase().from('document_links').select('id, document:documents(id, title, file_name, storage_path, mime_type, doc_type)').eq(col, id);
    if (error) throw error;
    return (data ?? []) as unknown as { id: string; document: Pick<DocumentRow, 'id' | 'title' | 'file_name' | 'storage_path' | 'mime_type' | 'doc_type'> }[];
  });
  const [uploadOpen, setUploadOpen] = React.useState(false);
  const [pickOpen, setPickOpen] = React.useState(false);

  async function open(path: string) {
    try { window.open(await signedUrl(path), '_blank', 'noopener'); } catch (e) { toast.error(errorMessage(e)); }
  }
  async function unlink(linkId: string) {
    const { error } = await supabase().from('document_links').delete().eq('id', linkId);
    if (error) return toast.error(errorMessage(error));
    void mutate();
    void invalidate('document_links');
  }

  return (
    <div>
      <div className="mb-2 flex items-center justify-between">
        <h3 className="flex items-center gap-1.5 text-sm font-medium"><Paperclip className="size-4" />Documents</h3>
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" onClick={() => setPickOpen(true)}><Link2 />Link</Button>
          <Button size="sm" variant="ghost" onClick={() => setUploadOpen(true)}><Plus />Upload</Button>
        </div>
      </div>
      {data && data.length === 0 && <p className="text-sm text-muted-foreground">No documents attached.</p>}
      <ul className="space-y-1">
        {data?.map((l) => (
          <li key={l.id} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm">
            <button className="min-w-0 flex-1 truncate text-left hover:underline" onClick={() => open(l.document.storage_path)}>{l.document.title}</button>
            <span className="text-xs capitalize text-muted-foreground">{l.document.doc_type}</span>
            <button onClick={() => open(l.document.storage_path)} aria-label="Open" className="text-muted-foreground hover:text-foreground"><ExternalLink className="size-4" /></button>
            <button onClick={() => unlink(l.id)} aria-label="Unlink" className="text-muted-foreground hover:text-destructive"><Unlink className="size-4" /></button>
          </li>
        ))}
      </ul>
      <UploadDialog open={uploadOpen} onOpenChange={setUploadOpen} workspaceId={workspaceId} linkTo={target} onUploaded={() => mutate()} />
      <LinkExisting open={pickOpen} onOpenChange={setPickOpen} workspaceId={workspaceId} onPick={async (docId) => {
        const { error } = await supabase().from('document_links').insert({ document_id: docId, [col]: id });
        if (error && error.code !== '23505') return toast.error(errorMessage(error));
        setPickOpen(false); void mutate(); void invalidate('document_links');
      }} />
    </div>
  );
}

function LinkExisting({ open, onOpenChange, workspaceId, onPick }: { open: boolean; onOpenChange: (o: boolean) => void; workspaceId: string; onPick: (id: string) => void }) {
  const [q, setQ] = React.useState('');
  const { data } = useSWR(open ? ['doc-pick', workspaceId, q] : null, async () => {
    let query = supabase().from('documents').select('id, title, doc_type, created_at').eq('workspace_id', workspaceId).order('created_at', { ascending: false }).limit(30);
    if (q.trim()) query = query.ilike('title', `%${q.trim()}%`);
    const { data } = await query;
    return data ?? [];
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent title="Link a document">
        <Input placeholder="Search by title…" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <ul className="mt-3 max-h-80 space-y-1 overflow-y-auto">
          {data?.map((d) => (
            <li key={d.id}><button onClick={() => onPick(d.id)} className="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm hover:bg-muted"><span className="truncate">{d.title}</span><span className="text-xs capitalize text-muted-foreground">{d.doc_type}</span></button></li>
          ))}
          {data?.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted-foreground">No documents in this workspace yet.</li>}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
