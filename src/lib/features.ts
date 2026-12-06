/**
 * Feature flags for Phase 2. Every new module ships behind a flag so it can be switched off without a redeploy
 * of code changes: set NEXT_PUBLIC_DISABLED_FEATURES=financeInsights,… in Vercel and redeploy.
 * Flags only hide UI; data and security rules (RLS) never depend on them.
 */
export const FEATURES = {
  /** Finance → Insights: forecast, subscriptions, anomalies, health score, VAT overview, accountant export. */
  financeInsights: { since: '2026-12', label: 'Financial insights' },
  /** Finance → Wealth: assets, liabilities, net worth history, debt payoff. Needs migration 005. */
  netWorth: { since: '2026-12', label: 'Net worth' },
  /** Savings goals and emergency fund inside the Wealth tab. Needs migration 005. */
  goals: { since: '2026-12', label: 'Savings goals' },
  /** Settings → Activity: the audit log of changes. Needs migration 005. */
  activityLog: { since: '2026-12', label: 'Activity log' },
  /** Assistant panel (⌘J): briefings, questions, voice, confirm-before-save commands. AI answers need migration 006. */
  assistant: { since: '2026-12', label: 'Assistant' },
  /** Life: habits & routines, life goals & milestones, people & birthdays, warranties & maintenance, focus & time blocks. Needs migration 007. */
  life: { since: '2026-12', label: 'Life' },
  /** Documents: search inside all documents, ask your documents, plain-language explanations, versions & comparison, batch OCR. Needs migration 008. */
  docAI: { since: '2026-12', label: 'Document intelligence' },
  /** Automations: rules (trigger → conditions → actions), run log with retries, n8n webhooks, letter drafts. Needs migration 009. */
  automations: { since: '2026-12', label: 'Automations' },
  /** Integrations: Google Calendar + Gmail, Outlook via Microsoft Graph — two-way calendar sync, mail attachments into Documents. Needs migration 010. */
  integrations: { since: '2026-12', label: 'Google & Microsoft integrations' },
  /** Business: CRM (customers, suppliers, leads), sales pipeline, KPI targets, consolidated reports, invitations and granular roles. Needs migration 011. */
  business: { since: '2026-12', label: 'Business' },
  /** Installable app with a service worker and offline quick capture (queued on the device, sent to the inbox when online). */
  pwa: { since: '2026-12', label: 'Installable app & offline capture' },
  /** Morning and evening review: priorities, carry-over, mood and reflection. Needs migration 012. */
  reviews: { since: '2026-12', label: 'Daily review' },
  /** Two-step sign-in (TOTP) in Settings. Enforcement in the database comes with migration 012 and applies whenever a user has a verified factor. */
  mfa: { since: '2026-12', label: 'Two-step sign-in' },
  /** Scheduled backups into a private storage bucket. Needs migration 012. */
  backups: { since: '2026-12', label: 'Scheduled backups' },
} as const;

export type Feature = keyof typeof FEATURES;

const disabled = new Set((process.env.NEXT_PUBLIC_DISABLED_FEATURES ?? '').split(',').map((s) => s.trim()).filter(Boolean));

export function isEnabled(f: Feature): boolean {
  return !disabled.has(f);
}
