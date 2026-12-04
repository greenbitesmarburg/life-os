'use client';
import * as React from 'react';
import { useRouter } from 'next/navigation';
import { format, isToday, isTomorrow } from 'date-fns';
import { CalendarDays, CheckSquare, Circle, CircleCheck, Repeat, ScrollText, TrendingDown, TrendingUp } from 'lucide-react';
import { toast } from 'sonner';
import type { AgendaItem } from '@/lib/domain/agenda';
import { SOURCE_LABEL } from '@/lib/domain/agenda';
import { fmtMoney } from '@/lib/domain/money';
import { useApp, useInvalidate } from '@/lib/data';
import { cn, colorVar, errorMessage } from '@/lib/utils';
import { completeTask } from '@/lib/actions';
import { supabase } from '@/lib/supabase/client';
import type { CalEvent, Task } from '@/lib/types';
import { Badge } from '@/components/ui/misc';
import { useQuickAdd } from '@/components/shell/quick-add';

const ICON = {
  task: CheckSquare, event: CalendarDays, payable: TrendingDown, receivable: TrendingUp, payment: TrendingDown,
  recurring: Repeat, contract_deadline: ScrollText, contract_end: ScrollText,
} as const;

export function useOpenAgendaItem() {
  const router = useRouter();
  const { openEvent } = useQuickAdd();
  return React.useCallback(async (it: AgendaItem) => {
    if (it.source === 'task') return router.push(`/tasks?open=${it.id}`);
    if (it.source === 'event') {
      const { data } = await supabase().from('events').select('*').eq('id', it.id).single();
      if (data) openEvent(data as CalEvent);
      return;
    }
    if (it.source === 'payable' || it.source === 'receivable' || it.source === 'payment') return router.push(`/finance?tab=open&open=${it.id}`);
    if (it.source === 'recurring') return router.push('/finance?tab=recurring');
    return router.push(`/contracts?open=${it.id}`);
  }, [router, openEvent]);
}

export function dayLabel(d: Date) {
  return isToday(d) ? 'Today' : isTomorrow(d) ? 'Tomorrow' : format(d, 'EEEE, d MMM');
}

export function AgendaList({ items, grouped = false, empty = 'Nothing scheduled.' }: { items: AgendaItem[]; grouped?: boolean; empty?: string }) {
  const open = useOpenAgendaItem();
  const { workspace } = useApp();
  const invalidate = useInvalidate();
  if (!items.length) return <p className="px-1 py-4 text-sm text-muted-foreground">{empty}</p>;

  async function toggle(it: AgendaItem) {
    try {
      const { data } = await supabase().from('tasks').select('*').eq('id', it.id).single();
      if (!data) return;
      const res = await completeTask(data as Task, !it.done);
      void invalidate('tasks');
      toast.success(it.done ? 'Reopened' : res.next ? 'Done — next one scheduled' : 'Done');
    } catch (e) { toast.error(errorMessage(e)); }
  }

  const rows: React.ReactNode[] = [];
  let lastDay = '';
  for (const it of items) {
    const day = format(it.start, 'yyyy-MM-dd');
    if (grouped && day !== lastDay) {
      rows.push(<li key={'h' + day} className="px-1 pb-1 pt-3 text-xs font-medium uppercase tracking-wide text-muted-foreground first:pt-0">{dayLabel(it.start)}</li>);
      lastDay = day;
    }
    const Icon = ICON[it.source];
    const ws = workspace(it.workspace_id);
    rows.push(
      <li key={it.key} className="group flex items-center gap-3 rounded-lg px-1 py-1.5 hover:bg-muted/60">
        {it.source === 'task' ? (
          <button onClick={() => toggle(it)} aria-label={it.done ? 'Mark as not done' : 'Mark as done'} className="text-muted-foreground hover:text-primary">
            {it.done ? <CircleCheck className="size-5 text-primary" /> : <Circle className="size-5" />}
          </button>
        ) : (
          <span className="grid size-5 place-items-center text-muted-foreground"><Icon className="size-4" /></span>
        )}
        <button onClick={() => open(it)} className="flex min-w-0 flex-1 items-center gap-2 text-left">
          <span className={cn('min-w-0 flex-1 truncate text-sm', it.done && 'text-muted-foreground line-through', it.overdue && 'text-destructive')}>{it.title}</span>
          {it.amount != null && <span className="shrink-0 text-sm tabular-nums">{fmtMoney(it.amount, it.meta ?? 'EUR')}</span>}
          {!it.allDay && <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{format(it.start, 'HH:mm')}</span>}
          {it.overdue && <Badge tone="danger">overdue</Badge>}
          {(it.source === 'contract_deadline' || it.source === 'recurring') && <Badge tone="outline" className="hidden sm:inline-flex">{SOURCE_LABEL[it.source]}</Badge>}
          {ws && <span className="size-2 shrink-0 rounded-full" style={{ background: colorVar(ws.color) }} title={ws.name} />}
        </button>
      </li>,
    );
  }
  return <ul>{rows}</ul>;
}
