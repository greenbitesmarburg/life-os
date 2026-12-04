'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { AnimatePresence, motion } from 'framer-motion';
import { CalendarPlus, CheckSquare, FileUp, Inbox, Plus, ScanLine, ScrollText, TrendingDown, TrendingUp, X } from 'lucide-react';
import type { CalEvent, Contract, Task } from '@/lib/types';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { TaskForm } from '@/components/forms/task-form';
import { EventForm } from '@/components/forms/event-form';
import { TransactionForm, type TxDraft } from '@/components/forms/transaction-form';
import { ContractForm } from '@/components/forms/contract-form';
import { UploadDialog } from '@/components/documents/upload-dialog';
import { InvoiceScanDialog } from '@/components/documents/invoice-scan';

export type QuickKind = 'task' | 'event' | 'expense' | 'income' | 'transaction' | 'contract' | 'document' | 'scan' | 'note';

type State =
  | { kind: 'task'; initial?: Partial<Task> }
  | { kind: 'event'; initial?: Partial<CalEvent> }
  | { kind: 'transaction'; initial?: TxDraft }
  | { kind: 'contract'; initial?: Partial<Contract> & { document_id?: string | null } }
  | { kind: 'document'; workspaceId?: string; folderId?: string | null }
  | { kind: 'scan'; file?: File | null; txKind?: 'expense' | 'income' }
  | null;

interface QuickAddCtx {
  open: (kind: QuickKind, initial?: Record<string, unknown>) => void;
  openTask: (initial?: Partial<Task>) => void;
  openEvent: (initial?: Partial<CalEvent>) => void;
  openTransaction: (initial?: TxDraft) => void;
  openContract: (initial?: Partial<Contract> & { document_id?: string | null }) => void;
  openUpload: (opts?: { workspaceId?: string; folderId?: string | null }) => void;
  openScan: (opts?: { file?: File | null; txKind?: 'expense' | 'income' }) => void;
}

const Ctx = React.createContext<QuickAddCtx | null>(null);
export function useQuickAdd() {
  const c = React.useContext(Ctx);
  if (!c) throw new Error('useQuickAdd outside provider');
  return c;
}

export function QuickAddProvider({ children }: { children: React.ReactNode }) {
  const [state, setState] = React.useState<State>(null);
  const router = useRouter();
  const close = () => setState(null);

  const api = React.useMemo<QuickAddCtx>(() => ({
    open: (kind, initial) => {
      if (kind === 'note') return router.push('/inbox?focus=1');
      if (kind === 'expense' || kind === 'income') return setState({ kind: 'transaction', initial: { kind, ...(initial ?? {}) } as TxDraft });
      if (kind === 'transaction') return setState({ kind: 'transaction', initial: initial as TxDraft });
      if (kind === 'scan') return setState({ kind: 'scan' });
      if (kind === 'document') return setState({ kind: 'document' });
      setState({ kind, initial } as State);
    },
    openTask: (initial) => setState({ kind: 'task', initial }),
    openEvent: (initial) => setState({ kind: 'event', initial }),
    openTransaction: (initial) => setState({ kind: 'transaction', initial }),
    openContract: (initial) => setState({ kind: 'contract', initial }),
    openUpload: (opts) => setState({ kind: 'document', ...opts }),
    openScan: (opts) => setState({ kind: 'scan', file: opts?.file, txKind: opts?.txKind }),
  }), [router]);

  const s = state;
  return (
    <Ctx.Provider value={api}>
      {children}
      <Dialog open={s?.kind === 'task'} onOpenChange={(o) => !o && close()}>
        {s?.kind === 'task' && <DialogContent title={s.initial?.id ? 'Edit task' : 'New task'}><TaskForm initial={s.initial} onDone={close} /></DialogContent>}
      </Dialog>
      <Dialog open={s?.kind === 'event'} onOpenChange={(o) => !o && close()}>
        {s?.kind === 'event' && <DialogContent title={s.initial?.id ? 'Edit appointment' : 'New appointment'}><EventForm initial={s.initial} onDone={close} /></DialogContent>}
      </Dialog>
      <Dialog open={s?.kind === 'transaction'} onOpenChange={(o) => !o && close()}>
        {s?.kind === 'transaction' && <DialogContent title={s.initial?.id ? 'Edit transaction' : 'New transaction'}><TransactionForm initial={s.initial} onDone={close} /></DialogContent>}
      </Dialog>
      <Dialog open={s?.kind === 'contract'} onOpenChange={(o) => !o && close()}>
        {s?.kind === 'contract' && <DialogContent wide title={s.initial?.id ? 'Edit contract' : 'New contract or subscription'}><ContractForm initial={s.initial} onDone={close} /></DialogContent>}
      </Dialog>
      <UploadDialog open={s?.kind === 'document'} onOpenChange={(o) => !o && close()} workspaceId={s?.kind === 'document' ? s.workspaceId : undefined} folderId={s?.kind === 'document' ? s.folderId : undefined} />
      <InvoiceScanDialog open={s?.kind === 'scan'} onOpenChange={(o) => !o && close()} initialFile={s?.kind === 'scan' ? s.file : null} kind={s?.kind === 'scan' ? s.txKind : undefined} />
    </Ctx.Provider>
  );
}

