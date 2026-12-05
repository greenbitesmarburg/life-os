'use client';
import * as React from 'react';
import useSWR from 'swr';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { AlertTriangle, ArrowRightLeft, BookOpenText, FileSearch, GitBranch, ListPlus, Loader2, MessageCircleQuestion, ScanText, Search, Sparkles, Upload } from 'lucide-react';
import { supabase } from '@/lib/supabase/client';
import { useApp, useInvalidate, useRows } from '@/lib/data';
import { isEnabled } from '@/lib/features';
import { signedUrl, uploadDocument } from '@/lib/actions';
import { canOcr, extractText } from '@/lib/ocr';
import { fmtDate } from '@/lib/domain/dates';
import {
  collapseDiff, compareFacts, diffLines, diffStats, excerpt, groupHits, highlight, keyFacts, questionLang, searchTerms,
  type ChunkHit, type Explanation, type ExplainLang,
} from '@/lib/domain/doc-intel';
import type { DocumentRow } from '@/lib/types';
import { cn, errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Select, Textarea } from '@/components/ui/form';
import { Badge, Card, Confidence, Progress } from '@/components/ui/misc';
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog';
import { AiToggle, analyze } from '@/components/ai';
import { useQuickAdd } from '@/components/shell/quick-add';
import { Segmented } from '@/components/life/shared';
import { DOC_TYPES } from './upload-dialog';

export const DOC_AI_MIGRATION = '20261207000008_doc_intelligence.sql';

/** True once migration 008 has been run (and the feature isn't switched off). Everything else keeps working without it. */
export function useDocAiReady(): boolean {
  const { data } = useSWR(isEnabled('docAI') ? ['doc-ai-ready'] : null, async () => {
    const { error } = await supabase().from('documents').select('replaces_id').limit(1);
    return !error;
  }, { revalidateOnFocus: false, dedupingInterval: 10 * 60 * 1000 });
  return Boolean(data);
}

async function postJson<T>(url: string, body: unknown): Promise<T> {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error ?? 'Request failed'), { code: j.code });
  return j as T;
}

function Marked({ text, terms }: { text: string; terms: string[] }) {
  return <>{highlight(text, terms).map((p, i) => p.hit ? <mark key={i} className="rounded-sm bg-amber/35 px-0.5 text-inherit">{p.text}</mark> : <React.Fragment key={i}>{p.text}</React.Fragment>)}</>;
}
const typeLabel = (t: string) => DOC_TYPES.find((x) => x.value === t)?.label ?? t;

// ───────────────────────── search inside documents ─────────────────────────
interface SearchResp { hits: ChunkHit[]; mode: 'hybrid' | 'keyword'; warning: string | null }

