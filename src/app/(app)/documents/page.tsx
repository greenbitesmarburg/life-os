'use client';
import * as React from 'react';
import { Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { FileImage, FileText, Folder, FolderPlus, History, MessageCircleQuestion, Pencil, ScanText, Search, Sparkles, Trash2, Upload } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import { fmtDate } from '@/lib/domain/dates';
import type { DocumentFolder, DocumentRow } from '@/lib/types';
import { cn, colorVar, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Badge, Card, EmptyState, PageHeader, Skeleton } from '@/components/ui/misc';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Menu, MenuContent, MenuItem, MenuTrigger } from '@/components/ui/menu';
import { WorkspaceSelect } from '@/components/forms/common';
import { DOC_TYPES, UploadDialog } from '@/components/documents/upload-dialog';
import { DocumentDetail } from '@/components/documents/document-detail';
import { AskDocumentsDialog, BatchOcrDialog, InsideDocuments, useAutoIndex, useDocAiReady } from '@/components/documents/doc-intel';

type ListDoc = Pick<DocumentRow, 'id' | 'workspace_id' | 'folder_id' | 'title' | 'doc_type' | 'file_name' | 'mime_type' | 'size_bytes' | 'tags' | 'document_date' | 'summary' | 'ai_provider' | 'created_at' | 'version' | 'superseded_by'>;
const LIST_COLS = 'id, workspace_id, folder_id, title, doc_type, file_name, mime_type, size_bytes, tags, document_date, summary, ai_provider, created_at';

export default function DocumentsPage() {
  return <Suspense><Documents /></Suspense>;
}

function useDebounced<T>(v: T, ms = 300) {
  const [d, setD] = React.useState(v);
  React.useEffect(() => { const t = setTimeout(() => setD(v), ms); return () => clearTimeout(t); }, [v, ms]);
  return d;
}

