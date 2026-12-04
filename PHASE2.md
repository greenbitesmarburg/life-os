# Life OS — Phase 2: Intelligent Automation

Status: **increments 1–2 shipped** (financial intelligence; net worth, goals and activity log). Each later increment ships as one migration plus one
feature flag, without touching working MVP flows. This file is the change log for Phase 2.

## 1. MVP audit (4 Dec 2026)

**Already in place and reused by Phase 2:**

- **Workspaces:** personal, business and custom, with RLS (`is_member`, `can_write`) on every table and a private storage bucket.
- **Finance:** income, expenses, transfers, payables and receivables, budgets, recurring payments, CSV bank import with duplicate hashes, VAT fields, duplicate detection, and receipt matching to open bills (added 4 Dec).
- **Documents:** local OCR (Tesseract and the pdf.js text layer), rule-based extraction, optional Gemini analysis (consent-gated), Postgres full-text search, and links to records.
- **Smart inbox:** text, photo or file → suggestion → one-click record.
- **Tasks, calendar, contracts and notifications:** daily cron and in-app, browser and e-mail preferences.
- **GDPR:** export, account deletion and an AI consent switch.

**Gaps and risks found:**

| Finding | Impact | Plan |
|---|---|---|
| List views loaded at most 1000 rows per query (Supabase API limit) even when the code asked for 5000. | Users with more than 1000 transactions in 24 months saw truncated lists and totals. | **Fixed in increment 2:** `useRows({ paged: true })` pages through results (up to 50k) for finance, tasks and goal contributions. |
| The AI layer is Gemini-only, with no caching, usage counter or rate limit. | Free-tier quota can run out silently. | Increment 3: provider-independent AI layer. |
| No audit log of user and automation actions. | Required for automations and sensitive actions. | **Fixed in increment 2:** append-only `audit_log`, shown under Settings → Activity. |
| No pgvector. | Semantic search and document Q&A not possible. | Increment 5 (Supabase supports `vector`). |
| No external integrations (Google, Microsoft). | Mail and calendar sync not possible. | Increments 6–7. These need OAuth apps you create (see below). |

## 2. Increments

| # | Increment | Migration | Flag | Needs from you |
|---|---|---|---|---|
| **1** | **Financial intelligence**: 30/60/90-day cash-flow forecast, recurring and subscription detection, price-increase and overlap hints, spending anomalies, budget alerts, health score per workspace, German VAT overview, accountant CSV export | none | `financeInsights` | — |
| **2** | **Net worth and goals**: assets, liabilities, net-worth history, debt payoff dates, savings goals, emergency fund, activity log, paged lists | `20261204000005_wealth_goals_audit` | `netWorth`, `goals`, `activityLog` | **run the SQL once** |
| 3 | AI layer and assistant: provider-independent layer (Gemini, Groq or OpenRouter free tiers, optional Ollama) with caching, rate limits and usage meter; global command bar; create records from text or voice with confirmation; daily, weekly and monthly briefings in German and English | `006_ai_usage` | `assistant` | optional extra free API keys |
| 4 | Life and goal management: goals, milestones, habits, routines, contacts and birthdays, warranties and maintenance, time-blocking and focus sessions | `007_life` | `life` | run the SQL |
| 5 | Document intelligence: pgvector embeddings, semantic search, Q&A with source excerpts, plain-language letter explanations, contract comparison, versioning, batch OCR | `008_vectors` | `docAI` | run the SQL |
| 6 | Automations: trigger → condition → action builder, run log with retries and dedupe, n8n webhooks, drafts for payment reminders and cancellation letters | `009_automations` | `automations` | optional self-hosted n8n |
| 7 | Integrations: Gmail and Google Calendar (two-way), Outlook via Microsoft Graph, attachment import, conflict detection and slot suggestions | `010_integrations` | `integrations` | Google Cloud OAuth client and Microsoft Entra app registration |
| 8 | Business: CRM (contacts, customers, suppliers), sales pipeline, KPIs and targets, consolidated reports, granular roles | `011_business` | `business` | run the SQL |
| 9 | Experience and security: installable PWA with offline capture, customisable dashboard, morning and evening review, optional MFA, backup export schedule | `012_experience` | `pwa` | enable MFA in Supabase Auth |

## 3. Rules every increment follows

- **No rebuilds:** existing tables, routes and flows stay. New features are new tables, columns and routes.
- **Schema changes:** each one is a numbered migration in `supabase/migrations/` and is appended to `supabase/setup.sql`. Hosted projects only need to run the new file in the SQL Editor.
- **Feature flags:** each feature has an entry in `src/lib/features.ts`. Turn it off with `NEXT_PUBLIC_DISABLED_FEATURES=flag1,flag2` in Vercel.
- **Security:** RLS on every new table, using the same `is_member`/`can_write` helpers. Sensitive and external actions need explicit confirmation, and AI needs prior consent.
- **Cost:**
  - Free-first.
  - Every AI call goes through one layer that caches, rate-limits and records usage.
  - Free tiers are treated as limited, and the app keeps working with rules when AI is off or out of quota.