/** Passages inside documents that match the search, with the matching words highlighted. */
export function InsideDocuments({ query, onOpen }: { query: string; onOpen: (id: string) => void }) {
  const { scope } = useApp();
  const { data, error, isLoading } = useSWR(query.length >= 2 ? ['doc-search', query, scope.join()] : null,
    () => postJson<SearchResp>('/api/documents/search', { q: query, workspaceIds: scope, limit: 30 }), { revalidateOnFocus: false, keepPreviousData: true });
  const terms = React.useMemo(() => searchTerms(query), [query]);
  const groups = React.useMemo(() => groupHits(data?.hits ?? []), [data]);
  if (query.length < 2) return null;
  return (
    <section className="mt-6" aria-label="Found inside documents">
      <h2 className="mb-2 flex items-center gap-2 text-sm font-medium">
        <FileSearch className="size-4 text-muted-foreground" />Found inside documents
        {data?.mode === 'hybrid' && <Badge tone="lavender"><Sparkles className="size-3" />smart search</Badge>}
        {isLoading && <Loader2 className="size-3.5 animate-spin text-muted-foreground" />}
      </h2>
      {error && <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{errorMessage(error)}</p>}
      {data?.warning && <p className="mb-2 text-xs text-muted-foreground">{data.warning}</p>}
      {data && !groups.length && <p className="text-sm text-muted-foreground">No text inside your documents matches. Documents need recognised text to be searchable (“Read text” above).</p>}
      <ul className="grid gap-2">
        {groups.map((g) => (
          <li key={g.document_id}>
            <Card className="transition-colors hover:border-primary/40">
              <button onClick={() => onOpen(g.document_id)} className="grid w-full gap-1.5 p-3 text-left">
                <p className="text-sm font-medium">{g.title} <span className="font-normal text-muted-foreground">· {typeLabel(g.doc_type)}{g.document_date ? ` · ${fmtDate(g.document_date)}` : ''}</span></p>
                {g.hits.map((h) => (
                  <p key={h.chunk_id} className="text-xs leading-relaxed text-muted-foreground">
                    <Marked text={excerpt(h.content, terms)} terms={terms} />
                    {h.meaning_rank && !h.keyword_rank && <span className="ml-1 text-lavender">(similar meaning)</span>}
                  </p>
                ))}
              </button>
            </Card>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ───────────────────────── ask your documents ─────────────────────────
interface AskResp { passages: ChunkHit[]; mode: string; answer: string | null; sources: number[]; confidence: number | null; provider: string; warning?: string | null }

export function AskDocumentsDialog({ open, onOpenChange, onOpen, docId }: { open: boolean; onOpenChange: (o: boolean) => void; onOpen: (id: string) => void; docId?: string | null }) {
  const { scope } = useApp();
  const [question, setQuestion] = React.useState('');
  const [useAi, setUseAi] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [res, setRes] = React.useState<(AskResp & { q: string }) | null>(null);

  async function ask(e?: React.FormEvent) {
    e?.preventDefault();
    const q = question.trim();
    if (q.length < 3) return;
    setBusy(true);
    try {
      const r = await postJson<AskResp>('/api/documents/ask', { question: q, lang: questionLang(q), workspaceIds: scope, docId: docId ?? null, useAi });
      setRes({ ...r, q });
    } catch (err) { toast.error(errorMessage(err)); } finally { setBusy(false); }
  }
  const terms = res ? searchTerms(res.q) : [];
  const cited = new Set(res?.sources ?? []);
  const ordered = res ? [...res.passages].sort((a, b) => Number(cited.has(b.chunk_id)) - Number(cited.has(a.chunk_id))) : [];
  const num = new Map(res?.passages.map((p, i) => [p.chunk_id, i + 1]));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent wide title={docId ? 'Ask this document' : 'Ask your documents'} description="Answers come only from your own documents, with the passages they are based on.">
        <form onSubmit={ask} className="grid gap-3">
          <Textarea autoFocus rows={2} value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="e.g. What is the notice period of my mobile contract? · Wann muss ich die Kfz-Steuer zahlen?"
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void ask(); } }} aria-label="Question" />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <AiToggle value={useAi} onChange={setUseAi} />
            <Button type="submit" loading={busy} disabled={question.trim().length < 3}><MessageCircleQuestion />Ask</Button>
          </div>
          <p className="text-xs text-muted-foreground">{useAi ? 'Only the most relevant passages (not whole documents) are sent to the AI provider.' : 'Without AI you get the most relevant passages — nothing leaves your account.'}</p>
        </form>

        {res && (
          <div className="mt-2 grid max-h-[55vh] gap-3 overflow-y-auto pr-1">
            {res.answer && (
              <div className="rounded-lg bg-accent p-3 text-sm leading-relaxed text-accent-foreground">
                <p className="whitespace-pre-wrap">{res.answer}</p>
                {res.sources.length > 0 && <p className="mt-1.5 text-xs opacity-80">Based on {res.sources.map((s) => `[${num.get(s)}]`).join(' ')}</p>}
                <div className="mt-2"><Confidence value={res.confidence} provider={res.provider} /></div>
              </div>
            )}
            {res.warning && <p className="text-xs text-muted-foreground">{res.warning}</p>}
            {!res.passages.length ? <p className="text-sm text-muted-foreground">Nothing in your documents matches this question. Only documents with recognised text can be searched.</p> : (
              <section>
                <h3 className="mb-1.5 text-sm font-medium">{res.answer ? 'Sources' : 'Most relevant passages'}</h3>
                <ul className="grid gap-2">
                  {ordered.map((p) => (
                    <li key={p.chunk_id}>
                      <button onClick={() => { onOpenChange(false); onOpen(p.document_id); }} className={cn('w-full rounded-lg border p-3 text-left hover:border-primary/40', cited.has(p.chunk_id) && 'border-primary/50')}>
                        <p className="mb-1 text-xs font-medium">[{num.get(p.chunk_id)}] {p.title}{p.document_date ? ` · ${fmtDate(p.document_date)}` : ''}</p>
                        <p className="text-xs leading-relaxed text-muted-foreground"><Marked text={excerpt(p.content, terms, 360)} terms={terms} /></p>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ───────────────────────── batch OCR ─────────────────────────
type NoText = Pick<DocumentRow, 'id' | 'title' | 'file_name' | 'mime_type' | 'storage_path'>;

/** Recognises the text of every document that has none yet, one after another, on this device. */
export function BatchOcrDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const invalidate = useInvalidate();
  const { data, isLoading } = useRows<NoText>('documents', { select: 'id, title, file_name, mime_type, storage_path', key: 'no-text', enabled: open, build: (b) => b.is('ocr_text', null).order('created_at', { ascending: false }).limit(200) });
  const todo = React.useMemo(() => (data ?? []).filter((d) => canOcr(d.mime_type)), [data]);
  const [state, setState] = React.useState<Record<string, 'done' | 'empty' | 'error' | 'running'>>({});
  const [pct, setPct] = React.useState(0);
  const [running, setRunning] = React.useState(false);
  const cancel = React.useRef(false);

  async function run() {
    setRunning(true); cancel.current = false;
    for (const d of todo) {
      if (cancel.current) break;
      if (state[d.id] === 'done' || state[d.id] === 'empty') continue;
      setState((s) => ({ ...s, [d.id]: 'running' })); setPct(0);
      try {
        const blob = await (await fetch(await signedUrl(d.storage_path))).blob();
        const r = await extractText(new File([blob], d.file_name, { type: d.mime_type }), (_s, p) => setPct(p));
        // an empty string marks "tried, nothing found" so the document isn't offered again
        const { error } = await supabase().from('documents').update({ ocr_text: r.text, ocr_engine: r.engine }).eq('id', d.id);
        if (error) throw error;
        setState((s) => ({ ...s, [d.id]: r.text ? 'done' : 'empty' }));
      } catch {
        setState((s) => ({ ...s, [d.id]: 'error' }));
      }
    }
    setRunning(false);
    void invalidate('documents');
  }
  const finished = Object.values(state).filter((v) => v !== 'running').length;

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) cancel.current = true; onOpenChange(o); }}>
      <DialogContent title="Read text from documents" description="Text recognition runs on this device. Keep this window open; it takes a few seconds per page.">
        {isLoading ? <Loader2 className="mx-auto size-5 animate-spin" /> : !todo.length ? (
          <p className="text-sm text-muted-foreground">All PDFs and images already have recognised text. 🎉</p>
        ) : (
          <div className="grid gap-3">
            <Progress value={todo.length ? finished / todo.length : 0} label="Documents processed" />
            <p className="text-sm text-muted-foreground">{finished} of {todo.length} done{running ? ` · current page ${Math.round(pct * 100)} %` : ''}</p>
            <ul className="max-h-72 space-y-1 overflow-y-auto text-sm">
              {todo.map((d) => (
                <li key={d.id} className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">{d.title}</span>
                  {state[d.id] === 'running' && <Loader2 className="size-3.5 animate-spin" />}
                  {state[d.id] === 'done' && <Badge tone="success">text found</Badge>}
                  {state[d.id] === 'empty' && <Badge>no text</Badge>}
                  {state[d.id] === 'error' && <Badge tone="danger">failed</Badge>}
                </li>
              ))}
            </ul>
          </div>
        )}
        <DialogFooter>
          {running ? <Button variant="outline" onClick={() => { cancel.current = true; }}>Stop after this one</Button>
            : todo.length > 0 && finished < todo.length && <Button onClick={run}><ScanText />{finished ? 'Continue' : `Read ${todo.length} document${todo.length === 1 ? '' : 's'}`}</Button>}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ───────────────────────── plain-language explanation ─────────────────────────
export function ExplainSection({ doc, patch }: { doc: DocumentRow; patch: (p: Partial<DocumentRow>) => Promise<unknown> }) {
  const quick = useQuickAdd();
  const ex = doc.explanation ?? null;
  const [lang, setLang] = React.useState<ExplainLang>(ex?.lang ?? 'en');
  const [useAi, setUseAi] = React.useState(false);
  const [busy, setBusy] = React.useState(false);

  async function run() {
    if (!doc.ocr_text) return toast.error('Recognise the text first.');
    setBusy(true);
    try {
      const r = await analyze<Explanation>('explain', doc.ocr_text, { useAi, lang });
      if (!r.result) throw new Error('No explanation');
      await patch({ explanation: r.result });
      if (r.warning) toast.warning(r.warning);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }

  return (
    <section className="grid gap-3 rounded-lg border p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-medium"><BookOpenText className="size-4 text-muted-foreground" />In plain words</h3>
        <div className="flex flex-wrap items-center gap-2">
          <Segmented label="Language" value={lang} onChange={setLang} options={[{ value: 'en', label: 'English' }, { value: 'de', label: 'Deutsch' }]} />
          <Button size="sm" variant={ex ? 'outline' : 'default'} onClick={run} loading={busy} disabled={!doc.ocr_text}>{ex ? 'Explain again' : 'Explain'}</Button>
        </div>
      </div>
      <AiToggle value={useAi} onChange={setUseAi} />
      {!ex ? <p className="text-sm text-muted-foreground">{doc.ocr_text ? 'Get a short explanation of what this letter or contract means and what you need to do.' : 'Recognise the text first (Text tab).'}</p> : (
        <div className="grid gap-3 text-sm">
          <p className="font-medium">{ex.headline}</p>
          {ex.points.length > 0 && <ul className="list-disc space-y-1 pl-5">{ex.points.map((p, i) => <li key={i}>{p}</li>)}</ul>}
          {ex.actions.length > 0 && (
            <div>
              <h4 className="mb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{ex.lang === 'de' ? 'Zu tun' : 'What to do'}</h4>
              <ul className="space-y-1">
                {ex.actions.map((a, i) => (
                  <li key={i} className="flex items-center gap-2">
                    <span className="flex-1">{a.text}{a.due && <span className="text-muted-foreground"> · {fmtDate(a.due)}</span>}</span>
                    <Button size="sm" variant="ghost" onClick={() => quick.openTask({ workspace_id: doc.workspace_id, title: a.text.slice(0, 200), notes: `From document: ${doc.title}`, ...(a.due ? { due_at: new Date(a.due + 'T09:00:00').toISOString(), due_all_day: true } : {}) })}><ListPlus />Task</Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {ex.watch_out.length > 0 && (
            <ul className="space-y-1 rounded-lg bg-warning/10 p-2.5">
              {ex.watch_out.map((w, i) => <li key={i} className="flex gap-2 text-warning"><AlertTriangle className="mt-0.5 size-3.5 shrink-0" /><span className="text-foreground">{w}</span></li>)}
            </ul>
          )}
          <p className="text-xs text-muted-foreground">{ex.provider === 'rules' ? 'Built-in rules' : `AI (${ex.provider})`} · {fmtDate(ex.created_at)} · {ex.lang === 'de' ? 'Keine Rechtsberatung.' : 'Not legal advice.'}</p>
        </div>
      )}
    </section>
  );
}

// ───────────────────────── versions & comparison ─────────────────────────
type VersionRow = Pick<DocumentRow, 'id' | 'title' | 'version' | 'created_at' | 'document_date' | 'replaces_id' | 'superseded_by'>;
const V_COLS = 'id, title, version, created_at, document_date, replaces_id, superseded_by';

async function versionChain(doc: DocumentRow): Promise<VersionRow[]> {
  const db = supabase();
  const get = async (id: string) => (await db.from('documents').select(V_COLS).eq('id', id).maybeSingle()).data as VersionRow | null;
  const older: VersionRow[] = [], newer: VersionRow[] = [];
  let prev = doc.replaces_id ?? null;
  for (let i = 0; prev && i < 20; i++) { const r = await get(prev); if (!r) break; older.push(r); prev = r.replaces_id ?? null; }
  let next = doc.superseded_by ?? null;
  for (let i = 0; next && i < 20; i++) { const r = await get(next); if (!r) break; newer.unshift(r); next = r.superseded_by ?? null; }
  return [...newer, { id: doc.id, title: doc.title, version: doc.version, created_at: doc.created_at, document_date: doc.document_date, replaces_id: doc.replaces_id, superseded_by: doc.superseded_by }, ...older];
}

export function VersionsSection({ doc, onChanged }: { doc: DocumentRow; onChanged: () => void }) {
  const router = useRouter();
  const invalidate = useInvalidate();
  const { data: chain } = useSWR(['doc-versions', doc.id, doc.replaces_id ?? '', doc.superseded_by ?? ''], () => versionChain(doc));
  const { data: others } = useRows<Pick<DocumentRow, 'id' | 'title' | 'doc_type' | 'created_at'>>('documents', {
    select: 'id, title, doc_type, created_at', key: `compare-${doc.workspace_id}`, scoped: false,
    build: (b) => b.eq('workspace_id', doc.workspace_id).neq('id', doc.id).not('ocr_text', 'is', null).order('created_at', { ascending: false }).limit(150),
  });
  const [compare, setCompare] = React.useState<[string, string] | null>(null);
  const [busy, setBusy] = React.useState(false);
  const [pct, setPct] = React.useState(0);
  const fileRef = React.useRef<HTMLInputElement>(null);
  const open = (id: string) => router.push(`/documents?open=${id}`, { scroll: false });

  async function uploadVersion(file: File) {
    setBusy(true); setPct(0);
    try {
      let text: { text: string; engine: string } | null = null;
      if (canOcr(file.type)) { try { text = await extractText(file, (_s, p) => setPct(p)); } catch { text = null; } }
      const r = await uploadDocument(file, doc.workspace_id, {
        title: doc.title, doc_type: doc.doc_type, folder_id: doc.folder_id, tags: doc.tags,
        ocr_text: text?.text ?? null, ocr_engine: text?.engine ?? null, replaces_id: doc.id, version: (doc.version ?? 1) + 1,
      });
      if (r.duplicate) { toast.info('This exact file is already stored — opening it.'); open(r.id); return; }
      void invalidate('documents');
      onChanged();
      toast.success(`Version ${(doc.version ?? 1) + 1} saved`, { action: { label: 'Compare', onClick: () => setCompare([doc.id, r.id]) } });
      open(r.id);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); if (fileRef.current) fileRef.current.value = ''; }
  }

  const hasHistory = (chain?.length ?? 1) > 1;
  return (
    <section>
      <h3 className="mb-2 flex items-center gap-2 text-sm font-medium"><GitBranch className="size-4 text-muted-foreground" />Versions</h3>
      {hasHistory && (
        <ul className="mb-2 space-y-1 text-sm">
          {chain!.map((v, i) => {
            const current = v.id === doc.id;
            const older = chain![i + 1];
            return (
              <li key={v.id} className={cn('flex items-center gap-2 rounded-lg px-2 py-1.5', current && 'bg-muted')}>
                <Badge tone={i === 0 ? 'success' : 'default'}>v{v.version ?? 1}</Badge>
                {current ? <span className="flex-1 truncate font-medium">{v.title} (open)</span>
                  : <button className="flex-1 truncate text-left hover:underline" onClick={() => open(v.id)}>{v.title}</button>}
                <span className="text-xs text-muted-foreground">{fmtDate(v.document_date ?? v.created_at)}</span>
                {older && <Button size="sm" variant="ghost" onClick={() => setCompare([older.id, v.id])}><ArrowRightLeft />Changes</Button>}
              </li>
            );
          })}
        </ul>
      )}
      {doc.superseded_by && <p className="mb-2 text-sm text-warning">A newer version of this document exists.</p>}
      <div className="flex flex-wrap items-center gap-2">
        {!doc.superseded_by && (
          <>
            <input ref={fileRef} type="file" accept="application/pdf,image/*,.txt" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void uploadVersion(f); }} />
            <Button size="sm" variant="outline" loading={busy} onClick={() => fileRef.current?.click()}><Upload />Upload new version</Button>
          </>
        )}
        {(others?.length ?? 0) > 0 && (
          <Select className="h-8 w-auto max-w-56 text-sm" value="" aria-label="Compare with another document" onChange={(e) => e.target.value && setCompare([e.target.value, doc.id])}>
            <option value="">Compare with…</option>
            {others!.map((o) => <option key={o.id} value={o.id}>{o.title} · {fmtDate(o.created_at)}</option>)}
          </Select>
        )}
      </div>
      {busy && pct > 0 && <Progress className="mt-2" value={pct} label="Reading the new version" />}
      {!hasHistory && <p className="mt-1.5 text-xs text-muted-foreground">Got an updated contract or a new letter about the same thing? Upload it as a new version to keep the history and see what changed.</p>}
      <CompareDialog ids={compare} onClose={() => setCompare(null)} />
    </section>
  );
}

type CmpDoc = Pick<DocumentRow, 'id' | 'title' | 'version' | 'ocr_text' | 'created_at' | 'document_date'>;
interface AiCompare { summary: string | null; changes: { topic: string; before: string | null; after: string | null; impact: 'better' | 'worse' | 'neutral' | 'unclear' }[]; provider?: string }
const IMPACT_TONE = { better: 'success', worse: 'danger', neutral: 'default', unclear: 'default' } as const;

/** Old vs new: key facts side by side, an optional AI summary, and the changed lines. */
export function CompareDialog({ ids, onClose }: { ids: [string, string] | null; onClose: () => void }) {
  const { data } = useSWR(ids ? ['doc-compare', ...ids] : null, async () => {
    const { data: rows, error } = await supabase().from('documents').select('id, title, version, ocr_text, created_at, document_date').in('id', ids!);
    if (error) throw error;
    const byId = new Map((rows as CmpDoc[]).map((r) => [r.id, r]));
    return [byId.get(ids![0]), byId.get(ids![1])] as [CmpDoc | undefined, CmpDoc | undefined];
  });
  const [a, b] = data ?? [];
  const ready = Boolean(a?.ocr_text && b?.ocr_text);
  const facts = React.useMemo(() => (ready ? compareFacts(keyFacts(a!.ocr_text!), keyFacts(b!.ocr_text!)) : []), [ready, a, b]);
  const ops = React.useMemo(() => (ready ? diffLines(a!.ocr_text!, b!.ocr_text!) : []), [ready, a, b]);
  const stats = diffStats(ops);
  const shown = React.useMemo(() => collapseDiff(ops, 2).slice(0, 500), [ops]);
  const [useAi, setUseAi] = React.useState(false);
  const [lang, setLang] = React.useState<ExplainLang>('en');
  const [ai, setAi] = React.useState<AiCompare | null>(null);
  const [busy, setBusy] = React.useState(false);
  React.useEffect(() => setAi(null), [ids?.[0], ids?.[1]]); // eslint-disable-line react-hooks/exhaustive-deps

  async function summarise() {
    setBusy(true);
    try {
      const r = await analyze<AiCompare>('compare', a!.ocr_text!, { useAi, lang, textB: b!.ocr_text! });
      setAi({ ...(r.result ?? { summary: null, changes: [] }), provider: r.provider });
      if (r.warning) toast.warning(r.warning);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); }
  }
  const label = (d?: CmpDoc) => (d ? `${d.version && d.version > 1 ? `v${d.version} · ` : ''}${fmtDate(d.document_date ?? d.created_at)}` : '');

  return (
    <Dialog open={Boolean(ids)} onOpenChange={(o) => !o && onClose()}>
      <DialogContent wide title="What changed" description={a && b ? `“${a.title}” (${label(a)}) → “${b.title}” (${label(b)})` : undefined}>
        {!data ? <Loader2 className="mx-auto size-5 animate-spin" /> : !ready ? (
          <p className="text-sm text-muted-foreground">Both documents need recognised text to be compared — open each one and use “Recognise text”.</p>
        ) : (
          <div className="grid max-h-[65vh] gap-4 overflow-y-auto pr-1">
            {facts.length > 0 && (
              <table className="w-full text-sm">
                <thead><tr className="text-left text-xs text-muted-foreground"><th className="py-1 font-normal">Key facts</th><th className="py-1 font-normal">Before</th><th className="py-1 font-normal">After</th></tr></thead>
                <tbody>
                  {facts.map((f) => (
                    <tr key={f.key} className={cn('border-t', f.changed && 'font-medium')}>
                      <td className="py-1.5 pr-2">{f.label}</td><td className="py-1.5 pr-2 tabular-nums">{f.before ?? '—'}</td>
                      <td className={cn('py-1.5 tabular-nums', f.changed && 'text-primary')}>{f.after ?? '—'}{f.changed && ' •'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <section className="grid gap-2 rounded-lg border p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <AiToggle value={useAi} onChange={setUseAi} />
                <div className="flex items-center gap-2">
                  <Segmented label="Language" value={lang} onChange={setLang} options={[{ value: 'en', label: 'EN' }, { value: 'de', label: 'DE' }]} />
                  <Button size="sm" variant="outline" onClick={summarise} loading={busy}><Sparkles />Summarise changes</Button>
                </div>
              </div>
              {ai && (
                <div className="grid gap-2 text-sm">
                  {ai.summary ? <p className="rounded-lg bg-accent p-2.5 text-accent-foreground">{ai.summary}</p> : <p className="text-muted-foreground">Without AI only the key facts above are compared.</p>}
                  {ai.summary && ai.changes.map((c, i) => (
                    <p key={i} className="flex flex-wrap items-center gap-1.5"><Badge tone={IMPACT_TONE[c.impact]}>{c.impact}</Badge><span className="font-medium">{c.topic}:</span> {c.before ?? '—'} → {c.after ?? '—'}</p>
                  ))}
                </div>
              )}
            </section>
            <section>
              <h3 className="mb-1.5 text-sm font-medium">Changed text <span className="font-normal text-muted-foreground">· {stats.added} added, {stats.removed} removed</span></h3>
              {!stats.added && !stats.removed ? <p className="text-sm text-muted-foreground">The recognised text is identical.</p> : (
                <div className="rounded-lg border font-mono text-[11px] leading-relaxed">
                  {shown.map((o, i) => o.type === 'skip'
                    ? <p key={i} className="bg-muted/50 px-2 py-0.5 text-muted-foreground">… {o.count} unchanged line{o.count === 1 ? '' : 's'}</p>
                    : <p key={i} className={cn('whitespace-pre-wrap px-2', o.type === 'add' && 'bg-success/15', o.type === 'del' && 'bg-destructive/10 text-muted-foreground line-through')}>
                        <span className="mr-1.5 select-none opacity-60">{o.type === 'add' ? '+' : o.type === 'del' ? '−' : ' '}</span>{o.text}
                      </p>)}
                </div>
              )}
            </section>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ───────────────────────── smart search settings ─────────────────────────
interface EmbedStatus { configured: boolean; external?: boolean; consent: boolean; model: string | null; total: number | null; remaining: number | null; code?: string }

/** Builds missing embeddings in the background while the documents page is open (only with smart-search consent). */
export function useAutoIndex(enabled: boolean) {
  const { profile } = useApp();
  React.useEffect(() => {
    if (!enabled || !profile.ai_consent || !profile.ai_search_consent_at) return;
    try { const last = Number(sessionStorage.getItem('lifeos.autoindex') ?? 0); if (Date.now() - last < 60_000) return; sessionStorage.setItem('lifeos.autoindex', String(Date.now())); } catch { /* storage blocked */ }
    void fetch('/api/documents/embed', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ batches: 2 }) }).catch(() => undefined);
  }, [enabled, profile.ai_consent, profile.ai_search_consent_at]);
}

/** Settings → Privacy & AI: opt-in for meaning-based search, and building the index. */
export function SmartSearchCard() {
  const { user, profile, refreshProfile } = useApp();
  const { data: status, mutate } = useSWR<EmbedStatus>('/api/documents/embed', (u: string) => fetch(u).then((r) => r.json()));
  const [confirming, setConfirming] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [progress, setProgress] = React.useState<{ done: number; total: number } | null>(null);
  const consent = Boolean(profile.ai_consent && profile.ai_search_consent_at);

  async function index() {
    setBusy(true);
    try {
      let total = status?.total ?? 0, remaining = status?.remaining ?? 0, done = 0;
      setProgress({ done: 0, total: remaining });
      for (let i = 0; i < 200; i++) {
        const r = await postJson<{ indexed: number; remaining: number; total: number }>('/api/documents/embed', { batches: 4 });
        done += r.indexed; total = r.total; remaining = r.remaining;
        setProgress({ done, total: done + remaining });
        if (!r.remaining || !r.indexed) break;
      }
      toast.success(remaining ? `Indexed ${done} passages — ${remaining} left for later` : `Smart search is up to date (${total} passages)`);
    } catch (e) { toast.error(errorMessage(e)); } finally { setBusy(false); setProgress(null); void mutate(); }
  }
  async function grant() {
    const now = new Date().toISOString();
    const { error } = await supabase().from('profiles').update({ ai_search_consent_at: now, ...(profile.ai_consent ? {} : { ai_consent: true, ai_consent_at: now }) }).eq('id', user.id);
    if (error) return toast.error(errorMessage(error));
    setConfirming(false);
    await refreshProfile();
    await mutate();
    void index();
  }
  async function withdraw() {
    const { error } = await supabase().from('profiles').update({ ai_search_consent_at: null }).eq('id', user.id);
    if (error) return toast.error(errorMessage(error));
    // the vectors are derived from your text — remove them too
    await supabase().from('document_chunks').update({ embedding: null, embedding_model: null }).not('embedding', 'is', null);
    await refreshProfile(); void mutate();
    toast.success('Smart search switched off and its index deleted');
  }

  if (!isEnabled('docAI')) return null;
  return (
    <div className="grid gap-2 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <Search className="size-4 text-muted-foreground" />Smart document search:
        {consent ? <><Badge tone="success">on since {fmtDate(profile.ai_search_consent_at!)}</Badge><Button variant="link" size="sm" className="h-auto p-0" onClick={withdraw}>Switch off</Button></>
          : <Badge>off — keyword search only</Badge>}
      </p>
      {status?.code === 'migration' ? <p className="text-xs text-muted-foreground">Run the SQL migration {DOC_AI_MIGRATION} first.</p>
        : !status?.configured ? <p className="text-xs text-muted-foreground">Needs an embedding provider on the server (GEMINI_API_KEY or OLLAMA_URL; see .env.example).</p>
        : consent ? (
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs text-muted-foreground">{status.total ?? 0} passages · {status.remaining ? `${status.remaining} not indexed yet` : 'all indexed'} · {status.model}</span>
            {(status.remaining ?? 0) > 0 && <Button size="sm" variant="outline" onClick={index} loading={busy}>Index now</Button>}
          </div>
        ) : <Button size="sm" variant="outline" className="w-fit" onClick={() => setConfirming(true)}>Turn on smart search…</Button>}
      {progress && <Progress value={progress.total ? progress.done / progress.total : 0} label="Indexing" />}

      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent title="Turn on smart search?" description="Find documents by meaning, not just exact words.">
          <div className="grid gap-2 text-sm">
            <p>Smart search turns the recognised text of <strong>all documents in workspaces you can edit</strong> into number vectors (“embeddings”) so that a search for “car insurance” also finds “Kfz-Haftpflicht”.</p>
            <p>To do that, the text is sent in pieces to <strong>{status?.model ?? 'the embedding provider'}</strong>{status?.external ? ', an external service' : ' on your own server'}. New and changed documents are added automatically while you use the Documents page. The vectors are stored in your database only.</p>
            <p className="text-muted-foreground">Keyword search, answers from passages and everything else keep working without this. You can switch it off at any time; the index is then deleted.</p>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setConfirming(false)}>Cancel</Button>
            <Button onClick={grant}>Allow and build index</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
