'use client';
import * as React from 'react';
import useSWR from 'swr';
import Link from 'next/link';
import { toast } from 'sonner';
import { CalendarPlus, Download, FileSearch, Languages, ListPlus, Loader2, MessageCircleQuestion, Receipt, ScrollText, Sparkles, Trash2, Wallet } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import { signedUrl } from '@/lib/actions';
import { extractText, canOcr } from '@/lib/ocr';
import { parseInvoiceText, type Extraction, type InvoiceFields } from '@/lib/domain/invoice-parser';
import type { DocumentAnalysis } from '@/lib/domain/document-rules';
import { fmtDate } from '@/lib/domain/dates';
import { fmtMoney } from '@/lib/domain/money';
import type { DocumentFolder, DocumentRow, DocumentType } from '@/lib/types';
import { errorMessage } from '@/lib/utils';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Field, Input, Select } from '@/components/ui/form';
import { Confidence, Progress } from '@/components/ui/misc';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AiToggle, analyze } from '@/components/ai';
import { useQuickAdd } from '@/components/shell/quick-add';
import { DOC_TYPES } from './upload-dialog';
import { AskDocumentsDialog, ExplainSection, VersionsSection, useDocAiReady } from './doc-intel';

export function DocumentDetail({ id, onClose }: { id: string | null; onClose: () => void }) {
  const invalidate = useInvalidate();
  const quick = useQuickAdd();
  const router = useRouter();
  const docAi = useDocAiReady();
  const [askOpen, setAskOpen] = React.useState(false);
  const { data: doc, mutate } = useSWR(id ? ['document', id] : null, async () => {
    const { data, error } = await supabase().from('documents').select('*').eq('id', id!).single();
    if (error) throw error;
    return data as DocumentRow;
  });
  const { data: links } = useSWR(id ? ['document_links', 'doc', id] : null, async () => {
    const { data } = await supabase().from('document_links').select('id, task:tasks(id,title), transaction:transactions(id,counterparty,amount,currency), contract:contracts(id,partner,title), event:events(id,title,start_at)').eq('document_id', id!);
    return (data ?? []) as unknown as { id: string; task: { id: string; title: string } | null; transaction: { id: string; counterparty: string | null; amount: number; currency: string } | null; contract: { id: string; partner: string; title: string } | null; event: { id: string; title: string; start_at: string } | null }[];
  });
  const { data: folders } = useRows<DocumentFolder>('document_folders', { build: (q) => q.order('name') });
  const { data: url } = useSWR(doc ? ['signed', doc.storage_path] : null, () => signedUrl(doc!.storage_path), { revalidateOnFocus: false, dedupingInterval: 5 * 60 * 1000 });

  const [useAi, setUseAi] = React.useState(false);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [ocrPct, setOcrPct] = React.useState(0);
  const refresh = () => { void mutate(); void invalidate('documents'); };

  async function patch(p: Partial<DocumentRow>) {
    const { error } = await supabase().from('documents').update(p).eq('id', doc!.id);
    if (error) return toast.error(errorMessage(error));
    refresh();
  }

  async function runOcr() {
    if (!doc || !url) return;
    setBusy('ocr'); setOcrPct(0);
    try {
      const blob = await (await fetch(url)).blob();
      const r = await extractText(new File([blob], doc.file_name, { type: doc.mime_type }), (_s, p) => setOcrPct(p));
      await patch({ ocr_text: r.text, ocr_engine: r.engine });
      toast.success(r.text ? 'Text recognised' : 'No text found');
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }

  async function runAnalysis() {
    if (!doc?.ocr_text) return toast.error('Recognise the text first.');
    setBusy('analyse');
    try {
      const r = await analyze<DocumentAnalysis>('document', doc.ocr_text, { useAi });
      if (!r.result) throw new Error('No result');
      const a = r.result;
      await patch({
        extracted: a as unknown as Record<string, unknown>, ai_confidence: a.confidence, ai_provider: a.provider, summary: a.summary ?? doc.summary,
        language: a.language ?? doc.language, document_date: doc.document_date ?? a.document_date,
        doc_type: doc.doc_type === 'other' ? a.doc_type : doc.doc_type, tags: [...new Set([...doc.tags, ...a.tags])].slice(0, 12),
      });
      if (r.warning) toast.warning(r.warning); else toast.success(a.provider && a.provider !== 'rules' ? 'Analysed with AI' : 'Analysed with built-in rules');
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }

  async function runTranslate() {
    if (!doc?.ocr_text) return toast.error('Recognise the text first.');
    setBusy('translate');
    try {
      const target = doc.language === 'en' ? 'de' : 'en';
      const r = await analyze<{ translation: string }>('translate', doc.ocr_text, { useAi: true, target });
      if (!r.result) return toast.error(r.warning ?? 'Translation is not available.');
      await patch({ translation: r.result.translation });
      toast.success(`Translated to ${target === 'en' ? 'English' : 'German'}`);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(null); }
  }

  async function invoiceToTransaction() {
    if (!doc) return;
    let ex: Extraction<InvoiceFields> = parseInvoiceText(doc.ocr_text ?? '');
    if (useAi && doc.ocr_text) {
      setBusy('invoice');
      try { const r = await analyze<Extraction<InvoiceFields>>('invoice', doc.ocr_text, { useAi: true }); if (r.result) ex = r.result; } catch { /* keep rules */ } finally { setBusy(null); }
    }
    const f = ex.fields;
    quick.openTransaction({
      workspace_id: doc.workspace_id, kind: 'expense', status: f.due_date && f.due_date >= new Date().toISOString().slice(0, 10) ? 'open' : 'paid',
      amount: f.gross_amount ?? undefined, net_amount: f.net_amount, vat_amount: f.vat_amount, vat_rate: f.vat_rate, booking_date: f.invoice_date ?? undefined,
      due_date: f.due_date, counterparty: f.supplier, invoice_number: f.invoice_number, source: 'ocr', document_id: doc.id, field_confidence: ex.fieldConfidence as Record<string, number>,
    });
  }

  async function remove() {
    if (!doc || !confirm(`Delete “${doc.title}” permanently? The original file is removed from storage and links to tasks, payments and contracts are dropped. This cannot be undone.`)) return;
    const s = await supabase().storage.from('documents').remove([doc.storage_path]);
    if (s.error) return toast.error(errorMessage(s.error));
    const { error } = await supabase().from('documents').delete().eq('id', doc.id);
    if (error) return toast.error(errorMessage(error));
    void invalidate('documents', 'document_links');
    toast.success('Document deleted');
    onClose();
  }

  const a = doc?.extracted as unknown as DocumentAnalysis | null;
  const isImage = doc?.mime_type.startsWith('image/');
  const isPdf = doc?.mime_type === 'application/pdf';

  return (
    <Dialog open={Boolean(id)} onOpenChange={(o) => !o && onClose()}>
      <SheetContent title={doc?.title ?? 'Document'} description={doc ? `${doc.file_name} · ${(doc.size_bytes / 1024 / 1024).toFixed(2)} MB · added ${fmtDate(doc.created_at)}` : undefined} className="md:w-[640px]">
        {!doc ? <p className="text-sm text-muted-foreground">Loading…</p> : (
          <div className="grid gap-5">
            <div className="flex flex-wrap gap-2">
              {url && <Button size="sm" variant="outline" asChild><a href={url} target="_blank" rel="noopener noreferrer"><FileSearch />Open original</a></Button>}
              <Button size="sm" variant="outline" onClick={async () => { try { window.location.href = await signedUrl(doc.storage_path, true); } catch (e) { toast.error(errorMessage(e)); } }}><Download />Download</Button>
              {docAi && doc.ocr_text && <Button size="sm" variant="outline" onClick={() => setAskOpen(true)}><MessageCircleQuestion />Ask</Button>}
              <Button size="sm" variant="ghost" className="ml-auto text-destructive" onClick={remove}><Trash2 />Delete</Button>
            </div>

            <Tabs defaultValue="details">
              <TabsList className="w-full justify-start">
                <TabsTrigger value="details">Details</TabsTrigger>
                <TabsTrigger value="insights">Insights</TabsTrigger>
                <TabsTrigger value="text">Text</TabsTrigger>
                <TabsTrigger value="preview">Preview</TabsTrigger>
              </TabsList>

              <TabsContent value="details" className="grid gap-4">
                <div className="grid grid-cols-2 gap-3">
                  <Field label="Title" htmlFor="d-title" className="col-span-2"><Input id="d-title" defaultValue={doc.title} onBlur={(e) => e.target.value.trim() && e.target.value !== doc.title && patch({ title: e.target.value.trim() })} /></Field>
                  <Field label="Type" htmlFor="d-type"><Select id="d-type" value={doc.doc_type} onChange={(e) => patch({ doc_type: e.target.value as DocumentType })}>{DOC_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}</Select></Field>
                  <Field label="Folder" htmlFor="d-folder"><Select id="d-folder" value={doc.folder_id ?? ''} onChange={(e) => patch({ folder_id: e.target.value || null })}><option value="">— None —</option>{folders?.filter((f) => f.workspace_id === doc.workspace_id).map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}</Select></Field>
                  <Field label="Document date" htmlFor="d-date"><Input id="d-date" type="date" defaultValue={doc.document_date ?? ''} onBlur={(e) => e.target.value !== (doc.document_date ?? '') && patch({ document_date: e.target.value || null })} /></Field>
                  <Field label="Tags" htmlFor="d-tags" hint="Comma separated"><Input id="d-tags" defaultValue={doc.tags.join(', ')} onBlur={(e) => patch({ tags: e.target.value.split(',').map((t) => t.trim().toLowerCase()).filter(Boolean) })} /></Field>
                </div>
                <section>
                  <h3 className="mb-2 text-sm font-medium">Create from this document</h3>
                  <div className="flex flex-wrap gap-2">
                    <Button size="sm" variant="outline" loading={busy === 'invoice'} onClick={invoiceToTransaction}><Receipt />Expense / bill</Button>
                    <Button size="sm" variant="outline" onClick={() => quick.openContract({ workspace_id: doc.workspace_id, document_id: doc.id, partner: (a?.title ?? '').slice(0, 60) })}><ScrollText />Contract</Button>
                    <Button size="sm" variant="outline" onClick={() => quick.openTask({ workspace_id: doc.workspace_id, title: `Follow up: ${doc.title}`, notes: a?.summary ?? null })}><ListPlus />Task</Button>
                  </div>
                </section>
                {docAi && <VersionsSection doc={doc} onChanged={refresh} />}
                <section>
                  <h3 className="mb-2 text-sm font-medium">Linked to</h3>
                  {!links?.length ? <p className="text-sm text-muted-foreground">Not linked yet. Payments and contracts created from here are linked automatically; use “Attach” on a task or appointment to link it.</p> : (
                    <ul className="space-y-1 text-sm">
                      {links.map((l) => (
                        <li key={l.id}>
                          {l.task && <Link className="hover:underline" href={`/tasks?open=${l.task.id}`}>Task · {l.task.title}</Link>}
                          {l.transaction && <Link className="hover:underline" href={`/finance?tab=transactions&open=${l.transaction.id}`}>Payment · {l.transaction.counterparty ?? '—'} · {fmtMoney(l.transaction.amount, l.transaction.currency)}</Link>}
                          {l.contract && <Link className="hover:underline" href={`/contracts?open=${l.contract.id}`}>Contract · {l.contract.partner} – {l.contract.title}</Link>}
                          {l.event && <Link className="hover:underline" href={`/calendar?date=${l.event.start_at.slice(0, 10)}`}>Appointment · {l.event.title}</Link>}
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              </TabsContent>

              <TabsContent value="insights" className="grid gap-4">
                {docAi && <ExplainSection doc={doc} patch={patch} />}
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <AiToggle value={useAi} onChange={setUseAi} />
                  <Button size="sm" onClick={runAnalysis} loading={busy === 'analyse'} disabled={!doc.ocr_text}><Sparkles />Analyse</Button>
                </div>
                {!doc.ocr_text && <p className="text-sm text-muted-foreground">Recognise the text first (Text tab).</p>}
                {a && (
                  <>
                    <Confidence value={doc.ai_confidence} provider={doc.ai_provider} />
                    {doc.summary ? <p className="rounded-lg bg-accent p-3 text-sm leading-relaxed text-accent-foreground">{doc.summary}</p> : <p className="text-sm text-muted-foreground">No summary — summaries need the AI assistant. Deadlines and amounts below were found by built-in rules.</p>}
                    {a.deadlines?.length > 0 && (
                      <section>
                        <h3 className="mb-1.5 text-sm font-medium">Deadlines</h3>
                        <ul className="space-y-1.5">
                          {a.deadlines.map((dl, i) => (
                            <li key={i} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm">
                              <span className="w-24 shrink-0 font-medium tabular-nums">{fmtDate(dl.date)}</span>
                              <span className="min-w-0 flex-1 truncate text-muted-foreground" title={dl.description}>{dl.description}</span>
                              <Button size="icon-sm" variant="ghost" aria-label="Create task" onClick={() => quick.openTask({ workspace_id: doc.workspace_id, title: dl.description.slice(0, 120), due_at: new Date(dl.date + 'T09:00:00').toISOString(), due_all_day: true, priority: 'high', notes: `From document: ${doc.title}` })}><ListPlus /></Button>
                              <Button size="icon-sm" variant="ghost" aria-label="Add to calendar" onClick={() => quick.openEvent({ workspace_id: doc.workspace_id, title: dl.description.slice(0, 120), start_at: new Date(dl.date + 'T09:00:00').toISOString(), all_day: true, kind: 'reminder' })}><CalendarPlus /></Button>
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}
                    {a.payments?.length > 0 && (
                      <section>
                        <h3 className="mb-1.5 text-sm font-medium">Payment obligations</h3>
                        <ul className="space-y-1.5">
                          {a.payments.map((p, i) => (
                            <li key={i} className="flex items-center gap-2 rounded-lg border px-3 py-2 text-sm">
                              <span className="w-24 shrink-0 font-medium tabular-nums">{fmtMoney(p.amount)}</span>
                              <span className="min-w-0 flex-1 truncate text-muted-foreground">{p.due_date ? `due ${fmtDate(p.due_date)} · ` : ''}{p.description}</span>
                              <Button size="icon-sm" variant="ghost" aria-label="Add as payable" onClick={() => quick.openTransaction({ workspace_id: doc.workspace_id, kind: 'expense', status: 'open', amount: p.amount, due_date: p.due_date, description: p.description, document_id: doc.id, source: 'ocr' })}><Wallet /></Button>
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}
                    {a.actions?.length > 0 && (
                      <section>
                        <h3 className="mb-1.5 text-sm font-medium">Suggested actions</h3>
                        <ul className="space-y-1">
                          {a.actions.map((act, i) => (
                            <li key={i} className="flex items-center gap-2 text-sm">
                              <span className="flex-1">{act}</span>
                              <Button size="sm" variant="ghost" onClick={() => quick.openTask({ workspace_id: doc.workspace_id, title: act.slice(0, 200), notes: `From document: ${doc.title}` })}><ListPlus />Task</Button>
                            </li>
                          ))}
                        </ul>
                      </section>
                    )}
                    {!a.deadlines?.length && !a.payments?.length && !a.actions?.length && <p className="text-sm text-muted-foreground">No deadlines or payment obligations were found.</p>}
                  </>
                )}
              </TabsContent>

              <TabsContent value="text" className="grid gap-3">
                <div className="flex flex-wrap gap-2">
                  {canOcr(doc.mime_type) && <Button size="sm" variant="outline" onClick={runOcr} loading={busy === 'ocr'}><FileSearch />{doc.ocr_text ? 'Re-run OCR' : 'Recognise text'}</Button>}
                  <Button size="sm" variant="outline" onClick={runTranslate} loading={busy === 'translate'} disabled={!doc.ocr_text}><Languages />Translate {doc.language === 'en' ? 'to German' : 'to English'}</Button>
                </div>
                {busy === 'ocr' && <Progress value={ocrPct} label="OCR progress" />}
                {!canOcr(doc.mime_type) && <p className="text-sm text-muted-foreground">Text recognition supports PDFs and images. Office files are stored as originals.</p>}
                {doc.translation && <details open className="rounded-lg border p-3"><summary className="cursor-pointer text-sm font-medium">Translation (AI)</summary><pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap text-xs leading-relaxed">{doc.translation}</pre></details>}
                {doc.ocr_text ? <pre className="max-h-[50vh] overflow-auto whitespace-pre-wrap rounded-lg bg-muted/50 p-3 font-mono text-[11px] leading-relaxed">{doc.ocr_text}</pre> : busy !== 'ocr' && <p className="text-sm text-muted-foreground">No text stored for this document yet.</p>}
                {doc.ocr_engine && <p className="text-xs text-muted-foreground">Engine: {doc.ocr_engine === 'pdf-text' ? 'PDF text layer' : 'Tesseract OCR (on device)'}</p>}
              </TabsContent>

              <TabsContent value="preview">
                {!url ? <Loader2 className="mx-auto size-5 animate-spin" /> : isImage ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={url} alt={doc.title} className="max-h-[70vh] w-full rounded-lg border object-contain" />
                ) : isPdf ? (
                  <iframe src={url} title={doc.title} className="h-[70vh] w-full rounded-lg border" />
                ) : <p className="text-sm text-muted-foreground">No preview for this file type. Use “Open original”.</p>}
              </TabsContent>
            </Tabs>
          </div>
        )}
      </SheetContent>
      {docAi && doc && <AskDocumentsDialog open={askOpen} onOpenChange={setAskOpen} docId={doc.id} onOpen={(d) => router.push(`/documents?open=${d}`, { scroll: false })} />}
    </Dialog>
  );
}
