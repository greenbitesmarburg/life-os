// Hand-written row types mirroring supabase/migrations. Keep in sync with the SQL.

export type UUID = string;
export type WorkspaceKind = 'personal' | 'business' | 'custom';
export type ColorName = 'sage' | 'lavender' | 'sky' | 'sand' | 'rose' | 'amber' | 'slate' | 'teal';
export const COLOR_NAMES: ColorName[] = ['sage', 'lavender', 'sky', 'sand', 'rose', 'amber', 'teal', 'slate'];

export interface NotificationPrefs {
  in_app: boolean;
  browser: boolean;
  email: boolean;
  daily_agenda: boolean;
  weekly_review: boolean;
  task_days_before: number;
  payment_days_before: number;
  appointment_minutes_before: number;
  contract_days_before: number;
}

export interface Profile {
  id: UUID;
  display_name: string | null;
  locale: string;
  currency: string;
  timezone: string;
  ai_consent: boolean;
  ai_consent_at: string | null;
  ai_assistant_consent_at?: string | null;   // migration 006
  ai_search_consent_at?: string | null;      // migration 008
  notification_prefs: NotificationPrefs;
  dashboard_widgets: string[];
  backup_frequency?: 'off' | 'weekly' | 'monthly';   // migration 012
  backup_keep?: number;
  last_backup_at?: string | null;
}

export interface Workspace {
  id: UUID;
  owner_id: UUID;
  name: string;
  kind: WorkspaceKind;
  color: ColorName;
  icon: string;
  currency: string;
  vat_id: string | null;
  archived: boolean;
  position: number;
  created_at: string;
}

export type CategoryScope = 'task' | 'finance' | 'event' | 'contract' | 'document';
export interface Category {
  id: UUID;
  workspace_id: UUID;
  scope: CategoryScope;
  name: string;
  color: ColorName;
  parent_id: UUID | null;
  finance_kind: 'income' | 'expense' | null;
}

export type AccountType = 'bank' | 'cash' | 'card' | 'paypal' | 'other';
export interface Account {
  id: UUID;
  workspace_id: UUID;
  name: string;
  type: AccountType;
  iban_last4: string | null;
  opening_balance: number;
  currency: string;
  archived: boolean;
}

export interface Project {
  id: UUID;
  workspace_id: UUID;
  name: string;
  color: ColorName;
  status: 'active' | 'on_hold' | 'done' | 'archived';
  due_date: string | null;
}