const ACTIONS: { kind: QuickKind; label: string; icon: React.ComponentType<{ className?: string }>; color: string }[] = [
  { kind: 'note', label: 'Inbox note', icon: Inbox, color: 'var(--c-lavender)' },
  { kind: 'task', label: 'Task', icon: CheckSquare, color: 'var(--c-sage)' },
  { kind: 'event', label: 'Appointment', icon: CalendarPlus, color: 'var(--c-sky)' },
  { kind: 'expense', label: 'Expense', icon: TrendingDown, color: 'var(--c-rose)' },
  { kind: 'income', label: 'Income', icon: TrendingUp, color: 'var(--c-teal)' },
  { kind: 'scan', label: 'Scan invoice', icon: ScanLine, color: 'var(--c-amber)' },
  { kind: 'contract', label: 'Contract', icon: ScrollText, color: 'var(--c-sand)' },
  { kind: 'document', label: 'Document', icon: FileUp, color: 'var(--c-slate)' },
];

export function QuickAddFab() {
  const { open } = useQuickAdd();
  const [expanded, setExpanded] = React.useState(false);
  React.useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setExpanded(false);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [expanded]);
  return (
    <>
      <AnimatePresence>
        {expanded && <motion.div className="fixed inset-0 z-40 bg-background/60 backdrop-blur-[1px]" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} onClick={() => setExpanded(false)} />}
      </AnimatePresence>
      <div className="fixed bottom-20 right-4 z-50 flex flex-col items-end gap-2 md:bottom-6 md:right-6">
        <AnimatePresence>
          {expanded && ACTIONS.map((a, i) => (
            <motion.button
              key={a.kind}
              initial={{ opacity: 0, y: 12, scale: 0.9 }}
              animate={{ opacity: 1, y: 0, scale: 1, transition: { delay: (ACTIONS.length - i) * 0.025 } }}
              exit={{ opacity: 0, y: 8, transition: { duration: 0.1 } }}
              onClick={() => { setExpanded(false); open(a.kind); }}
              className="flex items-center gap-2.5 rounded-full border bg-card py-1.5 pl-3 pr-1.5 text-sm font-medium shadow-md hover:bg-muted"
            >
              {a.label}
              <span className="grid size-8 place-items-center rounded-full text-white" style={{ background: a.color }}><a.icon className="size-4" /></span>
            </motion.button>
          ))}
        </AnimatePresence>
        <motion.button
          whileTap={{ scale: 0.92 }}
          onClick={() => setExpanded((e) => !e)}
          aria-expanded={expanded}
          aria-label={expanded ? 'Close quick add' : 'Quick add'}
          className="grid size-14 place-items-center rounded-full bg-primary text-primary-foreground shadow-lg shadow-primary/30"
        >
          <motion.span animate={{ rotate: expanded ? 45 : 0 }}>{expanded ? <X className="size-6 -rotate-45" /> : <Plus className="size-6" />}</motion.span>
        </motion.button>
      </div>
    </>
  );
}
