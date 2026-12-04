'use client';
import * as React from 'react';
import { cn, colorVar, errorMessage } from '@/lib/utils';
import { Field } from '@/components/ui/form';
import { isMissingTable, MigrationNeeded } from '@/components/finance/wealth';

export const LIFE_MIGRATION = '20261206000007_life.sql';

/** Error box, or the "run this SQL file" notice when migration 007 hasn't been run yet. */
export function LoadError({ error }: { error: unknown }) {
  if (isMissingTable(error) || /invalid input value for enum|column .*task_id/i.test(errorMessage(error))) return <MigrationNeeded file={LIFE_MIGRATION} />;
  return <p className="rounded-lg bg-destructive/10 px-3 py-2 text-sm text-destructive">{errorMessage(error)}</p>;
}

export function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex w-fit flex-wrap rounded-lg bg-muted p-0.5 text-sm">
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)}
          className={cn('rounded-md px-3 py-1', value === o.value ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground')}>{o.label}</button>
      ))}
    </div>
  );
}

export const COLORS = ['sage', 'sky', 'lavender', 'amber', 'rose', 'teal'] as const;
export function ColorPicker({ value, onChange, id }: { value: string; onChange: (c: string) => void; id: string }) {
  return (
    <Field label="Colour" htmlFor={id}>
      <div id={id} className="flex gap-2">
        {COLORS.map((c) => <button key={c} type="button" aria-label={c} aria-pressed={value === c} onClick={() => onChange(c)} className={cn('size-6 rounded-full ring-offset-2 ring-offset-background', value === c && 'ring-2 ring-foreground')} style={{ background: colorVar(c) }} />)}
      </div>
    </Field>
  );
}

/** Small progress ring for goals. */
export function Ring({ value, color, size = 44 }: { value: number; color: string; size?: number }) {
  const r = (size - 6) / 2, c = 2 * Math.PI * r;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} className="shrink-0 -rotate-90" aria-hidden>
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--muted)" strokeWidth="5" />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={colorVar(color)} strokeWidth="5" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - Math.max(0, Math.min(1, value)))} />
    </svg>
  );
}

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
