import { addDays, nextDay, set, type Day } from 'date-fns';
import { findDates } from './invoice-parser';
import { iso } from './dates';
import { parseAmount } from './money';

export type SuggestedRecord = 'task' | 'event' | 'expense' | 'income' | 'contract';

export interface InboxSuggestion {
  record_type: SuggestedRecord;
  workspace_id: string | null;
  workspace_reason?: string;
  category_name: string | null;
  title: string;
  date: string | null;       // YYYY-MM-DD (due date / event date / booking date)
  time: string | null;       // HH:mm
  amount: number | null;
  counterparty: string | null;
  priority: 'low' | 'medium' | 'high' | 'urgent';
  notes: string | null;
  actions: string[];         // human-readable follow-ups ("Pay by 12 Mar", "Cancel before ...")
  confidence: number;
  provider: string;          // 'rules' or the AI provider id (gemini, groq, openrouter, ollama)
}

const KEYWORDS: Record<SuggestedRecord, RegExp> = {
  expense: /\b(pay|paid|bezahlen|zahlen|überweisen|rechnung|invoice|bill|receipt|quittung|beleg|bought|gekauft|kosten|€\s?\d|\d\s?€|eur\b)/i,
  income: /\b(received|erhalten|eingang|payment from|zahlung von|gutschrift|refund|erstattung|salary|gehalt|honorar|customer paid|kunde hat bezahlt)\b/i,
  event: /\b(meeting|appointment|termin|arzt|doctor|dentist|zahnarzt|call with|lunch|dinner|treffen|besprechung|birthday|geburtstag|anniversary|jahrestag|flight|flug|interview|at \d{1,2}(:\d{2})?|um \d{1,2}(:\d{2})?\s*uhr)\b/i,
  contract: /\b(contract|vertrag|subscription|abo|abonnement|kündig|cancel|kündigungsfrist|notice period|renewal|verlängerung|insurance|versicherung|tarif|mitgliedschaft|membership)\b/i,
  task: /\b(todo|to do|erledigen|remember|erinnern|call|anrufen|email|mail|send|schicken|buy|kaufen|fix|check|prüfen|book|buchen|renew|beantragen|apply)\b/i,
};

const WEEKDAYS: Record<string, Day> = {
  sunday: 0, sonntag: 0, monday: 1, montag: 1, tuesday: 2, dienstag: 2, wednesday: 3, mittwoch: 3,
  thursday: 4, donnerstag: 4, friday: 5, freitag: 5, saturday: 6, samstag: 6,
};

/** Natural-language date: today/tomorrow/heute/morgen/übermorgen, next monday, in 3 days, 12.03., explicit dates. */
export function parseWhen(text: string, now: Date = new Date()): { date: string | null; time: string | null } {
  const t = text.toLowerCase();
  let date: Date | null = null;
  if (/\b(today|heute|tonight|heute abend)\b/.test(t)) date = now;
  else if (/\b(day after tomorrow|übermorgen)\b/.test(t)) date = addDays(now, 2);
  else if (/\b(tomorrow|morgen)\b/.test(t)) date = addDays(now, 1);
  else if (/\bnext week|nächste woche\b/.test(t)) date = nextDay(now, 1);
  else {
    const inDays = t.match(/\b(?:in|within)\s+(\d{1,3})\s+(days?|tagen?|weeks?|wochen?)\b/);
    if (inDays) date = addDays(now, +inDays[1] * (/^w/.test(inDays[2]) ? 7 : 1));
  }
  if (!date) {
    const wd = t.match(/\b(?:next |nächsten |am |on |this )?(sunday|sonntag|monday|montag|tuesday|dienstag|wednesday|mittwoch|thursday|donnerstag|friday|freitag|saturday|samstag)\b/);
    if (wd) date = nextDay(now, WEEKDAYS[wd[1]]);
  }
  if (!date) {
    const explicit = findDates(text)[0];
    if (explicit) date = new Date(explicit.value + 'T00:00:00');
    else {
      const short = text.match(/\b(\d{1,2})\.(\d{1,2})\.(?!\d)/);
      if (short) {
        let cand = new Date(now.getFullYear(), +short[2] - 1, +short[1]);
        if (cand < addDays(now, -1)) cand = new Date(now.getFullYear() + 1, +short[2] - 1, +short[1]);
        if (cand.getMonth() === +short[2] - 1) date = cand;
      }
    }
  }
  let time: string | null = null;
  const tm = t.match(/\b(?:at|um|@)\s*(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm|uhr)?\b/) ?? t.match(/\b(\d{1,2}):(\d{2})\b/);
  if (tm) {
    let h = +tm[1];
    const m = tm[2] ? +tm[2] : 0;
    if (tm[3] === 'pm' && h < 12) h += 12;
    if (tm[3] === 'am' && h === 12) h = 0;
    if (h < 24 && m < 60) {
      time = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
      if (!date) date = now;
    }
  }
  return { date: date ? iso(set(date, { hours: 0, minutes: 0 })) : null, time };
}

export interface ClassifyContext {
  workspaces: { id: string; name: string }[];
  currentWorkspaceId: string | null;
  categories: { name: string; scope: string; workspace_id: string }[];
  now?: Date;
}

