# Deploy Life OS — Supabase + Vercel

No Docker or local setup needed. About 15 minutes. Both services have free tiers.

---

## 1. Supabase (database, login, file storage)

1. Go to **supabase.com → New project**. Pick a region (choose an EU region, e.g. Frankfurt, if you want your data in the EU) and set a database password.
2. When the project is ready, open **SQL Editor → New query**. Paste the entire contents of [`supabase/setup.sql`](supabase/setup.sql) and click **Run**. It should finish with "Success. No rows returned".
   - This creates all tables, security rules, the private `documents` file bucket, search and realtime. Run it **once**, on the empty project.
3. Go to **Project Settings → API** (or **API Keys**) and copy three values for step 2:
   - **Project URL**: `https://xxxx.supabase.co`
   - **anon / publishable key**
   - **service_role / secret key**: keep this private and never put it in front-end code.
4. You'll come back for the **Authentication** settings after Vercel gives you a URL (step 3).

## 2. Vercel (the app)

1. Put the `life-os` folder in a GitHub repository. Either push it, or create a new repo on github.com and upload the files.
   - Don't upload `node_modules`, `.next`, `.env.local`, `.demo-credentials.json` or `.walkthrough`. The `.gitignore` already excludes them.
2. Go to **vercel.com → Add New → Project → Import** that repository.
   - If `life-os` is a subfolder of the repo, set **Root Directory** to `life-os`.
   - The framework is detected as **Next.js**. Leave the build settings at their defaults.
3. Before clicking Deploy, open **Environment Variables** and add:

| Name | Value |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Project URL from Supabase |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | anon / publishable key |
| `SUPABASE_SERVICE_ROLE_KEY` | service_role / secret key |
| `NEXT_PUBLIC_SITE_URL` | your Vercel URL, e.g. `https://life-os.vercel.app`. If you don't know it yet, deploy first, then set it and **Redeploy**. |
| `CRON_SECRET` | any long random string, e.g. a password-manager-generated 40 characters |
| `GEMINI_API_KEY` | *optional*: free key from aistudio.google.com. Turns on AI features. |
| `GEMINI_MODEL` | *optional*: `gemini-2.5-flash` |
| `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `OLLAMA_URL` | *optional*: more AI providers, used as fallbacks when one is unavailable or out of free quota. Order with `AI_PROVIDERS` (default `gemini,groq,openrouter,ollama`). |
| `GEMINI_DAILY_LIMIT`, `GROQ_DAILY_LIMIT`, `OPENROUTER_DAILY_LIMIT`, `OLLAMA_DAILY_LIMIT` | *optional*: app-wide requests per day per provider (defaults 200 / 500 / 50 / 100000). |
| `AI_USER_DAILY_LIMIT` | *optional*: AI requests per user per day (default 60). |
| `N8N_WEBHOOK_URL` | *optional*: only if you want e-mail digests via n8n |
| `INTEGRATIONS_ENCRYPTION_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET`, `MICROSOFT_TENANT_ID` | *optional*: Google / Microsoft calendar and mail — see **8. Integrations** |

4. Click **Deploy**. When it's done you get the live URL.

## 3. Connect login to your URL

In Supabase, go to **Authentication → URL Configuration**:

- **Site URL**: `https://<your-app>.vercel.app`
- **Redirect URLs**: add `https://<your-app>.vercel.app/auth/callback`

Without this, confirmation and magic-link e-mails point to the wrong address.

Optional, under **Authentication → Emails / SMTP**: Supabase's built-in mailer only sends a few e-mails per hour. For real use, add your own SMTP (for example from your e-mail provider or Resend/Brevo free tiers).

## 4. First login

1. Open your Vercel URL, go to **Create**, and sign up.
2. Supabase sends a confirmation e-mail. Click the link and you land in the app, already signed in.
3. Check that the dashboard opens and a **Personal** workspace exists. That confirms the database setup worked.

## 5. Daily reminders (automatic)

`vercel.json` already schedules `/api/cron/daily` once a day (05:00 UTC). Vercel sends your `CRON_SECRET` with it. Reminders also refresh whenever the app is open, so this needs nothing from you.

## 6. Updating an existing project (database changes)

New features sometimes come with a database update: a new file in `supabase/migrations/`. Vercel deploys the code by itself, but **Supabase needs the new SQL once**:

1. Open Supabase → **SQL Editor → New query**.
2. Paste the contents of the new migration file and click **Run**.

