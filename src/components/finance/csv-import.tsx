'use client';
import * as React from 'react';
import { CheckCircle2, FileSpreadsheet } from 'lucide-react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate } from '@/lib/data';
import { guessMapping, mapRows, readCsv, type CsvMapping, type ParsedRow } from '@/lib/domain/csv';
import { fmtMoney } from '@/lib/domain/money';
import { fmtDate } from '@/lib/domain/dates';
import { errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Field, Select } from '@/components/ui/form';
import { Card, CardHeader } from '@/components/ui/misc';
import { Dropzone } from '@/components/ui/dropzone';
import { AccountSelect, WorkspaceSelect } from '@/components/forms/common';

const FIELDS: { key: keyof CsvMapping; label: string; required?: boolean }[] = [
  { key: 'date', label: 'Date', required: true }, { key: 'amount', label: 'Amount (+/−)' }, { key: 'debit', label: 'Debit column' }, { key: 'credit', label: 'Credit column' },
  { key: 'counterparty', label: 'Counterparty' }, { key: 'description', label: 'Description' }, { key: 'invoice_number', label: 'Reference / invoice no.' }, { key: 'category', label: 'Category' },
];

/** Bank CSV import. Duplicates (same row imported before) are skipped by a unique fingerprint in the database. */
export function CsvImport() {
  const { defaultWorkspaceId, categoriesFor, accountsFor } = useApp();
  const invalidate = useInvalidate();
  const [ws, setWs] = React.useState(defaultWorkspaceId);
  const [account, setAccount] = React.useState<string | null>(accountsFor(defaultWorkspaceId)[0]?.id ?? null);
  const [file, setFile] = React.useState<string | null>(null);
  const [headers, setHeaders] = React.useState<string[]>([]);
  const [rows, setRows] = React.useState<Record<string, string>[]>([]);
  const [mapping, setMapping] = React.useState<CsvMapping | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [result, setResult] = React.useState<{ created: number; skipped: number; failed: number } | null>(null);

  React.useEffect(() => { setAccount(accountsFor(ws)[0]?.id ?? null); }, [ws]); // eslint-disable-line react-hooks/exhaustive-deps

  async function load(files: File[]) {
    const f = files[0];
    if (!f) return;
    let text = await f.text();
    if (text.includes('�')) text = new TextDecoder('windows-1252').decode(await f.arrayBuffer()); // many German banks export Latin-1
    const parsed = readCsv(text);
    if (!parsed.headers.length) return toast.error('Could not read any columns from this file.');
    setFile(f.name); setHeaders(parsed.headers); setRows(parsed.rows); setMapping(guessMapping(parsed.headers)); setResult(null);
  }

  const preview = React.useMemo(() => (mapping ? mapRows(rows, mapping) : null), [rows, mapping]);

  async function run() {
    if (!preview?.ok.length) return;
    setBusy(true);
    const cats = categoriesFor(ws, 'finance');
    const catId = (r: ParsedRow) => (r.category ? cats.find((c) => c.name.toLowerCase() === r.category!.toLowerCase())?.id ?? null : null);
    let created = 0, skipped = 0, failed = 0;
    try {
      // check existing fingerprints in one round-trip, then insert only new rows
      const hashes = preview.ok.map((r) => r.import_hash);
      const existing = new Set<string>();
      for (let i = 0; i < hashes.length; i += 300) {
        const { data } = await supabase().from('transactions').select('import_hash').eq('workspace_id', ws).in('import_hash', hashes.slice(i, i + 300));
        data?.forEach((d) => existing.add(d.import_hash));
      }
      const fresh = preview.ok.filter((r) => !existing.has(r.import_hash));
      skipped = preview.ok.length - fresh.length;
      for (let i = 0; i < fresh.length; i += 200) {
        const chunk = fresh.slice(i, i + 200).map((r) => ({
          workspace_id: ws, account_id: account, kind: r.kind, status: 'paid', amount: r.amount, booking_date: r.booking_date,
          counterparty: r.counterparty, description: r.description, invoice_number: null, category_id: catId(r), import_hash: r.import_hash, source: 'csv',
        }));
        const { error, count } = await supabase().from('transactions').insert(chunk, { count: 'exact' });
        if (error) {
          // fall back row by row so one conflicting line doesn't block the rest
          for (const row of chunk) {
            const r = await supabase().from('transactions').insert(row);
            if (!r.error) created++; else if (r.error.code === '23505') skipped++; else failed++;
          }
        } else created += count ?? chunk.length;
      }
      setResult({ created, skipped, failed });
      void invalidate('transactions');
      toast.success(`Imported ${created} transactions${skipped ? `, skipped ${skipped} duplicates` : ''}`);
    } catch (e) {
      toast.error(errorMessage(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4">
      <Card className="p-4">
        <div className="grid gap-3 sm:grid-cols-2">
          <WorkspaceSelect value={ws} onChange={setWs} id="i-ws" />
          <AccountSelect workspaceId={ws} value={account} onChange={setAccount} id="i-acc" label="Into account" />
        </div>
        <Dropzone className="mt-4" onFiles={load} multiple={false} camera={false} accept=".csv,text/csv" label={file ?? 'Drop a bank export (CSV)'} hint="Comma or semicolon separated. German formats (1.234,56 / 31.12.2026) are understood." />
      </Card>
      {mapping && (
        <Card>
          <CardHeader icon={<FileSpreadsheet />} title="Match the columns" subtitle={`${rows.length} rows found in ${file}`} />
          <div className="grid gap-3 px-4 pb-4 sm:grid-cols-2 lg:grid-cols-4">
            {FIELDS.map((f) => (
              <Field key={f.key} label={f.label + (f.required ? ' *' : '')} htmlFor={`m-${f.key}`}>
                <Select id={`m-${f.key}`} value={mapping[f.key] ?? ''} onChange={(e) => setMapping({ ...mapping, [f.key]: e.target.value || null })}>
                  <option value="">—</option>
                  {headers.map((h) => <option key={h} value={h}>{h}</option>)}
                </Select>
              </Field>
            ))}
          </div>
          <p className="px-4 pb-3 text-xs text-muted-foreground">Negative amounts become expenses, positive ones income. Use either one amount column or separate debit/credit columns.</p>
        </Card>
      )}
      {preview && (
        <Card className="overflow-hidden">
          <CardHeader title="Preview" subtitle={`${preview.ok.length} valid · ${preview.errors.length} skipped`} action={result ? <span className="flex items-center gap-1 text-sm text-success"><CheckCircle2 className="size-4" />{result.created} imported · {result.skipped} duplicates · {result.failed} failed</span> : <Button size="sm" loading={busy} disabled={!preview.ok.length || !mapping?.date} onClick={run}>Import {preview.ok.length}</Button>} />
          <div className="max-h-96 overflow-auto border-t">
            <table className="w-full min-w-[560px] text-sm">
              <thead className="sticky top-0 bg-card"><tr className="border-b text-left text-xs text-muted-foreground"><th className="px-4 py-2 font-medium">Date</th><th className="px-4 py-2 font-medium">Counterparty</th><th className="px-4 py-2 font-medium">Description</th><th className="px-4 py-2 text-right font-medium">Amount</th></tr></thead>
              <tbody>
                {preview.ok.slice(0, 100).map((r) => (
                  <tr key={r.import_hash} className="border-b last:border-0">
                    <td className="whitespace-nowrap px-4 py-1.5">{fmtDate(r.booking_date)}</td>
                    <td className="max-w-48 truncate px-4 py-1.5">{r.counterparty}</td>
                    <td className="max-w-64 truncate px-4 py-1.5 text-muted-foreground">{r.description}</td>
                    <td className={`whitespace-nowrap px-4 py-1.5 text-right tabular-nums ${r.kind === 'income' ? 'text-success' : ''}`}>{fmtMoney(r.kind === 'income' ? r.amount : -r.amount, 'EUR', { sign: true })}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {preview.errors.length > 0 && <details className="border-t px-4 py-2 text-xs text-muted-foreground"><summary className="cursor-pointer">{preview.errors.length} rows skipped</summary><ul className="mt-1 space-y-0.5">{preview.errors.slice(0, 50).map((e) => <li key={e.line}>Line {e.line}: {e.reason}</li>)}</ul></details>}
        </Card>
      )}
    </div>
  );
}