// German / English synonyms so "Versicherung" finds the "Insurance" category, "Miete" finds "Rent"/"Housing", …
const SYNONYMS: Record<string, string[]> = {
  insurance: ['versicherung', 'insurance', 'haftpflicht', 'kfz'],
  housing: ['miete', 'rent', 'nebenkosten', 'housing', 'wohnung'],
  rent: ['miete', 'rent', 'pacht'],
  groceries: ['rewe', 'edeka', 'aldi', 'lidl', 'lebensmittel', 'groceries', 'supermarkt'],
  transport: ['tank', 'fuel', 'benzin', 'db ', 'bahn', 'taxi', 'uber', 'transport', 'ticket'],
  health: ['arzt', 'doctor', 'apotheke', 'pharmacy', 'zahnarzt', 'dentist', 'health'],
  subscriptions: ['netflix', 'spotify', 'abo', 'subscription', 'disney', 'prime'],
  software: ['software', 'saas', 'adobe', 'microsoft', 'google workspace', 'lizenz', 'license'],
  'telecom & internet': ['telekom', 'vodafone', 'o2', 'internet', 'dsl', 'mobilfunk', 'handy'],
  utilities: ['strom', 'gas', 'wasser', 'electricity', 'stadtwerke', 'utilities'],
  marketing: ['marketing', 'werbung', 'ads', 'anzeige'],
  'taxes & fees': ['steuer', 'finanzamt', 'tax', 'gebühr', 'fee'],
  salary: ['gehalt', 'salary', 'lohn'],
  sales: ['verkauf', 'sale', 'umsatz', 'order', 'bestellung'],
  family: ['mama', 'papa', 'mum', 'mom', 'dad', 'family', 'familie', 'kids', 'kinder'],
  work: ['meeting', 'büro', 'office', 'client', 'kunde'],
};
function categoryMatches(name: string, lowerText: string): boolean {
  const n = name.toLowerCase();
  if (lowerText.includes(n) || lowerText.includes(n.split(/[ &]/)[0])) return true;
  return (SYNONYMS[n] ?? []).some((w) => lowerText.includes(w));
}

/** Rule-based suggestion for free text entered in the Smart Inbox. Always available, no network. */
export function classifyText(text: string, ctx: ClassifyContext): InboxSuggestion {
  const now = ctx.now ?? new Date();
  const scores: Record<SuggestedRecord, number> = { task: 0.3, event: 0, expense: 0, income: 0, contract: 0 };
  for (const k of Object.keys(KEYWORDS) as SuggestedRecord[]) {
    const hits = text.match(new RegExp(KEYWORDS[k].source, 'gi'));
    if (hits) scores[k] += Math.min(hits.length, 3) * 0.35;
  }
  const amountMatch = text.match(/(?:€\s?)(\d[\d.,]*)|(\d[\d.,]*)\s?(?:€|eur\b|euro)/i);
  const amount = amountMatch ? parseAmount(amountMatch[1] ?? amountMatch[2]) : null;
  if (amount != null) { scores.expense += 0.3; scores.income += scores.income > 0 ? 0.3 : 0; }
  const when = parseWhen(text, now);
  if (when.time) scores.event += 0.4;

  const ranked = (Object.entries(scores) as [SuggestedRecord, number][]).sort((a, b) => b[1] - a[1]);
  const [type, top] = ranked[0];
  const second = ranked[1][1];
  const confidence = Math.max(0.3, Math.min(0.9, 0.45 + (top - second) * 0.5));

  // workspace: name mentioned in text wins
  let workspace_id = ctx.currentWorkspaceId;
  let workspace_reason: string | undefined;
  const lower = text.toLowerCase();
  for (const w of ctx.workspaces) {
    if (w.name.length >= 3 && lower.includes(w.name.toLowerCase())) { workspace_id = w.id; workspace_reason = `mentions “${w.name}”`; break; }
  }
  if (!workspace_id) workspace_id = ctx.workspaces[0]?.id ?? null;

  // category: a category name of the right scope that appears in the text
  const scope = type === 'expense' || type === 'income' ? 'finance' : type;
  const category = ctx.categories.find((c) => c.workspace_id === workspace_id && c.scope === scope && categoryMatches(c.name, lower));

  const counterparty = text.match(/\b(?:from|to|an|von|bei|at)\s+([A-ZÄÖÜ][\w&.\-]+(?:\s+[A-ZÄÖÜ][\w&.\-]+){0,3})/)?.[1] ?? null;
  const title = text.split('\n')[0].trim().slice(0, 140) || 'Untitled';
  const priority = /\b(urgent|dringend|asap|sofort|wichtig|important)\b/i.test(text) ? 'high' : 'medium';

  const actions: string[] = [];
  if (type === 'expense' && when.date) actions.push(`Pay by ${when.date}`);
  if (type === 'contract') actions.push('Check the notice period and set a cancellation reminder');
  if (type === 'event' && when.date) actions.push(`Add to calendar on ${when.date}${when.time ? ' at ' + when.time : ''}`);

  return {
    record_type: type,
    workspace_id,
    workspace_reason,
    category_name: category?.name ?? null,
    title,
    date: when.date,
    time: when.time,
    amount: amount != null ? Math.abs(amount) : null,
    counterparty,
    priority,
    notes: text.includes('\n') ? text : null,
    actions,
    confidence: Math.round(confidence * 100) / 100,
    provider: 'rules',
  };
}
