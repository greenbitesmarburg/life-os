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

---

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