export type TaskStatus = 'todo' | 'in_progress' | 'waiting' | 'done';
export type Priority = 'low' | 'medium' | 'high' | 'urgent';
export interface ChecklistItem { id: string; text: string; done: boolean }
export interface Task {
  id: UUID;
  workspace_id: UUID;
  project_id: UUID | null;
  parent_id: UUID | null;
  category_id: UUID | null;
  title: string;
  notes: string | null;
  status: TaskStatus;
  priority: Priority;
  due_at: string | null;
  due_all_day: boolean;
  checklist: ChecklistItem[];
  recurrence: string | null;
  recurrence_source: UUID | null;
  position: number;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export type EventKind = 'appointment' | 'personal' | 'birthday' | 'anniversary' | 'reminder' | 'meeting' | 'focus';   // focus: migration 007
export interface CalEvent {
  id: UUID;
  workspace_id: UUID;
  category_id: UUID | null;
  kind: EventKind;
  title: string;
  description: string | null;
  location: string | null;
  start_at: string;
  end_at: string | null;
  all_day: boolean;
  recurrence: string | null;
  remind_minutes_before: number | null;
  task_id?: UUID | null;   // time block for a task (migration 007)
  integration_id?: UUID | null;   // imported from / synced with Google or Outlook (migration 010)
  sync_dirty?: boolean;
}

export type BillingFrequency = 'one_time' | 'weekly' | 'monthly' | 'quarterly' | 'half_yearly' | 'yearly';
export type ContractStatus = 'active' | 'cancellation_planned' | 'cancellation_sent' | 'cancelled' | 'expired';
export interface Contract {
  id: UUID;
  workspace_id: UUID;
  category_id: UUID | null;
  account_id: UUID | null;
  partner: string;
  title: string;
  contract_number: string | null;
  is_subscription: boolean;
  start_date: string;
  initial_term_months: number | null;
  end_date: string | null;
  auto_renew: boolean;
  renewal_term_months: number;
  notice_period_value: number;
  notice_period_unit: 'days' | 'weeks' | 'months';
  notice_anytime: boolean;
  billing_frequency: BillingFrequency;
  amount: number;
  currency: string;
  remind_days_before: number;
  status: ContractStatus;
  cancellation_sent_at: string | null;
  cancellation_confirmed_at: string | null;
  notes: string | null;
  created_at: string;
}

export type TxKind = 'income' | 'expense' | 'transfer';
export type TxStatus = 'paid' | 'open';
export type PaymentMethod = 'bank_transfer' | 'direct_debit' | 'card' | 'cash' | 'paypal' | 'other';
export interface Transaction {
  id: UUID;
  workspace_id: UUID;
  kind: TxKind;
  status: TxStatus;
  amount: number;
  net_amount: number | null;
  vat_amount: number | null;
  vat_rate: number | null;
  currency: string;
  booking_date: string;
  due_date: string | null;
  paid_at: string | null;
  counterparty: string | null;
  description: string | null;
  invoice_number: string | null;
  category_id: UUID | null;
  account_id: UUID | null;
  to_account_id: UUID | null;
  payment_method: PaymentMethod | null;
  recurring_id: UUID | null;
  contract_id: UUID | null;
  contact_id?: UUID | null;   // customer / supplier (migration 011)
  import_hash: string | null;
  source: 'manual' | 'ocr' | 'csv' | 'recurring' | 'inbox';
  created_at: string;
}

export interface RecurringTransaction {
  id: UUID;
  workspace_id: UUID;
  contract_id: UUID | null;
  category_id: UUID | null;
  account_id: UUID | null;
  kind: 'income' | 'expense';
  counterparty: string;
  description: string | null;
  amount: number;
  currency: string;
  payment_method: PaymentMethod | null;
  frequency: Exclude<BillingFrequency, 'one_time'>;
  start_date: string;
  end_date: string | null;
  auto_paid: boolean;
  active: boolean;
  generated_until: string | null;
}

export interface Budget {
  id: UUID;
  workspace_id: UUID;
  category_id: UUID | null;
  amount: number;
  period: 'monthly' | 'yearly';
}

export type DocumentType = 'invoice' | 'receipt' | 'contract' | 'letter' | 'insurance' | 'tax' | 'id' | 'medical' | 'personal' | 'other';
export interface DocumentRow {
  id: UUID;
  workspace_id: UUID;
  folder_id: UUID | null;
  title: string;
  doc_type: DocumentType;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  sha256: string;
  tags: string[];
  document_date: string | null;
  ocr_text: string | null;
  ocr_engine: string | null;
  language: string | null;
  summary: string | null;
  translation: string | null;
  extracted: Record<string, unknown> | null;
  ai_confidence: number | null;
  ai_provider: string | null;
  created_at: string;
  // migration 008
  replaces_id?: UUID | null;
  superseded_by?: UUID | null;
  version?: number;
  explanation?: import('./domain/doc-intel').Explanation | null;
}

export interface DocumentFolder { id: UUID; workspace_id: UUID; name: string; parent_id: UUID | null }

export interface DocumentLink {
  id: UUID;
  document_id: UUID;
  task_id: UUID | null;
  transaction_id: UUID | null;
  contract_id: UUID | null;
  event_id: UUID | null;
}

export type RecordType = 'task' | 'event' | 'expense' | 'income' | 'contract' | 'document';
export interface InboxItem {
  id: UUID;
  user_id: UUID;
  workspace_id: UUID | null;
  raw_text: string | null;
  document_id: UUID | null;
  status: 'new' | 'processed' | 'dismissed';
  suggestion: import('./domain/classify').InboxSuggestion | null;
  confidence: number | null;
  provider: string | null;
  created_record_type: string | null;
  created_record_id: UUID | null;
  created_at: string;
}

export interface AppNotification {
  id: UUID;
  user_id: UUID;
  workspace_id: UUID | null;
  kind: string;
  title: string;
  body: string | null;
  link: string | null;
  due_at: string | null;
  dedupe_key: string;
  read_at: string | null;
  created_at: string;
}

// ───────── Phase 2 · increment 2 ─────────
export type BalanceSide = 'asset' | 'liability';
export type BalanceCategory =
  | 'cash' | 'savings' | 'investment' | 'pension' | 'property' | 'vehicle' | 'business_asset' | 'receivable' | 'other'
  | 'loan' | 'mortgage' | 'credit_card' | 'tax' | 'leasing';
export interface BalanceItem {
  id: UUID; workspace_id: UUID; side: BalanceSide; category: BalanceCategory; name: string; value: number; currency: string;
  interest_rate: number | null; monthly_payment: number | null; valued_at: string; notes: string | null; archived: boolean;
  created_at: string; updated_at: string;
}
export interface NetWorthSnapshot { workspace_id: UUID; month: string; assets: number; liabilities: number; updated_at: string }
export interface SavingsGoal {
  id: UUID; workspace_id: UUID; kind: 'goal' | 'emergency_fund'; name: string; target_amount: number; target_date: string | null;
  account_id: UUID | null; starting_amount: number; color: string; notes: string | null; archived: boolean; achieved_at: string | null;
  created_at: string; updated_at: string;
}
export interface GoalContribution { id: UUID; goal_id: UUID; workspace_id: UUID; amount: number; contributed_on: string; note: string | null; created_at: string }
export interface AuditEntry {
  id: number; workspace_id: UUID; user_id: UUID | null; table_name: string; record_id: UUID | null; action: 'insert' | 'update' | 'delete';
  label: string | null; changed: string[] | null; created_at: string;
}

// ───────── Phase 2 · increment 4 (migration 007) ─────────
export type LifeArea = 'health' | 'career' | 'finance' | 'relationships' | 'learning' | 'personal' | 'business' | 'home' | 'other';
export interface LifeGoal {
  id: UUID; workspace_id: UUID; title: string; area: LifeArea; why: string | null; target_date: string | null;
  status: 'active' | 'paused' | 'achieved' | 'dropped'; achieved_at: string | null; color: string; position: number; created_at: string; updated_at: string;
}
export interface GoalMilestone { id: UUID; goal_id: UUID; workspace_id: UUID; title: string; due_date: string | null; done_at: string | null; position: number; created_at: string }
export interface Habit {
  id: UUID; workspace_id: UUID; goal_id: UUID | null; kind: 'habit' | 'routine'; title: string; frequency: 'daily' | 'weekly';
  weekdays: number[]; per_week: number; time_of_day: 'morning' | 'midday' | 'evening' | 'any'; steps: string[]; color: string;
  archived: boolean; position: number; created_at: string; updated_at: string;
}
export interface HabitLog { habit_id: UUID; workspace_id: UUID; day: string; note: string | null; created_at: string }
export type ContactRelation = 'family' | 'partner' | 'friend' | 'colleague' | 'customer' | 'supplier' | 'lead' | 'other';   // lead: migration 011
export interface Contact {
  id: UUID; workspace_id: UUID; name: string; relation: ContactRelation; email: string | null; phone: string | null;
  birthday_month: number | null; birthday_day: number | null; birth_year: number | null; keep_in_touch_days: number | null; last_contact_on: string | null;
  notes: string | null; archived: boolean; created_at: string; updated_at: string;
  // business fields (migration 011)
  company?: string | null; vat_id?: string | null; address?: string | null; website?: string | null; customer_number?: string | null;
  payment_terms_days?: number | null; tags?: string[];
}
export type ItemCategory = 'electronics' | 'appliance' | 'vehicle' | 'furniture' | 'home' | 'tool' | 'sports' | 'equipment' | 'other';
export interface OwnedItem {
  id: UUID; workspace_id: UUID; name: string; category: ItemCategory; purchased_on: string | null; price: number | null; seller: string | null;
  serial_number: string | null; warranty_until: string | null; document_id: UUID | null; maintenance_every_months: number | null;
  last_maintenance_on: string | null; maintenance_note: string | null; notes: string | null; archived: boolean; created_at: string; updated_at: string;
}
export interface FocusSession { id: UUID; workspace_id: UUID; user_id: UUID; task_id: UUID | null; started_at: string; ended_at: string | null; planned_minutes: number; note: string | null; created_at: string }

// ───────── Phase 2 · increment 6 (migration 009) ─────────
export interface Automation {
  id: UUID;
  workspace_id: UUID;
  name: string;
  enabled: boolean;
  trigger: import('./domain/automation').TriggerType;
  params: import('./domain/automation').TriggerParams;
  conditions: import('./domain/automation').Condition[];
  actions: import('./domain/automation').Action[];
  hook_token_hash: string | null;
  signing_secret: string;
  last_run_at: string | null;
  created_by: UUID | null;
  created_at: string;
  updated_at: string;
}
export type RunStatus = 'running' | 'success' | 'partial' | 'failed' | 'retry' | 'skipped';
export interface AutomationRun {
  id: number;
  automation_id: UUID;
  workspace_id: UUID;
  dedupe_key: string;
  status: RunStatus;
  attempts: number;
  next_retry_at: string | null;
  event: { title?: string; date?: string | null; amount?: number | null; counterparty?: string | null; link?: string };
  results: { i: number; type: string; ok: boolean; detail: string; retryable?: boolean }[];
  error: string | null;
  manual: boolean;
  created_at: string;
  finished_at: string | null;
}
export type DraftKind = 'payment_reminder' | 'cancellation' | 'letter';
export interface Draft {
  id: UUID;
  workspace_id: UUID;
  kind: DraftKind;
  lang: 'de' | 'en';
  title: string;
  recipient: string | null;
  subject: string | null;
  body: string;
  status: 'draft' | 'sent' | 'archived';
  sent_at: string | null;
  transaction_id: UUID | null;
  contract_id: UUID | null;
  automation_id: UUID | null;
  dedupe_key: string | null;
  created_at: string;
  updated_at: string;
}