| File | What it adds | Needed for |
|---|---|---|
| `20261204000005_wealth_goals_audit.sql` | assets and liabilities, net-worth history, savings goals and emergency fund, activity log | Finance → Wealth & goals, Settings → Activity |
| `20261205000006_ai_usage.sql` | AI usage counter, AI response cache, separate consent for the assistant | AI answers in the assistant, Settings → Privacy & AI usage. Briefings and rule-based answers work without it. |
| `20261206000007_life.sql` | habits & routines, life goals & milestones, people & birthdays, warranties & maintenance, focus sessions, time blocks | the **Life** page, birthday/warranty/maintenance reminders |
| `20261207000008_doc_intelligence.sql` | search inside document text, the `vector` extension for smart search (enabled automatically), document versions, plain-language explanations | Documents → search results inside documents, **Ask**, **Read text**, versions & comparison, "In plain words"; Settings → smart search |
| `20261208000009_automations.sql` | automation rules, run log with retries and de-duplication, letter drafts | the **Automations** page (rules run daily with the cron job and with “Run now”; both need `SUPABASE_SERVICE_ROLE_KEY`), payment reminder and cancellation letter drafts, n8n webhooks |
| `20261209000010_integrations.sql` | connected Google / Microsoft accounts (tokens encrypted, server-only), sync columns on appointments, mail import log | Settings → **Integrations**, the sync bar on the calendar, overlap warnings and free-time suggestions in the appointment form |
| `20261210000011_business.sql` | CRM fields on contacts (leads, company, VAT ID, payment terms, tags), contact link on payments, deals, CRM activity log, KPI targets, invitation links, per-area access limits for members (restrictive RLS) | **Business** (KPIs, pipeline, customers & suppliers, reports) and Settings → Workspaces → **People & roles** |
| `20261211000012_experience.sql` | daily reviews, backup settings and a private `backups` storage bucket, and two-step sign-in enforced on every table for users who turn it on | **Daily review**, Settings → Privacy & data → **Two-step sign-in** and **Backups** |

Until you run it, those screens show "One database update needed" and the rest of the app keeps working. Run each file only once. A **new** project only needs `setup.sql`, which already contains every migration.

## 7. Switching features off

Phase 2 features can be hidden without code changes. In Vercel → Settings → Environment Variables, set `NEXT_PUBLIC_DISABLED_FEATURES` to a comma-separated list, then redeploy:
- `financeInsights`
- `netWorth`
- `goals`
- `activityLog`
- `assistant`
- `life`
- `docAI`
- `automations`
- `integrations`
- `business`
- `pwa`
- `reviews`
- `mfa`
- `backups`

## 8. Integrations — Google and Microsoft (optional)

Lets each user connect their own Google account (Calendar + Gmail) or Microsoft 365 / Outlook.com account (Calendar + Mail). Calendars sync both ways; PDF and image attachments from mail are imported into Documents. Run `20261209000010_integrations.sql` first. You only need the provider(s) you want; buttons for a provider that isn't set up stay disabled.

**Always needed** (Vercel → Environment Variables):

| Name | Value |
|---|---|
| `INTEGRATIONS_ENCRYPTION_KEY` | a random string of at least 32 characters, e.g. from `openssl rand -base64 32` or a password manager. Encrypts the stored access tokens. If you change it later, every user has to reconnect. |
| `SUPABASE_SERVICE_ROLE_KEY` | already set in step 2 — the sync runs on the server with it |
| `NEXT_PUBLIC_SITE_URL` | must be exactly your app URL (no trailing slash): it is part of the redirect address registered below |

### Google (Calendar + Gmail)

1. Open **console.cloud.google.com** → create a project (e.g. "Life OS").
2. **APIs & Services → Library**: enable **Google Calendar API** and **Gmail API**.
3. **Google Auth Platform → Branding** (older consoles: *OAuth consent screen*): app name and your support e-mail. While testing, the domain fields can stay empty (see the notes below for publishing).
4. **Audience**: choose **External**. While the app is in **Testing**, add every Google account that may connect under **Test users** (max. 100).
5. **Data Access → Add or remove scopes**: add
   - `.../auth/calendar.events` and `.../auth/calendar.calendarlist.readonly`
   - `.../auth/gmail.readonly` (only if you want mail import)
   - `openid`, `.../auth/userinfo.email`
6. **Clients → Create client → Web application**:
   - *Authorized redirect URIs*: `https://<your-app>/api/integrations/google/callback`
   - Copy **Client ID** and **Client secret** into Vercel as `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`, then **Redeploy**.

Notes:
- In **Testing** mode Google ends the access after **7 days**; users then see "Reconnect needed". For lasting access, publish the app (**Audience → Publish app**). Calendar scopes need a short verification by Google; `gmail.readonly` is a *restricted* scope that needs a security assessment for public apps — for personal or family use, staying in Testing and reconnecting weekly (or using only Calendar) is the free option.
- Google wants an own domain for a published app (not `*.vercel.app`). Add a custom domain in Vercel → Domains if you publish.

