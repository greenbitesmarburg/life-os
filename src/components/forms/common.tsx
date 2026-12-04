'use client';
import { cn } from '@/lib/utils';
import * as React from 'react';
import { format } from 'date-fns';
import { useApp } from '@/lib/data';
import type { CategoryScope } from '@/lib/types';
import { Field, Select, Input } from '@/components/ui/form';

export function WorkspaceSelect({ value, onChange, id = 'ws' }: { value: string; onChange: (v: string) => void; id?: string }) {
  const { workspaces } = useApp();
  return (
    <Field label="Workspace" htmlFor={id}>
      <Select id={id} value={value} onChange={(e) => onChange(e.target.value)} required>
        {workspaces.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
      </Select>
    </Field>
  );
}

export function CategorySelect({ workspaceId, scope, value, onChange, financeKind, id = 'cat', label = 'Category' }: { workspaceId: string; scope: CategoryScope; value: string | null; onChange: (v: string | null) => void; financeKind?: 'income' | 'expense'; id?: string; label?: string }) {
  const { categoriesFor } = useApp();
  const list = categoriesFor(workspaceId, scope, financeKind);
  return (
    <Field label={label} htmlFor={id}>
      <Select id={id} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">— None —</option>
        {list.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
      </Select>
    </Field>
  );
}

export function AccountSelect({ workspaceId, value, onChange, id = 'acc', label = 'Account' }: { workspaceId: string; value: string | null; onChange: (v: string | null) => void; id?: string; label?: string }) {
  const { accountsFor } = useApp();
  return (
    <Field label={label} htmlFor={id}>
      <Select id={id} value={value ?? ''} onChange={(e) => onChange(e.target.value || null)}>
        <option value="">— None —</option>
        {accountsFor(workspaceId).map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
      </Select>
    </Field>
  );
}

/** Money input that accepts "12,50" and "12.50". */
export function MoneyInput({ value, onChange, id, required, placeholder = '0,00', className, ...rest }: { value: string; onChange: (v: string) => void; id: string; required?: boolean; placeholder?: string } & Omit<React.InputHTMLAttributes<HTMLInputElement>, 'value' | 'onChange'>) {
  return (
    <div className="relative">
      <span className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted-foreground">€</span>
      <Input id={id} inputMode="decimal" autoComplete="off" required={required} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value.replace(/[^\d.,-]/g, ''))} {...rest} className={cn('pl-7 tabular-nums', className)} />
    </div>
  );
}

/** Split an ISO timestamp into local date + time strings for <input type="date|time">. */
export function splitDateTime(isoTs: string | null | undefined): { date: string; time: string } {
  if (!isoTs) return { date: '', time: '' };
  const v = new Date(isoTs);
  return { date: format(v, 'yyyy-MM-dd'), time: format(v, 'HH:mm') };
}
export function joinDateTime(date: string, time: string | null): string | null {
  if (!date) return null;
  const [y, m, d] = date.split('-').map(Number);
  const [hh, mm] = (time || '00:00').split(':').map(Number);
  return new Date(y, m - 1, d, hh, mm).toISOString();
}