- **Tests:** domain logic lives in pure functions in `src/lib/domain/*` with unit tests, and `npm test` must pass before each push.

## 4. Increment 1 — what changed

**New files:**

- `src/lib/domain/insights.ts`: pure functions for `forecast`, `detectRecurring`, `subscriptionFlags`, `anomalies`, `vatSummary`, `financialHealth` and `accountantRows`.
- `src/lib/domain/insights.test.ts`: 8 tests.
- `src/components/finance/insights.tsx`: the **Finance → Insights** tab.
- `src/lib/features.ts`: feature flags. Also added `NEXT_PUBLIC_DISABLED_FEATURES` to `.env.example`.
- `ForecastChart` in `src/components/charts.tsx`.

**How the features work:**

- **Forecast:**
  - Starts from the exact balance: opening balances plus all paid transactions, paged.
  - Adds open bills and receivables (overdue ones count today) and unbooked instances of active recurring payments.
  - Shows the lowest point and warns before the balance goes negative.
  - Day-to-day spending is not guessed.
- **Subscriptions:**
  - Finds payments to the same payee at a regular interval (weekly to yearly) with a stable amount that aren't tracked yet.
  - **Track** turns one into a recurring payment and links its past payments.
  - Flags price increases and several subscriptions in one category as review prompts. It never decides that a subscription is unnecessary.
- **Anomalies:**
  - A category this month more than 150 % of its 6-month average and at least 50 € above it.
  - A payment more than 2.5 times the payee's usual amount.
  - The same payee and amount twice within 3 days.
- **Health score (0–100):**
  - Savings rate or profit margin 35 %, runway or emergency buffer 30 %, overdue bills 20 %, budgets 15 %.
  - Every metric shows how it's calculated.
- **VAT:**
  - Monthly or quarterly output VAT (Umsatzsteuer) against input VAT (Vorsteuer) from recorded values, and flags expenses without VAT data.
  - Clearly labelled as an overview, not tax advice.
  - The accountant export is a semicolon CSV with German decimals and headers, including a "receipt attached" column.

## 5. Increment 2 — what changed

**Database** (`supabase/migrations/20261204000005_wealth_goals_audit.sql`, also appended to `setup.sql`):

- `balance_items`: assets and liabilities, with a category, value, interest and monthly payment.
- `net_worth_snapshots`: one row per workspace per month, written when the Wealth tab is opened.
- `savings_goals`: goals and at most one emergency fund per workspace. A goal can follow a linked account balance.
- `goal_contributions`: deposits and withdrawals. A guard trigger makes sure the goal belongs to the same workspace.
- `audit_log`: append-only, written by triggers.
  - Covers 10 tables: transactions, recurring payments, contracts, documents, budgets, accounts, balance items, goals, deposits and members.
  - Stores who, what, when and which fields changed, but not the values (data minimisation).
  - Users can read it but can't write or delete it.
  - It's removed together with its workspace.
- Row-level security on every new table, using the same `is_member` and `can_write` helpers.

**Tested** against Postgres (PGlite) with stand-ins for Supabase auth and storage. 21 checks pass, both for the migration on top of 001–004 and for the combined `setup.sql`:

- sign-up still works;
- the activity log records inserts and updates (with the changed fields) and skips updates that change nothing;
- one emergency fund per workspace;
- other users can't read or write your rows, your activity log, or goals and accounts across workspaces;
- users can't write to or delete from the activity log;
- deleting a workspace or an account cascades without leaving orphaned activity entries.

**App:**

- `src/lib/domain/wealth.ts` (6 tests):
  - net worth, where overdrawn accounts count as debt;
  - debt payoff with the annuity formula and total interest;
  - goal progress, pace, completion estimate and on-track status;
  - average monthly expenses.
- **Finance → Wealth & goals:**
  - net worth with history chart and breakdown;
  - assets (including automatic account balances) and liabilities with payoff dates;
  - emergency fund suggested from your average spending (6 months personal, 3 months business);
  - savings goals with progress rings and "Add money".
- **Settings → Activity:** grouped by day, filterable by area.
- **Paged loading:** `useRows({ paged: true })` for finance transactions, tasks and goal deposits. `useAllPaid()` gives exact balances across the whole history.
- **GDPR export** now includes the new tables, and skips them if migration 005 hasn't run.
- **Missing migration:** the new screens show a "run this SQL file" notice instead of an error.
