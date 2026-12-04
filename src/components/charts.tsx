'use client';
import * as React from 'react';
import { useReducedMotion } from 'framer-motion';
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Cell, Legend, Line, ComposedChart, Pie, PieChart, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { fmtMoney } from '@/lib/domain/money';
import { colorVar } from '@/lib/utils';
import type { MonthTotals } from '@/lib/domain/finance';

const tooltipStyle = { background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 10, fontSize: 12, color: 'var(--foreground)' };

export function CashflowChart({ data, height = 220 }: { data: MonthTotals[]; height?: number }) {
  const reduce = useReducedMotion();
  return (
    <div style={{ height }} role="img" aria-label={`Cash flow for the last ${data.length} months`}>
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="label" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} />
          <YAxis tickLine={false} axisLine={false} width={48} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} tickFormatter={(v) => fmtMoney(v, 'EUR', { compact: true })} />
          <Tooltip contentStyle={tooltipStyle} cursor={{ fill: 'var(--muted)' }} formatter={(v) => fmtMoney(Number(v))} />
          <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12 }} />
          <Bar dataKey="income" name="Income" fill="var(--c-sage)" radius={[4, 4, 0, 0]} isAnimationActive={!reduce} maxBarSize={28} />
          <Bar dataKey="expense" name="Expenses" fill="var(--c-rose)" radius={[4, 4, 0, 0]} isAnimationActive={!reduce} maxBarSize={28} />
          <Line dataKey="net" name="Net" stroke="var(--c-lavender)" strokeWidth={2} dot={false} isAnimationActive={!reduce} />
        </ComposedChart>
      </ResponsiveContainer>
    </div>
  );
}

export function CategoryDonut({ data, height = 220 }: { data: { name: string; value: number; color: string }[]; height?: number }) {
  const reduce = useReducedMotion();
  const palette = ['sage', 'lavender', 'sky', 'sand', 'rose', 'amber', 'teal', 'slate'];
  const total = data.reduce((s, d) => s + d.value, 0);
  const top = data.slice(0, 7);
  const rest = data.slice(7).reduce((s, d) => s + d.value, 0);
  const rows = rest > 0 ? [...top, { name: 'Other', value: rest, color: 'slate' }] : top;
  return (
    <div className="grid items-center gap-4 sm:grid-cols-[180px_1fr]">
      <div style={{ height: Math.min(height, 180) }} role="img" aria-label="Spending by category">
        <ResponsiveContainer width="100%" height="100%">
          <PieChart>
            <Pie data={rows} dataKey="value" nameKey="name" innerRadius="58%" outerRadius="95%" paddingAngle={2} isAnimationActive={!reduce} stroke="var(--card)">
              {rows.map((r, i) => <Cell key={r.name} fill={colorVar(r.color !== 'sage' ? r.color : palette[i % palette.length])} />)}
            </Pie>
            <Tooltip contentStyle={tooltipStyle} formatter={(v) => fmtMoney(Number(v))} />
          </PieChart>
        </ResponsiveContainer>
      </div>
      <ul className="space-y-1.5 text-sm">
        {rows.map((r, i) => (
          <li key={r.name} className="flex items-center gap-2">
            <span className="size-2.5 shrink-0 rounded-full" style={{ background: colorVar(r.color !== 'sage' ? r.color : palette[i % palette.length]) }} />
            <span className="min-w-0 flex-1 truncate">{r.name}</span>
            <span className="tabular-nums text-muted-foreground">{total ? Math.round((r.value / total) * 100) : 0}%</span>
            <span className="w-24 text-right tabular-nums">{fmtMoney(r.value)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function BudgetChart({ data, height = 240 }: { data: { name: string; limit: number; spent: number }[]; height?: number }) {
  const reduce = useReducedMotion();
  return (
    <div style={{ height }} role="img" aria-label="Budget versus actual">
      <ResponsiveContainer width="100%" height="100%">
        <BarChart data={data} layout="vertical" margin={{ left: 8, right: 16 }}>
          <CartesianGrid horizontal={false} stroke="var(--border)" />
          <XAxis type="number" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} tickFormatter={(v) => fmtMoney(v, 'EUR', { compact: true })} />
          <YAxis type="category" dataKey="name" width={110} tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: 'var(--foreground)' }} />
          <Tooltip contentStyle={tooltipStyle} formatter={(v) => fmtMoney(Number(v))} cursor={{ fill: 'var(--muted)' }} />
          <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 12 }} />
          <Bar dataKey="limit" name="Budget" fill="var(--c-sky)" fillOpacity={0.35} radius={[0, 4, 4, 0]} isAnimationActive={!reduce} />
          <Bar dataKey="spent" name="Spent" radius={[0, 4, 4, 0]} isAnimationActive={!reduce}>
            {data.map((d) => <Cell key={d.name} fill={d.spent > d.limit ? 'var(--destructive)' : 'var(--c-sage)'} />)}
          </Bar>
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}

export function ForecastChart({ data, height = 200 }: { data: { date: string; balance: number }[]; height?: number }) {
  const reduce = useReducedMotion();
  const min = Math.min(0, ...data.map((p) => p.balance));
  return (
    <div style={{ height }} role="img" aria-label={`Projected balance over the next ${data.length - 1} days`}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="fc-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--c-sage)" stopOpacity={0.35} />
              <stop offset="100%" stopColor="var(--c-sage)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="date" tickLine={false} axisLine={false} minTickGap={40} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} tickFormatter={(v: string) => `${v.slice(8, 10)}.${v.slice(5, 7)}.`} />
          <YAxis tickLine={false} axisLine={false} width={52} domain={[min, 'auto']} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} tickFormatter={(v) => fmtMoney(v, 'EUR', { compact: true })} />
          <Tooltip contentStyle={tooltipStyle} formatter={(v) => [fmtMoney(Number(v)), 'Balance']} labelFormatter={(v) => String(v).split('-').reverse().join('.')} />
          {min < 0 && <ReferenceLine y={0} stroke="var(--destructive)" strokeDasharray="4 4" />}
          <Area type="stepAfter" dataKey="balance" stroke="var(--c-sage)" strokeWidth={2} fill="url(#fc-fill)" isAnimationActive={!reduce} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}

export function NetWorthChart({ data, height = 180 }: { data: { month: string; net: number }[]; height?: number }) {
  const reduce = useReducedMotion();
  return (
    <div style={{ height }} role="img" aria-label={`Net worth over the last ${data.length} months`}>
      <ResponsiveContainer width="100%" height="100%">
        <AreaChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }}>
          <defs>
            <linearGradient id="nw-fill" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--c-lavender)" stopOpacity={0.35} />
              <stop offset="100%" stopColor="var(--c-lavender)" stopOpacity={0.02} />
            </linearGradient>
          </defs>
          <CartesianGrid vertical={false} stroke="var(--border)" />
          <XAxis dataKey="month" tickLine={false} axisLine={false} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} tickFormatter={(v: string) => `${v.slice(5, 7)}/${v.slice(2, 4)}`} />
          <YAxis tickLine={false} axisLine={false} width={52} tick={{ fontSize: 11, fill: 'var(--muted-foreground)' }} tickFormatter={(v) => fmtMoney(v, 'EUR', { compact: true })} />
          <Tooltip contentStyle={tooltipStyle} formatter={(v) => [fmtMoney(Number(v)), 'Net worth']} labelFormatter={(v) => String(v).slice(0, 7)} />
          <ReferenceLine y={0} stroke="var(--border)" />
          <Area type="monotone" dataKey="net" stroke="var(--c-lavender)" strokeWidth={2} fill="url(#nw-fill)" isAnimationActive={!reduce} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
