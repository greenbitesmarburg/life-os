'use client';
import * as React from 'react';
import * as C from '@radix-ui/react-checkbox';
import * as S from '@radix-ui/react-switch';
import { Check } from 'lucide-react';
import { cn, colorVar } from '@/lib/utils';

export function Card({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn('rounded-xl border bg-card text-card-foreground shadow-[0_1px_2px_rgba(0,0,0,0.03)]', className)} {...props} />;
}
export function CardHeader({ title, action, icon, className, subtitle }: { title: React.ReactNode; action?: React.ReactNode; icon?: React.ReactNode; className?: string; subtitle?: React.ReactNode }) {
  return (
    <div className={cn('flex items-center justify-between gap-3 px-4 pt-4 pb-2', className)}>
      <div className="flex min-w-0 items-center gap-2">
        {icon && <span className="text-muted-foreground [&_svg]:size-4">{icon}</span>}
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold">{title}</h2>
          {subtitle && <p className="truncate text-xs text-muted-foreground">{subtitle}</p>}
        </div>
      </div>
      {action}
    </div>
  );
}

const badgeTones = {
  default: 'bg-muted text-foreground/80',
  sage: 'bg-[color-mix(in_oklab,var(--c-sage)_18%,transparent)] text-[color-mix(in_oklab,var(--c-sage)_70%,var(--foreground))]',
  lavender: 'bg-[color-mix(in_oklab,var(--c-lavender)_18%,transparent)] text-[color-mix(in_oklab,var(--c-lavender)_65%,var(--foreground))]',
  sky: 'bg-[color-mix(in_oklab,var(--c-sky)_18%,transparent)] text-[color-mix(in_oklab,var(--c-sky)_65%,var(--foreground))]',
  warn: 'bg-[color-mix(in_oklab,var(--c-amber)_20%,transparent)] text-warning',
  danger: 'bg-[color-mix(in_oklab,var(--destructive)_14%,transparent)] text-destructive',
  success: 'bg-[color-mix(in_oklab,var(--success)_14%,transparent)] text-success',
  outline: 'border border-border text-muted-foreground',
};
export type BadgeTone = keyof typeof badgeTones;
export function Badge({ tone = 'default', className, ...props }: React.HTMLAttributes<HTMLSpanElement> & { tone?: BadgeTone }) {
  return <span className={cn('inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11px] font-medium [&_svg]:size-3', badgeTones[tone], className)} {...props} />;
}

export function Dot({ color, className }: { color?: string | null; className?: string }) {
  return <span aria-hidden className={cn('inline-block size-2.5 shrink-0 rounded-full', className)} style={{ background: colorVar(color) }} />;
}

export function Skeleton({ className }: { className?: string }) {
  return <div className={cn('animate-pulse rounded-md bg-muted', className)} />;
}

export function EmptyState({ icon, title, body, action, className }: { icon?: React.ReactNode; title: string; body?: React.ReactNode; action?: React.ReactNode; className?: string }) {
  return (
    <div className={cn('flex flex-col items-center justify-center gap-2 rounded-xl border border-dashed px-6 py-10 text-center', className)}>
      {icon && <div className="mb-1 rounded-full bg-muted p-3 text-muted-foreground [&_svg]:size-5">{icon}</div>}
      <p className="text-sm font-medium">{title}</p>
      {body && <p className="max-w-sm text-sm text-muted-foreground">{body}</p>}
      {action && <div className="mt-2">{action}</div>}
    </div>
  );
}

export const Checkbox = React.forwardRef<React.ElementRef<typeof C.Root>, React.ComponentPropsWithoutRef<typeof C.Root>>(({ className, ...props }, ref) => (
  <C.Root ref={ref} className={cn('peer grid size-5 shrink-0 place-items-center rounded-md border border-input bg-card transition-colors data-[state=checked]:border-primary data-[state=checked]:bg-primary data-[state=checked]:text-primary-foreground', className)} {...props}>
    <C.Indicator><Check className="size-3.5" strokeWidth={3} /></C.Indicator>
  </C.Root>
));
Checkbox.displayName = 'Checkbox';

export const Switch = React.forwardRef<React.ElementRef<typeof S.Root>, React.ComponentPropsWithoutRef<typeof S.Root>>(({ className, ...props }, ref) => (
  <S.Root ref={ref} className={cn('inline-flex h-6 w-11 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent bg-input transition-colors data-[state=checked]:bg-primary disabled:opacity-50', className)} {...props}>
    <S.Thumb className="block size-5 rounded-full bg-white shadow transition-transform data-[state=checked]:translate-x-5" />
  </S.Root>
));
Switch.displayName = 'Switch';

export function Progress({ value, tone = 'primary', className, label }: { value: number; tone?: 'primary' | 'warn' | 'danger'; className?: string; label?: string }) {
  const color = tone === 'danger' ? 'var(--destructive)' : tone === 'warn' ? 'var(--c-amber)' : 'var(--primary)';
  const pct = Math.max(0, Math.min(100, value * 100));
  return (
    <div className={cn('h-2 w-full overflow-hidden rounded-full bg-muted', className)} role="progressbar" aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100} aria-label={label}>
      <div className="h-full rounded-full transition-[width] duration-500" style={{ width: `${pct}%`, background: color }} />
    </div>
  );
}

/** Shows how sure the extraction is. Low confidence asks the user to double-check. */
export function Confidence({ value, provider }: { value: number | null | undefined; provider?: string | null }) {
  if (value == null) return null;
  const tone: BadgeTone = value >= 0.8 ? 'success' : value >= 0.55 ? 'warn' : 'danger';
  const text = value >= 0.8 ? 'High confidence' : value >= 0.55 ? 'Check carefully' : 'Low confidence';
  return <Badge tone={tone} title={`${Math.round(value * 100)}% · ${provider && provider !== 'rules' ? `AI (${provider})` : 'built-in rules'}`}>{text} · {Math.round(value * 100)}%{provider ? ` · ${provider !== 'rules' ? 'AI' : 'rules'}` : ''}</Badge>;
}

export function PageHeader({ title, subtitle, actions }: { title: string; subtitle?: React.ReactNode; actions?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted-foreground">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

export function Stat({ label, value, hint, tone }: { label: string; value: React.ReactNode; hint?: React.ReactNode; tone?: 'good' | 'bad' | 'neutral' }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className={cn('mt-0.5 truncate text-lg font-semibold tabular-nums', tone === 'good' && 'text-success', tone === 'bad' && 'text-destructive')}>{value}</p>
      {hint && <p className="truncate text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}
