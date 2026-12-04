#!/usr/bin/env node
/**
 * Creates (or re-creates) a DEMO account with sample data for screenshots and walkthroughs.
 * LOCAL / STAGING ONLY — never run against production.
 *
 *   node scripts/seed-demo.mjs
 *
 * Reads .env.local, deletes any previous demo user with the same e-mail, creates a fresh one with a
 * random password and writes the credentials to .demo-credentials.json (git-ignored).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

const env = Object.fromEntries(
  readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n').filter((l) => l.includes('=') && !l.startsWith('#')).map((l) => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim()]),
);
const url = env.NEXT_PUBLIC_SUPABASE_URL;
if (!/127\.0\.0\.1|localhost|staging|dev/.test(url) && !process.argv.includes('--force')) {
  console.error(`Refusing to seed ${url}: looks like production. Pass --force if this really is a test project.`);
  process.exit(1);
}
const db = createClient(url, env.SUPABASE_SERVICE_ROLE_KEY, { auth: { persistSession: false } });
const EMAIL = 'walkthrough@lifeos.test';

const must = (r, what) => { if (r.error) { console.error(what, r.error); process.exit(1); } return r.data; };
const iso = (d) => d.toISOString().slice(0, 10);
const today = new Date(); today.setHours(12, 0, 0, 0);
const day = (offset) => { const d = new Date(today); d.setDate(d.getDate() + offset); return iso(d); };
const at = (offset, hh, mm = 0) => { const d = new Date(today); d.setDate(d.getDate() + offset); d.setHours(hh, mm, 0, 0); return d.toISOString(); };
const monthDay = (monthsAgo, dom) => { const d = new Date(today.getFullYear(), today.getMonth() - monthsAgo, dom, 12); return iso(d); };
let seed = 7;
const rnd = (min, max) => { seed = (seed * 9301 + 49297) % 233280; return Math.round((min + (seed / 233280) * (max - min)) * 100) / 100; };

// ── user ────────────────────────────────────────────────────────────
const { data: list } = await db.auth.admin.listUsers({ perPage: 1000 });
const old = list.users.find((u) => u.email === EMAIL);
if (old) must(await db.auth.admin.deleteUser(old.id), 'delete old demo user');
const password = randomBytes(12).toString('base64url');
const user = must(await db.auth.admin.createUser({ email: EMAIL, password, email_confirm: true, user_metadata: { display_name: 'Alex' } }), 'create user').user;
writeFileSync(new URL('../.demo-credentials.json', import.meta.url), JSON.stringify({ email: EMAIL, password, note: 'Local demo account created by scripts/seed-demo.mjs' }, null, 2));

// ── workspaces ──────────────────────────────────────────────────────
must(await db.from('profiles').update({ display_name: 'Alex' }).eq('id', user.id), 'profile');
const personal = must(await db.from('workspaces').select('*').eq('owner_id', user.id).single(), 'personal ws');
const cafe = must(await db.from('workspaces').insert({ owner_id: user.id, name: 'Corner Café', kind: 'business', color: 'amber', position: 1 }).select().single(), 'cafe ws');
const cats = must(await db.from('categories').select('id, name, scope, workspace_id').in('workspace_id', [personal.id, cafe.id]), 'categories');
const cat = (ws, scope, name) => cats.find((c) => c.workspace_id === ws.id && c.scope === scope && c.name === name)?.id ?? null;
const accounts = must(await db.from('accounts').select('id, workspace_id').in('workspace_id', [personal.id, cafe.id]), 'accounts');
const acc = (ws) => accounts.find((a) => a.workspace_id === ws.id).id;
must(await db.from('accounts').update({ name: 'Girokonto', opening_balance: 2400 }).eq('id', acc(personal)), 'acc');
must(await db.from('accounts').update({ name: 'Business account', opening_balance: 8000 }).eq('id', acc(cafe)), 'acc');

// ── finance: 6 months of history ────────────────────────────────────
const P = personal, C = cafe, tx = [];
const add = (ws, kind, amount, booking_date, counterparty, category, extra = {}) =>
  tx.push({ workspace_id: ws.id, account_id: acc(ws), kind, status: 'paid', amount, booking_date, counterparty, category_id: cat(ws, 'finance', category), ...extra });

const rent = must(await db.from('recurring_transactions').insert({
  workspace_id: P.id, account_id: acc(P), kind: 'expense', counterparty: 'Wohnbau GmbH', description: 'Rent', amount: 1150, frequency: 'monthly',
  start_date: monthDay(5, 1), generated_until: monthDay(0, 1), category_id: cat(P, 'finance', 'Housing'), payment_method: 'direct_debit',
}).select().single(), 'rent');

for (let m = 5; m >= 0; m--) {
  add(P, 'income', 3450, monthDay(m + 1, 28) > day(0) ? monthDay(m, 1) : monthDay(m + 1, 28), 'Acme Logistics', 'Salary');
  add(P, 'expense', 1150, monthDay(m, 1), 'Wohnbau GmbH', 'Housing', { recurring_id: rent.id, source: 'recurring', payment_method: 'direct_debit' });
  const weeks = m === 0 ? 1 : 4;
  for (let w = 0; w < weeks; w++) add(P, 'expense', rnd(55, 110), monthDay(m, 2 + w * 7), ['REWE', 'Edeka', 'Aldi', 'Lidl'][w % 4], 'Groceries');
  if (m > 0) {
    add(P, 'expense', rnd(30, 90), monthDay(m, 12), 'Deutsche Bahn', 'Transport');
    add(P, 'expense', rnd(40, 160), monthDay(m, 18), ['Kino Central', 'Restaurant Lisboa', 'Thalia', 'Concert tickets', 'Climbing gym'][m % 5], 'Leisure');
    add(P, 'expense', 39.99, monthDay(m, 15), 'Telekom', 'Subscriptions', { payment_method: 'direct_debit' });
    add(P, 'expense', 13.99, monthDay(m, 20), 'Netflix', 'Subscriptions', { payment_method: 'card' });
  }
  // café
  const weeksC = m === 0 ? 0 : 4;
  for (let w = 0; w < weeksC; w++) add(C, 'income', rnd(2600, 3900), monthDay(m, 3 + w * 7), 'Card & cash sales', 'Sales');
  if (m > 0) {
    add(C, 'expense', 2200, monthDay(m, 1), 'Immobilien Krause', 'Rent');
    add(C, 'expense', 3800, monthDay(m, 28), 'Payroll', 'Salaries');
    add(C, 'expense', rnd(900, 1500), monthDay(m, 9), 'Rösterei Blau', 'Goods & materials', { invoice_number: `RB-${2026}-${100 + m}` });
    add(C, 'expense', rnd(400, 800), monthDay(m, 16), 'Metro', 'Goods & materials');
    add(C, 'expense', 49, monthDay(m, 5), 'Kassensystem Pro', 'Software & subscriptions');
    add(C, 'expense', rnd(250, 420), monthDay(m, 22), 'Stadtwerke', 'Utilities');
  }
}
// open items
add(P, 'expense', 86.4, day(-2), 'Stadtwerke', 'Housing', { status: 'open', due_date: day(8), description: 'Electricity December', invoice_number: 'SW-88412' });
add(C, 'income', 1250, day(-10), 'Müller GmbH', 'Services', { status: 'open', due_date: day(10), description: 'Christmas party catering', invoice_number: 'CC-2026-041' });
add(C, 'income', 380, day(-24), 'Kanzlei Weber', 'Services', { status: 'open', due_date: day(-7), description: 'Office breakfast catering', invoice_number: 'CC-2026-037' });
add(C, 'expense', 1180, day(-1), 'Rösterei Blau', 'Goods & materials', { status: 'open', due_date: day(13), invoice_number: 'RB-2026-112', net_amount: 991.6, vat_amount: 188.4, vat_rate: 19 });
must(await db.from('transactions').insert(tx, { defaultToNull: false }), 'transactions');

must(await db.from('budgets').insert([
  { workspace_id: P.id, category_id: cat(P, 'finance', 'Groceries'), amount: 400, period: 'monthly' },
  { workspace_id: P.id, category_id: cat(P, 'finance', 'Leisure'), amount: 200, period: 'monthly' },
  { workspace_id: C.id, category_id: cat(C, 'finance', 'Goods & materials'), amount: 2000, period: 'monthly' },
]), 'budgets');

// ── contracts ───────────────────────────────────────────────────────
must(await db.from('contracts').insert([
  { workspace_id: P.id, partner: 'Telekom', title: 'Mobile plan MagentaMobil M', category_id: cat(P, 'contract', 'Telecom & internet'), start_date: '2025-01-15', initial_term_months: 24, auto_renew: true, renewal_term_months: 12, notice_period_value: 1, notice_period_unit: 'months', billing_frequency: 'monthly', amount: 39.99, remind_days_before: 30, contract_number: 'MM-4471-0923' },
  { workspace_id: P.id, partner: 'Netflix', title: 'Standard plan', is_subscription: true, category_id: cat(P, 'contract', 'Software'), start_date: '2023-03-20', auto_renew: true, renewal_term_months: 1, notice_anytime: true, notice_period_value: 0, billing_frequency: 'monthly', amount: 13.99, remind_days_before: 7 },
  { workspace_id: P.id, partner: 'HUK-Coburg', title: 'Car insurance', category_id: cat(P, 'contract', 'Insurance'), start_date: '2024-01-01', initial_term_months: 12, auto_renew: true, renewal_term_months: 12, notice_period_value: 1, notice_period_unit: 'months', billing_frequency: 'yearly', amount: 486, remind_days_before: 45 },
  { workspace_id: C.id, partner: 'Immobilien Krause', title: 'Café premises lease', category_id: cat(C, 'contract', 'Lease'), start_date: '2023-06-01', initial_term_months: 60, auto_renew: false, renewal_term_months: 12, notice_period_value: 6, notice_period_unit: 'months', billing_frequency: 'monthly', amount: 2200, remind_days_before: 90 },
  { workspace_id: C.id, partner: 'Kassensystem Pro', title: 'POS software', is_subscription: true, category_id: cat(C, 'contract', 'Software'), start_date: '2025-04-01', initial_term_months: 12, auto_renew: true, renewal_term_months: 12, notice_period_value: 3, notice_period_unit: 'months', billing_frequency: 'monthly', amount: 49, remind_days_before: 30 },
], { defaultToNull: false }), 'contracts');

// ── tasks & projects ────────────────────────────────────────────────
const xmas = must(await db.from('projects').insert({ workspace_id: C.id, name: 'Christmas season', color: 'rose', due_date: day(20) }).select().single(), 'project');
must(await db.from('tasks').insert([
  { workspace_id: P.id, title: 'Send tax documents to advisor', priority: 'high', due_at: at(-1, 9), due_all_day: true, category_id: cat(P, 'task', 'Admin') },
  { workspace_id: P.id, title: 'Renew passport', priority: 'medium', due_at: at(6, 9), due_all_day: true, notes: 'Book appointment at the Bürgeramt online.', checklist: [{ id: 'a', text: 'Biometric photo', done: true }, { id: 'b', text: 'Book appointment', done: false }, { id: 'c', text: 'Pay fee', done: false }] },
  { workspace_id: P.id, title: 'Buy birthday present for Mum', priority: 'medium', due_at: at(5, 9), due_all_day: true, category_id: cat(P, 'task', 'Errands') },
  { workspace_id: C.id, title: 'Order coffee beans for December', priority: 'urgent', due_at: at(0, 11), due_all_day: false, status: 'in_progress' },
  { workspace_id: C.id, title: 'Design Christmas menu', priority: 'high', due_at: at(3, 9), due_all_day: true, project_id: xmas.id, status: 'in_progress', position: 1 },
  { workspace_id: C.id, title: 'Hire weekend staff for December', priority: 'high', due_at: at(4, 9), due_all_day: true, project_id: xmas.id, position: 2 },
  { workspace_id: C.id, title: 'Decorate the café', priority: 'low', due_at: at(7, 9), due_all_day: true, project_id: xmas.id, position: 3 },
  { workspace_id: C.id, title: 'Clean espresso machine', priority: 'medium', due_at: at(1, 18), due_all_day: false, recurrence: 'FREQ=WEEKLY', status: 'todo' },
  { workspace_id: C.id, title: 'Update opening hours on Google', priority: 'low', status: 'waiting' },
], { defaultToNull: false }), 'tasks');

// ── events ──────────────────────────────────────────────────────────
must(await db.from('events').insert([
  { workspace_id: P.id, kind: 'appointment', title: 'Dentist check-up', start_at: at(2, 15), end_at: at(2, 16), category_id: cat(P, 'event', 'Health'), location: 'Dr. Brandt, Hauptstr. 12', remind_minutes_before: 60 },
  { workspace_id: P.id, kind: 'birthday', title: "Mum's birthday", start_at: at(8, 0), all_day: true, recurrence: 'FREQ=YEARLY', category_id: cat(P, 'event', 'Family') },
  { workspace_id: C.id, kind: 'meeting', title: 'Supplier tasting – Rösterei Blau', start_at: at(1, 10), end_at: at(1, 11, 30), category_id: cat(C, 'event', 'Work') },
  { workspace_id: C.id, kind: 'meeting', title: 'Team meeting', start_at: at(4, 8), end_at: at(4, 9), recurrence: 'FREQ=WEEKLY;BYDAY=' + ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'][new Date(at(4, 8)).getDay()] },
], { defaultToNull: false }), 'events');

console.log(`Demo account ready: ${EMAIL} (password in .demo-credentials.json), ${tx.length} transactions.`);
