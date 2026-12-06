'use client';
import * as React from 'react';
import Link from 'next/link';
import { addDays, addMinutes, differenceInMinutes, endOfDay, format, startOfDay } from 'date-fns';
import { toast } from 'sonner';
import { AlertTriangle, RefreshCw, Sparkles } from 'lucide-react';
import { useRows } from '@/lib/data';
import { useAgendaSources } from '@/lib/hooks';
import { buildAgenda } from '@/lib/domain/agenda';
import { CALENDAR_LABEL, overlapsWith, suggestTimes, type Integration } from '@/lib/domain/integrations';
import { isEnabled } from '@/lib/features';
import { errorMessage } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { summarise, useSyncNow } from './settings';

const ON = isEnabled('integrations');
const AUTO_KEY = 'lifeos:auto-sync';

/** Above the calendar: which accounts are synced, an automatic sync on open (at most every 10 minutes) and "Sync now". */
export function CalendarSyncBar() {
  const list = useRows<Pick<Integration, 'id' | 'provider' | 'account_email' | 'status' | 'last_sync_at' | 'last_error' | 'features'>>('integrations',
    { select: 'id, provider, account_email, status, last_sync_at, last_error, features', scoped: false, key: 'bar', enabled: ON }, { shouldRetryOnError: false });
  const sync = useSyncNow();
  const cals = (list.data ?? []).filter((i) => i.features.includes('calendar'));
  const has = cals.length > 0;

  React.useEffect(() => {
    if (!has) return;
    const last = Number(sessionStorage.getItem(AUTO_KEY) ?? 0);
    if (Date.now() - last < 10 * 60_000) return;
    sessionStorage.setItem(AUTO_KEY, String(Date.now()));
    sync.run({ auto: true }).catch(() => undefined);
  }, [has]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!ON || !has) return null;
  const problem = cals.find((i) => i.status !== 'active' || i.last_error);
  const last = cals.map((i) => i.last_sync_at).filter(Boolean).sort().at(-1);
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg bg-muted/50 px-3 py-2 text-xs">
      <span className="min-w-0 flex-1 truncate">
        Synced with {cals.map((i) => `${CALENDAR_LABEL[i.provider]} (${i.account_email})`).join(', ')}
        {last && <span className="text-muted-foreground"> · {format(new Date(last), 'HH:mm')}</span>}
      </span>
      {problem && <Link href="/settings?tab=integrations" className="inline-flex items-center gap-1 text-destructive hover:underline"><AlertTriangle className="size-3.5" />{problem.status === 'error' ? 'Reconnect needed' : 'Sync problem'}</Link>}
      <Button size="sm" variant="ghost" loading={sync.busy} onClick={async () => {
        try { const r = await sync.run(); const e = r.find((x) => x.error); if (e) toast.error(e.error!); else toast.success(summarise(r)); } catch (e) { toast.error(errorMessage(e)); }
      }}>{!sync.busy && <RefreshCw />}Sync now</Button>
    </div>
  );
}

/**
 * Under the time fields of the appointment form: warns about overlaps with other appointments and tasks and offers
 * free times of the same length on that day and the next six.
 */
type HintProps = { start: Date | null; end: Date | null; exceptId?: string; onPick: (start: Date, end: Date) => void };
export function ScheduleHint(p: HintProps) {
  return ON && p.start ? <Hint {...p} start={p.start} /> : null;
}

function Hint({ start, end, exceptId, onPick }: HintProps & { start: Date }) {
  const day = start;
  const from = React.useMemo(() => startOfDay(day), [day.toDateString()]); // eslint-disable-line react-hooks/exhaustive-deps
  const to = React.useMemo(() => endOfDay(addDays(from, 6)), [from]);
  const { data, loading } = useAgendaSources(from, to);
  const [open, setOpen] = React.useState(false);
  const busy = React.useMemo(() => (loading ? [] : overlapsWith(from, to, buildAgenda(data, from, to), exceptId)), [data, loading, from, to, exceptId]);
  const stop = end && end > start ? end : addMinutes(start, 60);
  const clashes = busy.filter((b) => b.start < stop && b.end > start);
  const minutes = Math.max(15, differenceInMinutes(stop, start));
  const ideas = open ? suggestTimes(busy, start, minutes, { limit: 6 }) : [];
  const t = (d: Date) => format(d, 'HH:mm');

  return (
    <div className="grid gap-2 text-xs">
      {clashes.length > 0 && (
        <p className="flex items-start gap-1.5 rounded-md bg-[color-mix(in_oklab,var(--c-amber)_15%,transparent)] px-2.5 py-1.5 text-foreground" role="status">
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-warning" />
          <span>Overlaps with {clashes.slice(0, 3).map((c) => `${c.title} (${t(c.start)}–${t(c.end)})`).join(', ')}{clashes.length > 3 ? ` and ${clashes.length - 3} more` : ''}.</span>
        </p>
      )}
      <div className="flex flex-wrap items-center gap-1.5">
        <Button type="button" size="sm" variant="ghost" className="h-7 px-2" onClick={() => setOpen((v) => !v)}><Sparkles />{open ? 'Hide free times' : 'Suggest a free time'}</Button>
        {open && !loading && !ideas.length && <span className="text-muted-foreground">No free {minutes}-minute slot between 8:00 and 20:00 this week.</span>}
        {ideas.map((s) => (
          <button key={s.toISOString()} type="button" onClick={() => onPick(s, addMinutes(s, minutes))}
            className="rounded-full border px-2.5 py-1 hover:border-primary hover:bg-primary/5">
            {format(s, 'EEE d MMM')} · {t(s)}–{t(addMinutes(s, minutes))}
          </button>
        ))}
      </div>
    </div>
  );
}
