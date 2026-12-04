# Life OS — personal & business command center (MVP)

One place for your life and your businesses: tasks, appointments, money, contracts, documents and reminders, separated into workspaces and combined in one view.

Mobile-first web app · Next.js 15 · Supabase (Postgres, Auth, Storage, Realtime, RLS) · no paid APIs required.

> **Deploying?** Follow [DEPLOY.md](DEPLOY.md): paste `supabase/setup.sql` into the Supabase SQL editor, import the repo into Vercel, add the environment variables. No Docker or local setup needed.

---

## Contents

1. [Features](#features)
2. [Architecture](#architecture)
3. [Local setup](#local-setup)
4. [Environment variables](#environment-variables)
5. [Deployment (Supabase + Vercel)](#deployment)
6. [Automation: cron, e-mail and n8n](#automation)
7. [AI assistant](#ai-assistant)
8. [Security & privacy](#security--privacy)
9. [Testing](#testing)
10. [Walkthrough video & demo data](#walkthrough-video--demo-data)
11. [Implementation checklist](#implementation-checklist)
12. [Phase 2 extension points](#phase-2-extension-points)

---

## Features

| Module | What it does |
|---|---|
| **Workspaces** | A personal workspace is created on sign-up. You can add unlimited business or custom workspaces, each with its own categories, accounts, budgets and documents. A switcher toggles between **All workspaces** (consolidated) and a single workspace. Workspaces can be archived or deleted. |
| **Dashboard** | Today's agenda, items needing attention (overdue tasks and payments, inbox), open tasks, this month's income, expenses and net, a cash-flow chart, budgets, upcoming contract deadlines and the next 7 days. Widgets can be shown, hidden and reordered (saved per user), with quick-add buttons. |
| **Tasks & projects** | Subtasks, checklists, notes, attachments, recurrence (RRULE), priority, deadline with time or all-day, category, status, project and progress. List view (grouped by due date, priority or project), Kanban board with drag-and-drop, and calendar view. |
| **Calendar** | Day, week, month, year and agenda views. Tasks, appointments, payables, receivables, recurring payments, contract cancellation deadlines and contract ends come from their source records, so nothing is copied. Supports recurring events and birthdays (yearly), drag to reschedule, filtering by type, and colouring by type or workspace. |
| **Contracts & subscriptions** | Records partner, dates, initial and renewal term, notice period (or "cancellable any time"), auto-renew, billing frequency and amount. The **cancellation deadline is calculated separately from the expiry date**. Includes monthly and yearly cost, a reminder lead time, status (active → cancellation planned → sent → cancelled), a one-click cancellation task, attachments, and optional automatic booking of payments. |
| **Finance** | Income, expenses, transfers, payables and receivables (open items), recurring vs. irregular transactions, budgets (monthly or yearly, per category or total), account balances, a cash-flow and budget-vs-actual report, CSV import (German bank formats, Latin-1, duplicate-safe) and CSV export. EUR by default. |
| **Invoice capture** | Take a photo or choose a PDF. OCR runs on the device (Tesseract.js, or the PDF text layer). Supplier, invoice number, dates, net, VAT and gross are extracted with confidence for each field and an arithmetic cross-check. **You review before saving.** Duplicates are flagged and blocked by the database. |
| **Document vault** | Drag-and-drop or camera upload, folders, tags, and full-text search across titles, tags and recognised text. Includes preview, OCR, rule-based or AI analysis (deadlines, payment obligations, suggested actions; summaries with AI only), German↔English translation (AI), and links to tasks, payments, contracts and appointments. Originals are never modified. |
| **Smart inbox** | Type, paste or snap anything. It suggests a record type, workspace (for example when the text mentions "Green Bite Kitchen"), category, date, time and amount, with a confidence score. Create the record with one click, or edit it first. |
| **Notifications** | In-app (bell and page), optional browser notifications and optional e-mail digests via n8n. Covers due tasks, payments, appointments, cancellation deadlines and overdue items, plus a daily agenda and weekly review. Lead times are configurable and duplicate reminders are impossible (dedupe key). |
| **Privacy** | Export all data as JSON (with 7-day links to the original files), delete the account (removes all rows and stored files), grant or withdraw AI consent, and a privacy notice at `/privacy`. |

UI includes:
- Sage, lavender, sky and warm-neutral palette with light and dark mode.
- Collapsible sidebar, mobile bottom navigation and a floating quick-add button.
- Command palette with global search (⌘K).
- Animated charts that respect `prefers-reduced-motion`.

---

## Architecture

```
src/
  app/
    (app)/            authenticated pages: dashboard, inbox, tasks, calendar, finance, contracts, documents, notifications, settings
    api/ai            AI gateway (consent + key checks, zod validation, rule fallback)
    api/notifications/sync   idempotent reminder generation (called on load + every 10 min)
    api/cron/daily    daily job: books recurring payments, generates reminders, optional n8n digests
    api/account/export|delete  GDPR export / erasure
    login, auth/callback, privacy
  components/         ui primitives (Radix-based), shell, forms, feature components
  lib/
    domain/           pure, unit-tested business logic (contracts, recurrence, money, invoice parser, CSV, agenda, notifications, classifier)
    server/           server-only helpers (reminder sync, recurring booking)
    ai/gemini.ts      Gemini REST client + zod schemas
    data.tsx          AppProvider: session, workspaces, categories, accounts, selection, realtime
    supabase/         browser / server / admin clients
supabase/migrations/  schema, RLS, storage bucket + policies, grants
```

**Design rules**
- **Single source of truth.** The agenda and calendar are *derived* from tasks, events, transactions and contracts (`lib/domain/agenda.ts`); nothing is stored twice. A contract's cancellation deadline is computed (`lib/domain/contracts.ts`), not stored.
- **Workspace-scoped data.** Every record has a `workspace_id`. RLS checks membership through `is_member()` and `can_write()`. A trigger stops a record from referencing a category, account or project in another workspace.
- **Duplicate prevention in the database**, not only in the UI:
  - invoices: unique `(workspace, kind, counterparty, invoice_number)`
  - CSV imports: `import_hash`
  - recurring bookings: `(recurring_id, booking_date)`
  - documents: `(workspace, sha256)`
  - reminders: `(user, dedupe_key)`
- **Recurring payments are booked idempotently** (`lib/server/recurring.ts`), by the daily cron job and on app load. They can safely run twice.
- **AI is optional and isolated.** Each AI path has a rule-based fallback. AI output is validated with zod before it is used and is never saved without review.

---

## Local setup

Requirements: Node 20+, Docker (for the local Supabase stack), and the Supabase CLI (`npx supabase` works).

```bash
cd life-os
npm install            # also copies the PDF.js worker to /public
```

```bash
npx supabase start     # local Postgres/Auth/Storage on ports 55321–55324
```

`supabase start` prints the API URL, anon key and service-role key. Put them in `.env.local` (copy `.env.example`). Migrations in `supabase/migrations` are applied automatically on first start. To re-apply from scratch:

```bash
npx supabase db reset
```

```bash
npm run dev            # http://localhost:3300
```

Open http://localhost:3300/login and create an account. Local e-mails (magic links, confirmations) appear in Mailpit at http://localhost:55324.

The ports are deliberately non-default (`supabase/config.toml`: API 55321, DB 55322, Studio 55323, Mailpit 55324; app 3300) so Life OS can run next to other Supabase projects.

---

## Environment variables

| Variable | Required | Where | Purpose |
|---|---|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | yes | client + server | Supabase API URL |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | yes | client + server | anon / publishable key (RLS protects the data) |
| `SUPABASE_SERVICE_ROLE_KEY` | yes in prod | **server only** | daily cron job and account deletion |
| `NEXT_PUBLIC_SITE_URL` | yes | client + server | auth redirects, links in digests |
| `GEMINI_API_KEY` | no | **server only** | enables the AI assistant (Google AI Studio free tier) |
| `GEMINI_MODEL` | no | server | defaults to `gemini-2.5-flash` |
| `CRON_SECRET` | yes in prod | server | protects `/api/cron/daily` (Bearer token) |
| `N8N_WEBHOOK_URL` | no | server | receives e-mail digests for users who opted in |

Secrets are only read in route handlers and server modules (`server-only`). They never reach the browser bundle.

---

## Deployment

### 1. Supabase (hosted)

1. Create a project at supabase.com (the free tier is enough) and choose an EU region if you need GDPR data residency.
2. Apply the schema. Either:
   - **CLI:** run `npx supabase link --project-ref <ref>`, then `npx supabase db push`, or
   - **SQL editor:** run the four files in `supabase/migrations/` in order.

   This creates the tables, RLS policies, triggers, the private `documents` storage bucket (25 MB per file) with its policies, the grants and the Realtime publication.
3. In **Authentication → URL configuration**:
   - Set the *Site URL* to your production URL.
   - Add `https://<your-domain>/auth/callback` to the redirect URLs.
4. Optional: set up custom SMTP under **Authentication → SMTP** so magic-link and confirmation e-mails come from your domain. Supabase's built-in mailer is rate-limited.
5. Copy the project URL, anon key and service-role key from **Project settings → API**.

### 2. Vercel

1. Import the repository and set the root directory to `life-os`. The framework is detected as Next.js.
2. Add the environment variables from the table above (Production and Preview). Set `NEXT_PUBLIC_SITE_URL` to the production URL and `CRON_SECRET` to a long random string (for example `openssl rand -hex 32`).
3. Deploy. `vercel.json` registers the daily cron job (`/api/cron/daily` at 05:00 UTC). Vercel sends `Authorization: Bearer $CRON_SECRET` automatically.

### 3. After the first deploy

- Sign up, then check that a **Personal** workspace with default categories and an account appears.
- Run the cron job once by hand:

  ```bash
  curl -H "Authorization: Bearer $CRON_SECRET" https://<domain>/api/cron/daily
  ```

  It should return `{"ok":true,...}`.

---

## Automation

- **Reminders** are generated when the app loads, every 10 minutes while it is open, and by the daily cron job. A `dedupe_key` makes this idempotent.
- **Browser notifications:** enable them in *Settings → Notifications* (the browser asks for permission). They appear while Life OS is open in a background tab.
- **E-mail digests (free, via n8n):** set `N8N_WEBHOOK_URL`. For every user who enabled *E-mail digests*, the daily job POSTs:

  ```json
  { "type": "daily_agenda" | "weekly_review", "email": "...", "digest": "plain-text summary", "items": [{ "title", "body", "due_at", "link" }] }
  ```

  A minimal n8n flow is **Webhook → Send Email (SMTP)** using `{{$json.email}}` and `{{$json.digest}}`. Weekly reviews are sent on Mondays.

---

## AI assistant

- Off by default. It needs **both** a server `GEMINI_API_KEY` **and** the user's consent (*Settings → Privacy & data*), and the user must switch on "Analyse with AI" for each action.
- Only the **recognised text** is sent; original files are never sent. OCR always runs on the device.
- Responses are validated with zod. Invoice amounts are cross-checked arithmetically, and disagreement lowers the confidence. On quota errors, invalid output or a missing key, the app falls back to built-in rules and shows a warning.
- Without AI everything still works. Rules extract invoice fields, deadlines and payment amounts, and classify inbox notes. Summaries and translations need AI and say so; they are never invented.

---

## Security & privacy

**Data access**
- RLS on every table. Users only see workspaces they are members of, and viewers cannot write.
- Private storage bucket. Files are served only through signed URLs (10 minutes in the app, 7 days in exports).
- The service-role key is used only by the cron job and account deletion, never with user-supplied IDs.

**HTTP hardening**
- Security headers (`next.config.ts`): no framing, nosniff, strict referrer policy, and a permissions policy that only allows the camera.
- `/api/cron/daily` uses a timing-safe secret comparison.
- The middleware protects every page and API route except `/login`, `/auth/callback` and `/privacy`.

**GDPR**
- Export (Art. 15/20): `/api/account/export`.
- Erasure (Art. 17): `/api/account/delete`, which removes storage objects, then the auth user; rows cascade.
- AI consent is stored with a timestamp and can be withdrawn.
- Only necessary cookies are used, with no tracking.
- Before offering the app to other people, add your controller details to `src/app/privacy/page.tsx`.

---

## Testing

```bash
npm test               # vitest — domain logic (contracts, recurrence, money, invoice parser, CSV, classifier, notifications, document rules)
```

```bash
npm run typecheck
```

```bash
npm run build          # includes lint + type check
```

Verified manually in the browser:
- Sign-up creates the workspace and categories.
- Tasks: overdue grouping.
- Smart inbox: text → payable in one click, and workspace detection by name.
- Documents: drag-drop PDF upload, text-layer extraction, rule analysis, invoice → prefilled expense → linked, and full-text search.
- Workspaces: creation seeds categories and an account.
- GDPR: data export and user-deletion cascade.
- Cron: authentication, and that the job runs.
- Calendar: shows derived items.
- No horizontal overflow at 375 px on any page.

---

## Walkthrough video & demo data

A narrated how-to video lives at [`docs/life-os-walkthrough.mp4`](docs/life-os-walkthrough.mp4) (about 3½ minutes, 1440×900, captions burned in).

**Demo account.** `node scripts/seed-demo.mjs` (re)creates `walkthrough@lifeos.test` with a Personal and a "Corner Café" workspace, six months of sample transactions, contracts, tasks and appointments. The random password is written to `.demo-credentials.json` (git-ignored). The script refuses to run when `NEXT_PUBLIC_SUPABASE_URL` looks like production.

**Re-rendering the video** after UI changes (macOS only — uses Google Chrome, `say`, AVFoundation and `avconvert`, nothing to download):

```bash
npm run dev            # in one terminal
```

```bash
npm run walkthrough    # in another: reseeds the demo account, records, encodes → docs/life-os-walkthrough.mp4
```

- The storyboard and narration text are in `scripts/walkthrough/record.mjs` (`SCRIPT` and the `chapter(...)` calls). Each chapter waits until its narration has finished, so editing the text re-times the video automatically.
- `VOICE` and `VOICE_RATE` change the narrator (for example `VOICE="Daniel" npm run walkthrough`); `say -v '?'` lists the voices installed on your Mac.
- `APP_URL` points it at another running instance; `DEBUG=1` logs every cursor move.
- Work files (frames, audio, compiled encoder) go to `.walkthrough/` (git-ignored). A step that can't find its button is logged as `action failed` and the video carries on, so check the log after UI changes.

## Implementation checklist

- [x] Schema, RLS, storage, grants, triggers, search (`supabase/migrations`)
- [x] Auth: password, magic link, sign-up, callback, protected routes
- [x] Workspaces: personal + unlimited business/custom, consolidated view, archive/delete
- [x] Dashboard: widgets, customisation, quick add
- [x] Tasks: subtasks, checklist, recurrence, list/board/calendar, drag-and-drop
- [x] Calendar: day/week/month/year/agenda, derived items, drag to reschedule
- [x] Contracts: notice/cancellation logic, costs, reminders, status flow, attachments
- [x] Finance: transactions, open items, recurring, budgets, reports, CSV import/export
- [x] Invoice OCR with review and duplicate protection
- [x] Document vault: folders, tags, search, OCR, analysis, translation, links
- [x] Smart inbox with one-click confirmation
- [x] Notifications: in-app, browser, e-mail via n8n, daily/weekly, preferences
- [x] Settings: profile, workspaces, categories, accounts, notifications, privacy
- [x] GDPR export/delete, privacy notice
- [x] Light/dark, reduced motion, keyboard and screen-reader labels, mobile navigation

## Phase 2 extension points

- **Sharing:** `workspace_members` already has `owner/editor/viewer` roles, and RLS uses `can_write()`. Add an invite flow to share a business workspace with an accountant or partner.
- **Bank sync:** transactions have `source` and `import_hash`. A PSD2/FinTS importer can reuse the CSV dedupe path.
- **More currencies:** `currency` columns exist on workspaces, accounts and transactions. Add FX conversion to the consolidated reports.
- **Native push / PWA offline:** `public/manifest.webmanifest` is in place. Add a service worker for web push.
- **More AI providers:** `lib/ai/gemini.ts` is behind `/api/ai`. Add another provider with the same zod schemas.
- **DATEV / tax export:** built from `transactions` with VAT breakdown and linked receipts.
