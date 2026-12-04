# Life OS — Phase 2: Intelligent Automation

Status: **increment 1 shipped** (Financial intelligence). Each later increment ships as one migration plus one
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
| List views load at most 1000 rows per query (Supabase API limit) even when the code asks for 5000. | Users with more than 1000 transactions in 24 months see truncated lists and totals. | Insights already pages through all rows for balances. Move the lists to paging or server-side aggregates in increment 2. |
| The AI layer is Gemini-only, with no caching, usage counter or rate limit. | Free-tier quota can run out silently. | Increment 3: provider-independent AI layer. |
| No audit log of user and automation actions. | Required for automations and sensitive actions. | Increment 2: `audit_log` table, append-only. |
| No pgvector. | Semantic search and document Q&A not possible. | Increment 5 (Supabase supports `vector`). |
| No external integrations (Google, Microsoft). | Mail and calendar sync not possible. | Increments 6–7. These need OAuth apps you create (see below). |

## 2. Increments

| # | Increment | Migration | Flag | Needs from you |
|---|---|---|---|---|
| **1** | **Financial intelligence**: 30/60/90-day cash-flow forecast, recurring and subscription detection, price-increase and overlap hints, spending anomalies, budget alerts, health score per workspace, German VAT overview, accountant CSV export | none | `financeInsights` | — |
| 2 | Net worth and goals: assets, liabilities, savings goals, emergency fund; audit log; paged lists | `005_networth_goals_audit` | `netWorth`, `goals` | run the SQL |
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
