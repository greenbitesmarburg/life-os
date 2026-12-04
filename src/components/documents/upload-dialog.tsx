'use client';
import * as React from 'react';
import { toast } from 'sonner';
import { CheckCircle2, FileText, Loader2, XCircle } from 'lucide-react';
import { useApp, useInvalidate } from '@/lib/data';
import { linkDocument, uploadDocument } from '@/lib/actions';
import { canOcr, extractText, guessType } from '@/lib/ocr';
import { errorMessage } from '@/lib/utils';
import type { DocumentType } from '@/lib/types';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { Dropzone } from '@/components/ui/dropzone';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Checkbox, Progress } from '@/components/ui/misc';
import { WorkspaceSelect } from '@/components/forms/common';

export const DOC_TYPES: { value: DocumentType; label: string }[] = [
  { value: 'invoice', label: 'Invoice' }, { value: 'receipt', label: 'Receipt' }, { value: 'contract', label: 'Contract' }, { value: 'letter', label: 'Official letter' },
  { value: 'insurance', label: 'Insurance' }, { value: 'tax', label: 'Tax' }, { value: 'id', label: 'ID / identity' }, { value: 'medical', label: 'Medical' },
  { value: 'personal', label: 'Personal' }, { value: 'other', label: 'Other' },
];

const MAX = 25 * 1024 * 1024;

interface Item { file: File; state: 'queued' | 'ocr' | 'uploading' | 'done' | 'error' | 'duplicate'; progress: number; message?: string; id?: string }

export function UploadDialog({ open, onOpenChange, workspaceId, folderId, linkTo, onUploaded, initialFiles }: {
  open: boolean; onOpenChange: (o: boolean) => void; workspaceId?: string; folderId?: string | null;
  linkTo?: { task_id?: string; transaction_id?: string; contract_id?: string; event_id?: string };
  onUploaded?: (ids: string[]) => void; initialFiles?: File[];
}) {
  const { defaultWorkspaceId } = useApp();
  const invalidate = useInvalidate();
  const [ws, setWs] = React.useState(workspaceId ?? defaultWorkspaceId);
  const [type, setType] = React.useState<DocumentType>('other');
  const [tags, setTags] = React.useState('');
  const [ocr, setOcr] = React.useState(true);
  const [items, setItems] = React.useState<Item[]>([]);
  const [running, setRunning] = React.useState(false);

  React.useEffect(() => { if (open) { setItems((initialFiles ?? []).map((file) => ({ file, state: 'queued', progress: 0 }))); setWs(workspaceId ?? defaultWorkspaceId); } }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const add = (files: File[]) => {
    const ok = files.filter((f) => { if (f.size > MAX) { toast.error(`${f.name} is larger than 25 MB.`); return false; } return true; });
    setItems((prev) => [...prev, ...ok.map((file) => ({ file, state: 'queued' as const, progress: 0 }))]);
  };
  const patch = (i: number, p: Partial<Item>) => setItems((prev) => prev.map((it, j) => (j === i ? { ...it, ...p } : it)));

  async function run() {
    setRunning(true);
    const ids: string[] = [];
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.state === 'done' || it.state === 'duplicate') continue;
      try {
        let text: string | null = null;
        let engine: string | null = null;
        const mime = it.file.type || guessType(it.file.name);
        if (ocr && canOcr(mime)) {
          patch(i, { state: 'ocr', progress: 0 });
          try {
            const r = await extractText(it.file, (_s, p) => patch(i, { progress: p }));
            text = r.text || null; engine = r.engine;
          } catch (e) {
            patch(i, { message: 'Text could not be read; the file is stored anyway.' });
            console.warn(e);
          }
        }
        patch(i, { state: 'uploading', progress: 1 });
        const res = await uploadDocument(it.file, ws, { doc_type: type, folder_id: folderId ?? null, tags: tags.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean), ocr_text: text, ocr_engine: engine });
        if (linkTo) await linkDocument(res.id, linkTo);
        ids.push(res.id);
        patch(i, { state: res.duplicate ? 'duplicate' : 'done', id: res.id, message: res.duplicate ? 'Already in this workspace — linked the existing copy.' : undefined });
      } catch (e) {
        patch(i, { state: 'error', message: errorMessage(e) });
      }
    }
    setRunning(false);
    void invalidate('documents', 'document_links');
    if (ids.length) { toast.success(`${ids.length} document${ids.length > 1 ? 's' : ''} saved`); onUploaded?.(ids); }
  }

  const pending = items.some((i) => i.state === 'queued' || i.state === 'error');
  const allDone = items.length > 0 && !pending && !running;

  return (
    <Dialog open={open} onOpenChange={(o) => !running && onOpenChange(o)}>
      <DialogContent title="Add documents" description="Originals are stored privately and never altered. Text is recognised on your device.">
        <div className="grid gap-4">
          <Dropzone onFiles={add} hint="PDF, photos, Office files · up to 25 MB each" />
          {items.length > 0 && (
            <ul className="space-y-2">
              {items.map((it, i) => (
                <li key={i} className="rounded-lg border px-3 py-2 text-sm">
                  <div className="flex items-center gap-2">
                    {it.state === 'done' || it.state === 'duplicate' ? <CheckCircle2 className="size-4 text-success" /> : it.state === 'error' ? <XCircle className="size-4 text-destructive" /> : it.state === 'queued' ? <FileText className="size-4 text-muted-foreground" /> : <Loader2 className="size-4 animate-spin text-primary" />}
                    <span className="min-w-0 flex-1 truncate">{it.file.name}</span>
                    <span className="text-xs text-muted-foreground">{it.state === 'ocr' ? 'reading text…' : it.state === 'uploading' ? 'uploading…' : `${(it.file.size / 1024 / 1024).toFixed(1)} MB`}</span>
                    {it.state === 'queued' && !running && <button className="text-xs text-muted-foreground hover:text-destructive" onClick={() => setItems((p) => p.filter((_, j) => j !== i))} aria-label={`Remove ${it.file.name}`}>✕</button>}
                  </div>
                  {it.state === 'ocr' && <Progress value={it.progress} className="mt-2 h-1.5" label="OCR progress" />}
                  {it.message && <p className={`mt-1 text-xs ${it.state === 'error' ? 'text-destructive' : 'text-muted-foreground'}`}>{it.message}</p>}
                </li>
              ))}
            </ul>
          )}
          <div className="grid grid-cols-2 gap-3">
            {!workspaceId && <WorkspaceSelect value={ws} onChange={setWs} id="u-ws" />}
            <Field label="Type" htmlFor="u-type">
              <Select id="u-type" value={type} onChange={(e) => setType(e.target.value as DocumentType)}>
                {DOC_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </Select>
            </Field>
            <Field label="Tags" htmlFor="u-tags" hint="Comma separated" className={workspaceId ? '' : 'col-span-2'}><Input id="u-tags" value={tags} onChange={(e) => setTags(e.target.value)} placeholder="tax 2026, car" /></Field>
          </div>
          <label className="flex items-center gap-2 text-sm"><Checkbox checked={ocr} onCheckedChange={(v) => setOcr(v === true)} />Recognise text (OCR) for search — on this device, free</label>
        </div>
        <DialogFooter>
          {allDone ? <Button onClick={() => onOpenChange(false)}>Done</Button> : <Button onClick={run} loading={running} disabled={!pending}>Upload {items.filter((i) => i.state === 'queued' || i.state === 'error').length || ''}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
