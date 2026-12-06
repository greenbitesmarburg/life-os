# Life OS — Phase 2: Intelligent Automation

Status: **all nine increments shipped** (financial intelligence; net worth, goals and activity log; AI layer and assistant; life and goal management; document intelligence; automations; integrations; business; experience and security). Each later increment ships as one migration plus one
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
| The AI layer is Gemini-only, with no caching, usage counter or rate limit. | Free-tier quota can run out silently. | **Fixed in increment 3:** provider-independent layer with fallback, cache, limits and usage meter. |
| No audit log of user and automation actions. | Required for automations and sensitive actions. | **Fixed in increment 2:** append-only `audit_log`, shown under Settings → Activity. |
| No pgvector. | Semantic search and document Q&A not possible. | Increment 5 (Supabase supports `vector`). |
| No external integrations (Google, Microsoft). | Mail and calendar sync not possible. | Increments 6–7. These need OAuth apps you create (see below). |

## 2. Increments

| # | Increment | Migration | Flag | Needs from you |
|---|---|---|---|---|
| **1** | **Financial intelligence**: 30/60/90-day cash-flow forecast, recurring and subscription detection, price-increase and overlap hints, spending anomalies, budget alerts, health score per workspace, German VAT overview, accountant CSV export | none | `financeInsights` | — |
| **2** | **Net worth and goals**: assets, liabilities, net-worth history, debt payoff dates, savings goals, emergency fund, activity log, paged lists | `20261204000005_wealth_goals_audit` | `netWorth`, `goals`, `activityLog` | **run the SQL once** |
| **3** | **AI layer and assistant**: provider-independent layer (Gemini, Groq or OpenRouter free tiers, optional Ollama) with caching, rate limits and usage meter; global command bar; create records from text or voice with confirmation; daily, weekly and monthly briefings in German and English | `20261205000006_ai_usage` | `assistant` | **run the SQL once**; optional extra free API keys |
| **4** | **Life and goal management**: goals, milestones, habits, routines, contacts and birthdays, warranties and maintenance, time-blocking and focus sessions | `20261206000007_life` | `life` | **run the SQL once** |
| **5** | **Document intelligence**: pgvector embeddings, semantic search, Q&A with source excerpts, plain-language letter explanations, contract comparison, versioning, batch OCR | `20261207000008_doc_intelligence` | `docAI` | **run the SQL once**; smart search uses the existing Gemini key or Ollama |
| **6** | **Automations**: trigger → condition → action builder, run log with retries and dedupe, n8n webhooks, drafts for payment reminders and cancellation letters | `20261208000009_automations` | `automations` | **run the SQL once**; optional self-hosted n8n |
| **7** | **Integrations**: Gmail and Google Calendar (two-way), Outlook via Microsoft Graph, attachment import, conflict detection and slot suggestions | `20261209000010_integrations` | `integrations` | **run the SQL once**; Google Cloud OAuth client and/or Microsoft Entra app registration (DEPLOY.md § 8) |
| **8** | **Business**: CRM (contacts, customers, suppliers), sales pipeline, KPIs and targets, consolidated reports, granular roles | `20261210000011_business` | `business` | **run the SQL once** |
| **9** | **Experience and security**: installable PWA with offline capture, customisable dashboard, morning and evening review, optional MFA, backup export schedule | `20261211000012_experience` | `pwa`, `reviews`, `mfa`, `backups` | **run the SQL once**; check that TOTP is enabled in Supabase Auth (DEPLOY.md § 9) |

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

## 6. Increment 3 — what changed

**Database** (`supabase/migrations/20261205000006_ai_usage.sql`, also appended to `setup.sql`):

- `ai_usage`: requests, failures, cache hits and tokens per user, day, provider and feature. Users read only their own rows; only the server writes, through `ai_track()` (service role only).
- `ai_cache`: AI responses keyed by a SHA-256 hash that includes the user id, so entries are never shared. Not readable through the API. Expired rows are deleted by the daily cron.
- `profiles.ai_assistant_consent_at`: a separate opt-in for the assistant, because it sends summaries of records rather than one document's text.