function Documents() {
  const params = useSearchParams();
  const router = useRouter();
  const { workspace, selected, defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const openId = params.get('open');
  const setOpen = (id: string | null) => router.replace(id ? `/documents?open=${id}` : '/documents', { scroll: false });

  const [folder, setFolder] = React.useState<string>('all'); // 'all' | 'none' | folder id
  const [type, setType] = React.useState('');
  const [tag, setTag] = React.useState('');
  const [q, setQ] = React.useState('');
  const query = useDebounced(q.trim());
  const [uploadOpen, setUploadOpen] = React.useState(false);
  const [dropped, setDropped] = React.useState<File[]>([]);
  const [dragging, setDragging] = React.useState(false);
  const [folderDialog, setFolderDialog] = React.useState<{ id?: string; name: string; ws: string } | null>(null);
  const docAi = useDocAiReady();   // migration 008: versions, search inside documents, ask, batch OCR
  const [showOld, setShowOld] = React.useState(false);
  const [askOpen, setAskOpen] = React.useState(false);
  const [ocrOpen, setOcrOpen] = React.useState(false);
  useAutoIndex(docAi);

  const { data: folders } = useRows<DocumentFolder>('document_folders', { build: (b) => b.order('name') });
  const { data: docs, isLoading, error } = useRows<ListDoc>('documents', {
    select: docAi ? `${LIST_COLS}, version, superseded_by` : LIST_COLS,
    key: `${folder}|${type}|${tag}|${query}|${docAi}|${showOld}`,
    build: (b) => {
      let x = b;
      if (folder === 'none') x = x.is('folder_id', null);
      else if (folder !== 'all') x = x.eq('folder_id', folder);
      if (type) x = x.eq('doc_type', type);
      if (tag) x = x.contains('tags', [tag]);
      if (query) x = x.textSearch('search', query, { type: 'websearch', config: 'simple' });
      if (docAi && !showOld) x = x.is('superseded_by', null);   // older versions are reachable from the newest one
      return x.order('created_at', { ascending: false }).limit(300);
    },
  });
  const { data: allTags } = useRows<{ tags: string[] }>('documents', { select: 'tags', key: 'tags' });
  const tags = React.useMemo(() => [...new Set((allTags ?? []).flatMap((d) => d.tags))].sort(), [allTags]);

  async function saveFolder(e: React.FormEvent) {
    e.preventDefault();
    if (!folderDialog?.name.trim()) return;
    const res = folderDialog.id
      ? await supabase().from('document_folders').update({ name: folderDialog.name.trim() }).eq('id', folderDialog.id)
      : await supabase().from('document_folders').insert({ name: folderDialog.name.trim(), workspace_id: folderDialog.ws });
    if (res.error) return toast.error(errorMessage(res.error));
    void invalidate('document_folders');
    setFolderDialog(null);
  }
  async function deleteFolder(f: DocumentFolder) {
    if (!confirm(`Delete folder “${f.name}”? Documents inside are kept and become unfiled.`)) return;
    const { error: err } = await supabase().from('document_folders').delete().eq('id', f.id);
    if (err) return toast.error(errorMessage(err));
    if (folder === f.id) setFolder('all');
    void invalidate('document_folders', 'documents');
  }

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setDragging(false);
    const files = [...e.dataTransfer.files];
    if (files.length) { setDropped(files); setUploadOpen(true); }
  };
  const currentFolder = folders?.find((f) => f.id === folder);

  return (
    <div
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }}
      onDragLeave={(e) => { if (e.currentTarget === e.target) setDragging(false); }}
      onDrop={onDrop}
      className="relative"
    >
      <PageHeader
        title="Documents"
        subtitle="Your private vault — originals are stored unchanged, text is searchable."
        actions={<>
          {docAi && <Button size="sm" variant="outline" onClick={() => setAskOpen(true)}><MessageCircleQuestion />Ask</Button>}
          {docAi && <Button size="sm" variant="outline" onClick={() => setOcrOpen(true)}><ScanText />Read text</Button>}
          <Button size="sm" onClick={() => { setDropped([]); setUploadOpen(true); }}><Upload />Upload</Button>
        </>}
      />

      <div className="grid gap-4 lg:grid-cols-[220px_1fr]">
        <nav aria-label="Folders" className="flex gap-1 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible">
          {[{ id: 'all', name: 'All documents' }, { id: 'none', name: 'Unfiled' }].map((f) => (
            <button key={f.id} onClick={() => setFolder(f.id)} className={cn('flex shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-left text-sm hover:bg-muted', folder === f.id && 'bg-accent font-medium text-accent-foreground')}>
              <Folder className="size-4" />{f.name}
            </button>
          ))}
          {folders?.map((f) => (
            <div key={f.id} className={cn('group flex shrink-0 items-center rounded-lg hover:bg-muted', folder === f.id && 'bg-accent text-accent-foreground')}>
              <button onClick={() => setFolder(f.id)} className={cn('flex min-w-0 flex-1 items-center gap-2 px-3 py-2 text-left text-sm', folder === f.id && 'font-medium')}>
                <Folder className="size-4 shrink-0" style={{ color: colorVar(workspace(f.workspace_id)?.color ?? 'slate') }} />
                <span className="truncate">{f.name}</span>
              </button>
              <Menu>
                <MenuTrigger asChild><Button size="icon-sm" variant="ghost" className="opacity-60 group-hover:opacity-100" aria-label={`Folder actions for ${f.name}`}>⋯</Button></MenuTrigger>
                <MenuContent>
                  <MenuItem onSelect={() => setFolderDialog({ id: f.id, name: f.name, ws: f.workspace_id })}><Pencil />Rename</MenuItem>
                  <MenuItem destructive onSelect={() => deleteFolder(f)}><Trash2 />Delete</MenuItem>
                </MenuContent>
              </Menu>
            </div>
          ))}
          <Button size="sm" variant="ghost" className="shrink-0 justify-start" onClick={() => setFolderDialog({ name: '', ws: selected === 'all' ? defaultWorkspaceId : selected })}><FolderPlus />New folder</Button>
        </nav>

        <div className="min-w-0">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div className="relative min-w-48 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search titles, tags and recognised text" className="pl-9" aria-label="Search documents" />
            </div>
            <Select value={type} onChange={(e) => setType(e.target.value)} className="w-auto" aria-label="Type"><option value="">All types</option>{DOC_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</Select>
            {tags.length > 0 && <Select value={tag} onChange={(e) => setTag(e.target.value)} className="w-auto" aria-label="Tag"><option value="">All tags</option>{tags.map((t) => <option key={t} value={t}>#{t}</option>)}</Select>}
            {docAi && <Button size="sm" variant={showOld ? 'secondary' : 'ghost'} aria-pressed={showOld} onClick={() => setShowOld((v) => !v)}><History />Older versions</Button>}
          </div>

          {error && <p className="mb-3 rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{errorMessage(error)}</p>}
          {isLoading && !docs ? (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">{Array.from({ length: 6 }, (_, i) => <Skeleton key={i} className="h-28" />)}</div>
          ) : !docs?.length ? (
            <EmptyState
              title={query || type || tag ? 'No matching documents' : currentFolder ? `“${currentFolder.name}” is empty` : 'No documents yet'}
              body={query || type || tag ? 'Try other words or clear the filters.' : 'Drop files anywhere on this page, or upload from your camera. Text in PDFs and photos is recognised on your device.'}
              action={!(query || type || tag) ? <Button size="sm" onClick={() => { setDropped([]); setUploadOpen(true); }}><Upload />Upload</Button> : undefined}
            />
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {docs.map((d) => {
                const ws = workspace(d.workspace_id);
                const Icon = d.mime_type.startsWith('image/') ? FileImage : FileText;
                return (
                  <li key={d.id}>
                    <Card className={cn('h-full transition-colors hover:border-primary/40', openId === d.id && 'border-primary')}>
                      <button onClick={() => setOpen(d.id)} className="flex h-full w-full flex-col gap-2 p-4 text-left">
                        <div className="flex items-start gap-3">
                          <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-muted"><Icon className="size-4 text-muted-foreground" /></span>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-sm font-medium">{d.title}{(d.version ?? 1) > 1 && <span className="ml-1.5 text-xs font-normal text-muted-foreground">v{d.version}</span>}{d.superseded_by && <span className="ml-1.5 text-xs font-normal text-warning">older version</span>}</p>
                            <p className="truncate text-xs text-muted-foreground">{DOC_TYPES.find((t) => t.value === d.doc_type)?.label} · {fmtDate(d.document_date ?? d.created_at)}</p>
                          </div>
                          {d.ai_provider && <Sparkles className="size-3.5 shrink-0 text-muted-foreground" aria-label="Analysed" />}
                        </div>
                        {d.summary && <p className="line-clamp-2 text-xs text-muted-foreground">{d.summary}</p>}
                        <div className="mt-auto flex flex-wrap items-center gap-1">
                          {selected === 'all' && ws && <Badge><span className="size-1.5 rounded-full" style={{ background: colorVar(ws.color) }} />{ws.name}</Badge>}
                          {d.tags.slice(0, 4).map((t) => <Badge key={t} tone="sky">#{t}</Badge>)}
                        </div>
                      </button>
                    </Card>
                  </li>
                );
              })}
            </ul>
          )}
          {docAi && <InsideDocuments query={query} onOpen={setOpen} />}
        </div>
      </div>

      {dragging && (
        <div className="pointer-events-none fixed inset-0 z-40 grid place-items-center bg-primary/10 backdrop-blur-[1px]">
          <p className="rounded-xl border-2 border-dashed border-primary bg-card px-6 py-4 text-sm font-medium">Drop to upload</p>
        </div>
      )}

      <UploadDialog
        key={dropped.length ? dropped.map((f) => f.name).join() : 'manual'}
        open={uploadOpen}
        onOpenChange={setUploadOpen}
        folderId={currentFolder?.id ?? null}
        workspaceId={currentFolder?.workspace_id}
        initialFiles={dropped}
        onUploaded={(ids) => { if (ids.length === 1) { setUploadOpen(false); setOpen(ids[0]); } }}
      />
      <DocumentDetail id={openId} onClose={() => setOpen(null)} />
      {docAi && <AskDocumentsDialog open={askOpen} onOpenChange={setAskOpen} onOpen={setOpen} />}
      {docAi && <BatchOcrDialog open={ocrOpen} onOpenChange={setOcrOpen} />}

      <Dialog open={Boolean(folderDialog)} onOpenChange={(o) => !o && setFolderDialog(null)}>
        <DialogContent title={folderDialog?.id ? 'Rename folder' : 'New folder'}>
          {folderDialog && (
            <form onSubmit={saveFolder} className="grid gap-3">
              {!folderDialog.id && <WorkspaceSelect value={folderDialog.ws} onChange={(ws) => setFolderDialog({ ...folderDialog, ws })} id="f-ws" />}
              <Field label="Name" htmlFor="f-name"><Input id="f-name" autoFocus required value={folderDialog.name} onChange={(e) => setFolderDialog({ ...folderDialog, name: e.target.value })} /></Field>
              <DialogFooter><Button type="submit">Save</Button></DialogFooter>
            </form>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
