'use client';
import * as React from 'react';
import { toast } from 'sonner';
import { ScanLine, AlertTriangle } from 'lucide-react';
import { useApp } from '@/lib/data';
import { extractText, canOcr, guessType } from '@/lib/ocr';
import { uploadDocument } from '@/lib/actions';
import { parseInvoiceText, type Extraction, type InvoiceFields } from '@/lib/domain/invoice-parser';
import { errorMessage } from '@/lib/utils';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Dropzone } from '@/components/ui/dropzone';
import { Confidence, Progress } from '@/components/ui/misc';
import { WorkspaceSelect } from '@/components/forms/common';
import { TransactionForm, type TxDraft } from '@/components/forms/transaction-form';
import { AiToggle, analyze } from '@/components/ai';

type Stage = { name: 'pick' } | { name: 'working'; label: string; pct: number } | { name: 'review'; draft: TxDraft; extraction: Extraction<InvoiceFields>; text: string; warning?: string | null };

/**
 * Camera / PDF → on-device OCR → field extraction (rules, or Gemini with consent) → user reviews every field → saved.
 * The original file is stored in the vault and linked to the transaction.
 */
export function InvoiceScanDialog({ open, onOpenChange, initialFile, kind = 'expense' }: { open: boolean; onOpenChange: (o: boolean) => void; initialFile?: File | null; kind?: 'expense' | 'income' }) {
  const { defaultWorkspaceId } = useApp();
  const [ws, setWs] = React.useState(defaultWorkspaceId);
  const [useAi, setUseAi] = React.useState(false);
  const [stage, setStage] = React.useState<Stage>({ name: 'pick' });

  React.useEffect(() => {
    if (!open) return;
    setStage({ name: 'pick' });
    setWs(defaultWorkspaceId);
    if (initialFile) void process(initialFile);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  async function process(file: File) {
    const mime = file.type || guessType(file.name);
    if (!canOcr(mime)) return toast.error('Please use a PDF or a photo of the invoice.');
    try {
      setStage({ name: 'working', label: 'Reading the document on your device…', pct: 0.02 });
      const ocr = await extractText(file, (label, pct) => setStage({ name: 'working', label, pct }));
      if (!ocr.text.trim()) throw new Error('No text could be recognised. Try a sharper, well-lit photo.');
      setStage({ name: 'working', label: 'Saving the original…', pct: 0.95 });
      const doc = await uploadDocument(file, ws, { doc_type: kind === 'income' ? 'invoice' : 'invoice', ocr_text: ocr.text, ocr_engine: ocr.engine, tags: ['invoice'] });
      setStage({ name: 'working', label: useAi ? 'Asking the AI assistant…' : 'Finding the fields…', pct: 0.98 });
      let extraction: Extraction<InvoiceFields> = parseInvoiceText(ocr.text);
      let warning: string | null = null;
      if (useAi) {
        const r = await analyze<Extraction<InvoiceFields>>('invoice', ocr.text, { useAi: true });
        if (r.result) extraction = r.result;
        warning = r.warning ?? null;
      }
      const f = extraction.fields;
      setStage({
        name: 'review', text: ocr.text, extraction, warning,
        draft: {
          workspace_id: ws, kind, status: f.due_date && f.due_date >= new Date().toISOString().slice(0, 10) ? 'open' : 'paid',
          amount: f.gross_amount ?? undefined, net_amount: f.net_amount, vat_amount: f.vat_amount, vat_rate: f.vat_rate,
          booking_date: f.invoice_date ?? undefined, due_date: f.due_date, counterparty: f.supplier, invoice_number: f.invoice_number,
          currency: f.currency, source: 'ocr', document_id: doc.id, field_confidence: extraction.fieldConfidence as Record<string, number>,
          description: f.iban ? `IBAN ${f.iban}` : null,
        },
      });
      if (doc.duplicate) toast.info('This file was uploaded before — the existing copy is linked.');
    } catch (e) {
      toast.error(errorMessage(e));
      setStage({ name: 'pick' });
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => stage.name !== 'working' && onOpenChange(o)}>
      <DialogContent wide title={stage.name === 'review' ? 'Review extracted invoice' : 'Scan an invoice'} description={stage.name === 'review' ? 'Check every field before saving — highlighted fields are uncertain.' : 'Photo or PDF. Text recognition runs on your device.'}>
        {stage.name === 'pick' && (
          <div className="grid gap-4">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <WorkspaceSelect value={ws} onChange={setWs} id="s-ws" />
              <div className="flex items-end pb-2"><AiToggle value={useAi} onChange={setUseAi} /></div>
            </div>
            <Dropzone onFiles={(f) => process(f[0])} multiple={false} accept="application/pdf,image/*" label="Drop the invoice here" hint="Or take a photo — flat, well lit, all four corners visible" />
          </div>
        )}
        {stage.name === 'working' && (
          <div className="grid place-items-center gap-4 py-10 text-center">
            <ScanLine className="size-8 animate-pulse text-primary" />
            <p className="text-sm">{stage.label}</p>
            <Progress value={stage.pct} className="max-w-xs" label="Scan progress" />
          </div>
        )}
        {stage.name === 'review' && (
          <div className="grid gap-4 md:grid-cols-[1fr_260px]">
            <div>
              <div className="mb-3 flex flex-wrap items-center gap-2"><Confidence value={stage.extraction.confidence} provider={stage.extraction.provider} /></div>
              {(stage.warning || stage.extraction.warnings.length > 0) && (
                <div className="mb-3 rounded-lg border border-warning/40 bg-warning/10 p-3 text-sm text-warning" role="status">
                  {[stage.warning, ...stage.extraction.warnings].filter(Boolean).map((w) => <p key={w} className="flex gap-2"><AlertTriangle className="mt-0.5 size-4 shrink-0" />{w}</p>)}
                </div>
              )}
              <TransactionForm initial={stage.draft} onDone={() => onOpenChange(false)} />
            </div>
            <details className="rounded-lg border bg-muted/40 p-3 text-xs md:open:block" open>
              <summary className="cursor-pointer text-sm font-medium">Recognised text</summary>
              <pre className="mt-2 max-h-[55vh] overflow-auto whitespace-pre-wrap font-mono text-[11px] leading-relaxed text-muted-foreground">{stage.text}</pre>
            </details>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