**Tested** with PGlite: 30 checks pass for 001–006 and for `setup.sql` alone. New checks: counters add up, users can't read others' usage, can't call `ai_track`, can't write usage or read the cache, can set only their own consent, and usage and cache are removed with the account.

**AI layer** (`src/lib/ai/`):

- Providers behind one interface: Gemini, Groq, OpenRouter (free models) and self-hosted Ollama, ordered by `AI_PROVIDERS`.
- Flow: cache → per-minute burst limit (12) → per-user daily limit → providers in order, skipping any over its daily budget → JSON parsing and zod validation → metering and caching. Invalid output or a quota error falls through to the next provider.
- Pure orchestration in `layer.ts` with 5 unit tests; existing invoice, document, translation and inbox features now use it and report the provider that answered.
- Settings → Privacy & AI shows today's usage, providers and budgets, and lets you withdraw assistant consent.

**Assistant** (flag `assistant`, header ✨ button or ⌘J, also in the ⌘K palette):

- Briefings computed in the browser from your records, in German or English, no AI needed:
  - morning (today, overdue tasks and bills, payments in the next 7 days, contract deadlines, scheduling conflicts, money watch-outs such as a forecast below zero or budgets over their limit);
  - evening (tomorrow, what you finished today);
  - weekly (last 7 days done and spent versus the week before, what's still open, the next 7 days);
  - monthly (last month's income, expenses, net and savings rate versus the month before, top categories, recurring costs, budgets, tasks).
- Questions answered from your records without AI: overdue items, agenda for today, tomorrow, this or next week, spending or income by period, category or payee, open bills, balance, contract deadlines, overlapping appointments.
- Other questions go to the AI only with both consents. The AI gets a compact, size-limited summary (no documents, notes or IBANs), must cite record ids, and ids not in your data are dropped. Low-confidence answers are flagged.
- Typed or spoken commands ("Dentist Friday 10:00; paid 45 € at REWE") become editable cards; nothing is saved until you confirm each one.
- Voice uses the browser's speech recognition, with a one-time notice that Chrome and Edge process audio on the vendor's servers.
- `src/lib/domain/assistant.ts` with 14 tests.

## 7. Increment 4 — what changed

**Database** (`supabase/migrations/20261206000007_life.sql`, also appended to `setup.sql`):

- `life_goals` and `goal_milestones`: goals by life area with a why, target date and status; ordered milestones with due dates.
- `habits` and `habit_logs`: habits on chosen weekdays or X times a week, by time of day; a routine is a habit with ordered steps. One tick per habit per day.
- `contacts`: relation, e-mail, phone, birthday without a mandatory year, "stay in touch every …" and last contact.
- `owned_items`: purchase, price, seller, serial number, warranty end, linked receipt document, service interval and last service.
- `focus_sessions`: personal — members can see them, but only the owner can write them.
- `events`: new kind `focus` and a nullable `task_id`, so a time block can point at its task. Deleting the task keeps the block and the focus history.
- A guard trigger keeps every link (goal, habit, task, document) inside the same workspace. Row-level security uses the usual helpers. Goals, people and things are written to the activity log; habit ticks are not, to avoid noise.

**Tested** with PGlite: 58 checks pass for 001–007 and for `setup.sql` alone. New checks:

- inserts work;
- weekday and birthday values are validated;
- one tick per day;
- other users can't read any of the seven tables;
- no links across workspaces (habit ticks, focus sessions, time blocks, milestones);
- nobody can create focus sessions for someone else;
- deleting a task, goal or account cleans up correctly.

**App:**

- `src/lib/domain/life.ts` (12 tests):
  - habit streaks for weekday and weekly habits, where today doesn't break a streak until the day is over;
  - next birthday, age and the 29 February rule; stay-in-touch list;
  - warranty state, the 2-year statutory warranty suggestion and the next service date;
  - goal progress and on-track status;
  - focus minutes;
  - free slots between appointments for time blocks;
  - reminders.
- **Life** page (flag `life`, in the main navigation):
  - **Habits & routines:** today by time of day, tick or untick, 7-day history (past days can be ticked), streaks, 30-day rate. Routine steps can be checked one by one, and the routine counts as done when all are.
  - **Goals:** progress rings, milestones you can tick, behind-plan and overdue hints, linked habits.
  - **People:** upcoming birthdays, the stay-in-touch list with a "Done" button, search, mail and call links.
  - **Things:** warranty and service badges, "needs attention" filter, "service done", receipt links.
  - **Focus:** 25, 50 or 90 minute timer that keeps running across reloads, with a tab-title countdown and a browser notification at the end; focus time today, this week and last week, and per task; time blocks with suggested free slots and a list of planned blocks.
- **Reminders** (in-app, browser and e-mail digest, through the existing daily job):
  - birthdays 7 days before, the day before and on the day;
  - warranty ending within 30 days;
  - service due within 7 days or overdue;
  - milestones due within 3 days or overdue.
  - Skipped silently until the migration has run.
- **Assistant:**
  - morning and evening briefings show habits for today, with streaks and what's still open in the evening;
  - birthdays, warranties and service in a "People & things" section;
  - "Who has a birthday soon?" is answered without AI.
  - Life data is **not** added to the AI context, so the existing assistant consent still covers exactly what it describes.
- **GDPR export** includes the new tables. Also fixed: the export ordered `ai_usage` by a non-existent `id` column, which would have broken the whole export once migration 006 was run.


## 8. Increment 5 — what changed

**Database** (`supabase/migrations/20261207000008_doc_intelligence.sql`, also appended to `setup.sql`):

- Enables `vector` (pgvector) in the `extensions` schema.
- `document_chunks`: the recognised text of each document, split into passages of about 1,200 characters on paragraph boundaries with a little overlap. A trigger rebuilds them whenever the text, title or workspace changes, and the migration fills them for existing documents. Each passage has a keyword index and an optional 768-dimension vector with the name of the model that made it.
- Users can read passages of their workspaces and fill in only the vector columns where they can edit; they can't create passages or change their text.
- `match_document_chunks(...)`: one search function that runs as the caller, so row-level security applies. It ranks by keywords (strict, or "any word, word starts" for questions) and, when a query vector is given, by meaning, and merges both with reciprocal rank fusion. Vectors from different models are never compared.
- `documents`: `replaces_id`, `superseded_by` (set automatically), `version` and `explanation`. A guard keeps versions inside one workspace.
- `profiles.ai_search_consent_at`: a separate opt-in for smart search, because it sends the text of all documents rather than one at a time.

**Tested** with PGlite: 77 checks pass for 001–008 and for `setup.sql` alone. New checks: automatic passages on insert and on text change, keyword and question search, isolation between users, users can't insert or edit passages but can set vectors, search by meaning and model separation, versions across workspaces refused, `superseded_by` set and cleared, passages deleted with their document, consent column writable. (PGlite's WebAssembly build crashes in HNSW index scans, so the tests drop that index; real Postgres is unaffected.)

**App:**

- `src/lib/domain/doc-intel.ts` (15 tests): search words and stop-words, question detection, excerpts and highlighting, line diff, key contract facts (monthly or yearly price, notice period, minimum term, automatic renewal, dates) and their comparison, and plain-language explanations from rules in German or English.
- `src/lib/ai/embed.ts`: embeddings from Gemini (`gemini-embedding-001`, 768 dimensions) or Ollama (`nomic-embed-text`). They have their own per-user daily budget and are metered separately, so they don't use up the chat limits.
- APIs:
  - `/api/documents/search`: hybrid search, which falls back to keywords if the embedding call fails.
  - `/api/documents/ask`: always returns the relevant passages. With AI on, it also returns a short answer that may cite only those passages; cited ids are checked on the server.
  - `/api/documents/embed`: builds missing vectors in batches, with a status endpoint.
  - `/api/ai`: new modes `explain` and `compare`, which fall back to the rules when AI is off or fails.
- **Documents** page (flag `docAI`, shown once the migration has run):
  - "Found inside documents" under the list, with highlighted excerpts;
  - **Ask** your documents;
  - **Read text**: batch OCR on the device for all PDFs and images without text;
  - older versions hidden by default, with a toggle to show them.
- **Document detail:**
  - "In plain words" explanation in English or German, with task buttons for the actions it lists;
  - versions list and "Upload new version", which reads the text and copies the title, type, folder and tags;
  - "What changed": key facts side by side, an optional AI summary with better/worse marks, and the changed lines;
  - compare with any other document;
  - **Ask** this document.
- **Settings → Privacy & AI:** turn smart search on or off. Turning it on explains what is sent and starts indexing; turning it off deletes the vectors. New and changed documents are indexed in the background while the Documents page is open.
- **GDPR export** includes versions and explanations. Passages and vectors are left out, because they are derived from the document text that is already exported.

## 9. Increment 6 — what changed

**Database** (`supabase/migrations/20261208000009_automations.sql`, also appended to `setup.sql`):

- `automations`: one rule per row, with a trigger and its parameters, up to 10 conditions and 1–5 actions (JSON, checked on save). It also holds the SHA-256 of an incoming-webhook token (the token itself is never stored) and an HMAC secret for outgoing webhooks. Users can edit the rule fields only; `last_run_at` is written by the server.
- `automation_runs`: the run log. A unique `(automation_id, dedupe_key)` means a rule acts at most once per bill, contract deadline, task, document or schedule period. It records status (success, partial, failed, retry), attempts, the next retry time and the outcome of each action. Only the server can write it; members can read it.
- `drafts`: payment reminders, cancellation letters and free letters, linked to a payment, contract or rule, with a status (draft, sent, archived). They are de-duplicated per workspace, so a rule never writes the same letter twice.
- A guard keeps every link inside the workspace. Rules and drafts are written to the activity log.

**Tested** with PGlite: 96 checks pass for 001–009 and for `setup.sql` alone. New checks:

- rule validation (unknown trigger, action count, token format);
- isolation between users;
- users can't fake `last_run_at` or write to the run log;
- dedupe of runs and drafts;
- no links across workspaces;
- the activity log;
- deleting a rule removes its runs but keeps its drafts.

**Engine:**

- `src/lib/domain/automation.ts` (16 tests): pure trigger matching.
  - Triggers: bill due in N days, bill N days overdue, customer invoice N days late, cancellation deadline within N days (uses the existing contract schedule), task N days overdue, new document (optionally by type), daily/weekly/monthly schedule, webhook.
  - Conditions on amount, payee, title, category, priority and document type; a condition on a missing field fails safe.
  - `{{placeholders}}` templates, plain-language rule descriptions and validation.
  - The outgoing webhook URL check: https only, with no localhost, private networks, link-local or metadata addresses.
  - Retry back-off: 15 min, then 1 h, at most 3 attempts.
  - German and English letters: payment reminder in three stages (reminder, first notice, final reminder with a reference to legal steps and default interest), and a cancellation with "fristgerecht zum …, hilfsweise zum nächstmöglichen Zeitpunkt", a request for written confirmation and an objection to retention calls.
- `src/lib/server/automations.ts`: runs rules with the service-role client, always limited to the rules' workspaces.
  - It claims each event in the run log before acting; if two runs overlap, only one acts.
  - Actions: notify every workspace member, create a task, write a letter draft, or POST to a webhook. Webhook calls are signed (`X-LifeOS-Signature: sha256=…`), carry an `Idempotency-Key`, don't follow redirects, time out after 10 s and send event fields only.
  - Failed actions are retried later. A retry repeats only the failed steps, so no duplicate tasks or notifications.
- The daily cron job runs all rules and due retries.
- `/api/automations/run`:
  - a dry run as the user ("Test — what would happen now?"), which changes nothing;
  - "Run now", limited to workspaces the user can edit and rate-limited.
- `/api/automations/hook/[token]`: the incoming webhook for n8n.
  - Bypasses the login middleware; the token is the credential, looked up by hash.
  - 32 KB body limit, rate-limited.
  - Takes only known fields (id, title, amount, currency, counterparty, date, link, text); `id` de-duplicates.

**App** (flag `automations`, **Automations** in the navigation):

- **Rules:**
  - eight ready-made ideas: bill reminders, chasing unpaid invoices, final reminder, cancel in time, overdue tasks, weekly money check, new invoices to n8n, tasks from n8n;
  - a three-step editor (When → Only if → Then) that offers only the actions that fit the trigger;
  - a live test with "would run" or "already done" per event;
  - pause and resume, "Run now", and delete;
  - for webhooks: the private URL is shown once and can be replaced; the signing secret can be shown and copied.
- **Run log:** status filter, the outcome of each action, retry attempt and next try, and a link to the record.
- **Drafts:**
  - letters to check, sent ones and archived ones;
  - an editor that highlights `[placeholders]` still to fill in;
  - copy, `.txt` download, print or save as PDF, archive, delete;
  - "Mark as sent", which can also set the contract to "cancellation sent" so its deadline reminders stop;
  - "New letter" by hand, from an unpaid invoice or an active contract.
- **GDPR export** includes rules (without webhook secrets), the run log and drafts. The privacy notice describes what webhooks send.

## 10. Increment 7 — what changed

**Database** (`supabase/migrations/20261209000010_integrations.sql`, also appended to `setup.sql`):

- `integrations`: one connected account per user and provider (`google`, `microsoft`), the granted features (`calendar`, `mail`) and scopes, the target workspace, settings (calendar, two-way, add new appointments, mail import and filter, time zone), status and last error. Owner-only read; users can't read `sync_state` (column grants) and can't write at all — every change goes through the API, which checks ownership and workspace rights.
- `integration_secrets`: access and refresh tokens, encrypted by the app with AES-256-GCM (`INTEGRATIONS_ENCRYPTION_KEY`). No access for `anon` / `authenticated`.
- `events` gains `integration_id`, `external_id`, `external_etag`, `external_updated_at`, `synced_at`, `sync_dirty`, unique per connection and external id. A trigger stops signed-in users from setting or moving those link columns (so nobody can push events into someone else's calendar) and marks an imported event for pushing when its title, notes, place, times or repeat rule change.
- `integration_outbox`: deletions of imported events by users, queued for the provider. No foreign key, so it never blocks deleting a workspace or connection; server-side deletions aren't queued.
- `mail_imports`: one row per attachment (`imported`, `duplicate`, `skipped`, `failed`), unique per message and attachment; owner-only read.
- Connections are not in the activity log on purpose: that log is visible to every workspace member, a connection is personal.

**Tested** with PGlite: 121 checks for 001–010; `setup.sql` alone passes all but the two vector-search checks, which hit a known PGlite wasm crash that happens without 010 too. The 25 new checks cover: users can't create, change or delete connections directly; owner-only read; sync state and tokens unreadable; link columns can't be set or changed by users, including linking to another user's connection; edits mark for push, local-only fields don't; deletions are queued only for user deletes; outbox unreadable; mail log dedupe and isolation; removing a connection keeps imported events as local ones and deletes tokens and log; deleting a workspace still works with queued deletions.

**Engine:**

- `src/lib/domain/integrations.ts` (15 tests): least-privilege scopes per feature and granted-feature detection; time-zone conversion without libraries; Google and Graph event mapping both ways (exclusive vs. inclusive all-day end dates, all-day midnights shifted to UTC, RRULE kept and EXDATE dropped, cancelled and changed occurrences, HTML descriptions); "later change wins"; which attachments are importable (PDF and images, ≤ 10 MB, no tiny logos); mail word filter; overlap detection and free-time suggestions.
- `src/lib/server/integrations/providers.ts`: Google Calendar v3, Gmail v1 and Microsoft Graph v1.0 with plain `fetch` and 15 s timeouts. Google: `timeMin` (60 days back) for the first listing, then `updatedMin` with deletions; client-chosen event ids make creating an event idempotent. Microsoft: `calendarView/delta` for 30 days back to a year ahead, renewed monthly; `transactionId` for idempotent creation; delta links must point to Graph.
- `src/lib/server/integrations/sync.ts`: one locked run per connection; refreshes tokens (Microsoft rotates them); pulls, resolves conflicts, pushes queued deletions, edits and (optionally) new appointments; imports mail attachments into storage + `documents` (duplicates by SHA-256); everything bounded per run and by a deadline, so it fits the function time limit and continues next time. Revoked or expired access sets the connection to "reconnect needed".
- OAuth: `/api/integrations/[provider]/connect` (state + PKCE in a 10-minute httpOnly cookie bound to the user and workspace) and `/callback` (state check, code exchange, granted scopes, account e-mail, encrypted tokens). `/api/integrations/connection/[id]` (PATCH settings, DELETE = revoke + optional removal of imported appointments), `/calendars` (picker), `/api/integrations/sync` (Sync now / throttled auto-sync), `/api/integrations/status` (which providers are configured).
- The daily cron job syncs all connections with the time left; account deletion revokes Google access first.

**App** (flag `integrations`):

- **Settings → Integrations:** connect Google or Microsoft with a choice of Calendar and/or Mail and the target workspace; per connection: status, last sync and errors, Sync now, Reconnect, target workspace, calendar picker (switching removes the old calendar's imported appointments after confirmation), send changes back, add new appointments, mail import on/off, word filter, the last imported attachments with links, Disconnect (keep or remove imported appointments).
- **Calendar:** a sync bar with connected accounts, last sync, problems and Sync now; auto-sync on open at most every 10 minutes.
- **Appointment form:** an overlap warning with other appointments and timed tasks, and "Suggest a free time" with slots of the same length on that day and the next six (8:00–20:00, quarter hours, spread out); imported appointments say they sync back.
- **GDPR export** includes connections (without tokens or sync state) and the mail import log. The privacy notice describes calendar and mail access, including the Google API limited-use statement.

**Known limits:** Google changes to a single occurrence of a series and Outlook series as a whole are not synced; removing a repeat rule in Life OS doesn't remove it in Google; Outlook doesn't get series created in Life OS; Microsoft tokens are not revoked automatically (users remove the app at myapps.microsoft.com); Vercel Hobby runs cron once a day, so sync otherwise happens when the calendar is opened or with Sync now.

## 11. Increment 8 — what changed

**Database** (`supabase/migrations/20261210000011_business.sql`, also appended to `setup.sql`):

- `contacts`: relation `lead` added; new columns `company`, `vat_id`, `address`, `website`, `customer_number`, `payment_terms_days`, `tags`. Existing contacts keep working unchanged.
- `transactions.contact_id`: optional link from a payment to a customer or supplier (must be in the same workspace).
- `deals`: title, contact, value and currency, stage (`lead` → `qualified` → `proposal` → `negotiation` → `won` / `lost`), probability (or the stage default), expected close, owner, source, lost reason, notes. `closed_at` is set and cleared by a trigger when a deal is won, lost or reopened.
- `crm_activities`: calls, e-mails, meetings, notes, offers and orders for a contact and/or a deal, optionally with a follow-up task.
- `kpi_targets`: one target per workspace, metric (revenue, expenses, profit, margin, new customers, deals won, won value, pipeline value, win rate) and period (month, quarter, year).
- Links between contacts, deals, activities, tasks and payments are checked to stay inside one workspace. Deals and targets are in the activity log.
- **Granular roles:** `workspace_members.access` holds optional per-area limits (`finance`, `documents`, `contracts`, `planning`, `crm`, `automations` → `none`, `read`, `write`). They are enforced by *restrictive* RLS policies on 22 tables plus document links, the activity log and stored document files, so they can only take rights away — never add any. Owners are never limited; editors and viewers without limits behave exactly as before. Server jobs (notifications, automations, integrations) apply the same limits.
- The owner's membership can't be changed or removed; members can leave a workspace themselves.
- `workspace_invites`: invitation links for business and custom workspaces (never the personal one). Only the SHA-256 of the link token is stored; a link works once, for the invited e-mail address, for 14 days. `accept_invite(token)` adds the member; `workspace_people(ws)` shows co-members' names and e-mails to members only.

**Tested** with PGlite: 160 checks for 001–011 (39 new: invitations — creation rights, personal workspaces, hash-only, wrong e-mail, expiry, reuse; people list; area limits for read and write on finance, documents, planning, CRM and the activity log; owner guard; leaving; CRM and deal rules; target uniqueness; deletions with links).

**Engine:** `src/lib/domain/business.ts` (10 tests): pipeline totals and weighting, deals needing attention (past the expected close or 14 days without activity), period maths, KPIs on a cash basis with pace-aware target progress, monthly P&L per workspace, receivables/payables aging, totals per customer and supplier (by link or by name), CSV, role presets and access normalisation. `src/lib/server/access.ts` applies the limits in server jobs.

**App** (flag `business`, new **Business** page in the navigation):

- **KPIs & targets:** month, quarter or year for one workspace; every metric against the previous period and its target, with "ahead / on track / behind" based on how much of the period has passed.
- **Pipeline:** kanban by stage (drag cards or use the stage menu), won and lost lists, weighted totals, a "needs attention" list, deal details with an activity log and follow-up tasks.
- **Customers & suppliers:** search and filter, paid / open / overdue per contact, their deals, payments and activity, linking matching payments in one click.
- **Reports:** for all workspaces in the switcher — monthly P&L per workspace and in total, open items by age, top customers and suppliers, the pipeline by stage; CSV downloads and Print / PDF. Each currency is reported separately.
- **Settings → Workspaces → People & roles** (people icon on business and custom workspaces): members with their role, change role (Editor, Viewer, Accountant / tax advisor, Sales, Assistant or custom per area), remove members, leave; invitation links with role and open/expired invitations. `/invite/<token>` accepts a link after signing in.
- **GDPR export** includes deals, CRM activities, targets and invitations (without the link hash). The privacy notice explains what co-members can see.

## 12. Increment 9 — what changed

**Database** (`supabase/migrations/20261211000012_experience.sql`, also appended to `setup.sql`):

- `daily_reviews`: one morning and one evening review per user and day — up to three priority tasks, intention, mood and energy (1–5), what went well, what to change, notes. Private to the user (not workspace data).
- `profiles` gains `backup_frequency` (`off`, `weekly`, `monthly`), `backup_keep` (1–24) and `last_backup_at`. A private storage bucket `backups` where each user can only read, add and delete files in their own folder.
- **Two-step sign-in in the database:** `mfa_ok()` is true when the session is `aal2` or the user has no verified second factor. A restrictive policy `mfa required` is added to **every** table with RLS in `public` and to `storage.objects`, so a password-only session of a user with MFA sees and changes nothing. The co-member list (`workspace_people`) checks it too. Users without MFA are unaffected. New tables in later migrations need the same policy (re-running the loop at the end of this migration adds it).

**Tested** with PGlite: 185 checks for 001–012 (26 new: review ownership, uniqueness, limits and privacy; backup settings; bucket isolation; MFA — unverified factor ignored, aal1 sees no tasks, profile, files, reviews or co-members and cannot insert, aal2 works, users without MFA unaffected, every RLS table covered; deleting an account with reviews and MFA).

**Engine:** `src/lib/domain/experience.ts` (10 tests): review type by time of day, today's/overdue tasks by priority, suggested top three, moving to tomorrow (same time; all-day at local midnight), streaks, mood/energy trend, backup schedule, file names and pruning, offline capture text and retry order. `src/lib/server/export.ts` is the export shared by the GDPR download and backups. `/api/account/backup` stores a gzip of the export (without expiring file links) and keeps the newest N. The middleware refuses API calls from sessions that still need the second factor; account deletion also deletes backups.

**App:**

- **Installable app** (flag `pwa`): PNG and maskable icons, manifest with shortcuts (Capture, Daily review, Tasks), a service worker that caches only hashed build files, icons and `offline.html`. Pages and data are always fetched from the network. Offline, the app opens a capture page (text and photo) that stores captures in IndexedDB on the device; when the app is opened online they go to the inbox with a rules-based suggestion (no AI). An offline banner shows the state; Settings → Profile has “Install app”.
- **Customisable dashboard:** the existing widget picker gains **Daily review** and **Quick capture** (which queues offline).
- **Daily review** (flag `reviews`, new navigation item): morning — today's agenda, suggested top three, intention, energy; evening — tick off the priorities, move what's left to tomorrow (one by one or all), mood, energy, reflection, tomorrow's top three (tomorrow morning starts from them). Streak and a 14-day mood chart.
- **Two-step sign-in** (flag `mfa`, Settings → Privacy & data): authenticator app via QR code or key, backup devices, turning it off; after the password the app asks for the code before loading anything.
- **Backups** (flag `backups`, Settings → Privacy & data): weekly or monthly, keep 1–24, “Back up now”, list with download (60-second link) and delete; due backups run in the background when the app is opened.
- **GDPR export** includes daily reviews. The privacy notice covers offline captures, backups and two-step sign-in.
