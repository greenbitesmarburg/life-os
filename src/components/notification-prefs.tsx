'use client';
import * as React from 'react';
import { toast } from 'sonner';
import { supabase } from '@/lib/supabase/client';
import { useApp } from '@/lib/data';
import type { NotificationPrefs } from '@/lib/types';
import { errorMessage } from '@/lib/utils';
import { Field, Input } from '@/components/ui/form';
import { Switch } from '@/components/ui/misc';

/** Notification preferences, stored on the profile. Changes save immediately. */
export function NotificationPrefsForm() {
  const { profile, user, refreshProfile } = useApp();
  const prefs = profile.notification_prefs;
  const [perm, setPerm] = React.useState<NotificationPermission | 'unsupported'>('default');
  React.useEffect(() => { setPerm(typeof Notification === 'undefined' ? 'unsupported' : Notification.permission); }, []);

  async function save(patch: Partial<NotificationPrefs>) {
    const { error } = await supabase().from('profiles').update({ notification_prefs: { ...prefs, ...patch } }).eq('id', user.id);
    if (error) return toast.error(errorMessage(error));
    await refreshProfile();
  }

  async function toggleBrowser(on: boolean) {
    if (on && perm !== 'granted') {
      if (perm === 'unsupported') return toast.error('This browser does not support notifications.');
      const p = await Notification.requestPermission();
      setPerm(p);
      if (p !== 'granted') return toast.error('Notifications are blocked in your browser settings.');
    }
    await save({ browser: on });
  }

  const Row = ({ label, hint, checked, onChange, id }: { label: string; hint?: string; checked: boolean; onChange: (v: boolean) => void; id: string }) => (
    <div className="flex items-start justify-between gap-4 py-2.5">
      <label htmlFor={id} className="text-sm">
        {label}
        {hint && <span className="block text-xs text-muted-foreground">{hint}</span>}
      </label>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
  const Num = ({ label, k, min, max, unit }: { label: string; k: keyof NotificationPrefs; min: number; max: number; unit: string }) => (
    <Field label={`${label} (${unit})`} htmlFor={`np-${k}`}>
      <Input id={`np-${k}`} type="number" min={min} max={max} defaultValue={prefs[k] as number}
        onBlur={(e) => { const v = Math.max(min, Math.min(max, Number(e.target.value) || 0)); if (v !== prefs[k]) void save({ [k]: v }); }} />
    </Field>
  );

  return (
    <div className="grid gap-4">
      <div className="divide-y">
        <Row id="np-inapp" label="In-app reminders" hint="Bell icon and this page." checked={prefs.in_app} onChange={(v) => save({ in_app: v })} />
        <Row id="np-browser" label="Browser notifications" hint={perm === 'denied' ? 'Blocked in your browser — allow them in site settings.' : 'Shown while Life OS is open in a background tab.'} checked={prefs.browser && perm === 'granted'} onChange={toggleBrowser} />
        <Row id="np-email" label="E-mail digests" hint="Sent by the daily job through your n8n webhook (N8N_WEBHOOK_URL). Without it nothing is e-mailed." checked={prefs.email} onChange={(v) => save({ email: v })} />
        <Row id="np-daily" label="Daily agenda" hint="Every morning: today's tasks, appointments and payments." checked={prefs.daily_agenda} onChange={(v) => save({ daily_agenda: v })} />
        <Row id="np-weekly" label="Weekly review" hint="Mondays: what's overdue and what's coming up." checked={prefs.weekly_review} onChange={(v) => save({ weekly_review: v })} />
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Num label="Tasks due" k="task_days_before" min={0} max={30} unit="days before" />
        <Num label="Payments due" k="payment_days_before" min={0} max={60} unit="days before" />
        <Num label="Appointments" k="appointment_minutes_before" min={0} max={2880} unit="minutes before" />
        <Num label="Contract cancellation deadlines (default)" k="contract_days_before" min={0} max={365} unit="days before" />
      </div>
    </div>
  );
}