### Microsoft 365 / Outlook (Calendar + Mail)

1. Open **entra.microsoft.com** → **Applications → App registrations → New registration**.
   - Name: Life OS.
   - *Supported account types*: "Accounts in any organizational directory and personal Microsoft accounts" (for Outlook.com and work accounts) — or only your organisation.
   - *Redirect URI*: platform **Web**, `https://<your-app>/api/integrations/microsoft/callback`.
2. **Certificates & secrets → New client secret** → copy the **Value** (not the ID) into `MICROSOFT_CLIENT_SECRET`. Note the expiry date — renew it before it runs out.
3. **Overview**: copy **Application (client) ID** into `MICROSOFT_CLIENT_ID`.
4. `MICROSOFT_TENANT_ID`: leave empty (= `common`, all account types). For your organisation only, use its *Directory (tenant) ID*; for personal accounts only, `consumers`.
5. **API permissions → Add → Microsoft Graph → Delegated**: `Calendars.ReadWrite`, `Mail.Read`, `User.Read`, `offline_access`, `openid`, `email`. In a company tenant an admin may have to **Grant admin consent**.
6. **Redeploy** in Vercel.

### How it behaves

- Each user connects in **Settings → Integrations**, chooses Calendar and/or Mail and the workspace that receives imported items. Only the permissions for the chosen features are requested.
- **Calendar**: Google imports from 60 days ago onwards (repeating series once, with their rule); Outlook imports 30 days back to one year ahead (repeating appointments as single occurrences). Edits and deletions in Life OS are sent back when "Send changes back" is on; if both sides changed, the later change wins. "Add new appointments to this calendar" also sends new appointments of that workspace.
- **Mail** (read-only): PDF and image attachments up to 10 MB from the last 14 days onwards, optionally only mails whose subject or sender contains given words. Duplicates are skipped. They appear in Documents tagged `email`; use **Read text** there for OCR.
- Sync runs with the daily cron job, when the calendar is opened (at most every 10 minutes) and with **Sync now**. Each run does a bounded amount of work; large first imports finish over a few runs.
- Disconnecting revokes Google access and deletes the stored tokens. For Microsoft, users also remove "Life OS" at myapps.microsoft.com.

---

## 9. Installable app, two-step sign-in and backups

- **Install:** nothing to set up. On Android/Chrome/Edge use “Install app”; on iPhone open the site in Safari → Share → “Add to Home Screen”. Without a connection the app opens a small capture page; notes and photos taken there are sent to the inbox the next time the app is opened online. Only build files, icons and that page are cached — never your data.
- **Two-step sign-in:** Supabase → Authentication → **Multi-Factor** (sign-in methods): make sure **TOTP (App Authenticator)** is enabled (it is on by default in new projects). Users then turn it on in Settings → Privacy & data. Once a user has a verified authenticator, the database returns none of their data until the code has been entered in that session. There are no recovery codes: suggest adding a second device. To help a locked-out user, delete their factor in Supabase → Authentication → Users → the user → **MFA factors**.
- **Backups:** run `20261211000012_experience.sql` (it creates the private `backups` bucket). Users choose weekly or monthly in Settings; a due backup is made in the background the next time they open the app (Vercel Hobby runs cron only once a day and the export runs as the user, so it isn't done by the cron job).

## If something goes wrong

| Problem | Fix |
|---|---|
| "Invalid API key" or a blank error on login | Check the two `NEXT_PUBLIC_SUPABASE_*` values in Vercel, then **Redeploy**. Vercel only applies new environment variables on the next deploy. |
| Confirmation link opens `localhost` | Set the Site URL and Redirect URL in step 3, and `NEXT_PUBLIC_SITE_URL` in Vercel. |
| "Profile could not be loaded" after sign-up | `setup.sql` didn't run completely. Run it on a fresh project. |
| Account deletion fails | `SUPABASE_SERVICE_ROLE_KEY` is missing in Vercel. |
| Automations: “Run now” says it needs SUPABASE_SERVICE_ROLE_KEY | Add the key in Vercel and redeploy. Rules notify every member of a workspace, which the server can only do with that key. |
| An n8n webhook rule answers 404 | The URL was replaced (“Create new URL”), the rule is paused, or its trigger isn’t “A webhook is called”. |
| AI toggle says "not configured" | Add `GEMINI_API_KEY` (or another provider key) and redeploy. Optional; everything else works without it. |
| "Run database migration 006 first" in the assistant | Run `20261205000006_ai_usage.sql` in the SQL Editor (section 6). |
| Not receiving e-mails | Supabase's free mailer is rate-limited. Wait a few minutes or set up SMTP. |
