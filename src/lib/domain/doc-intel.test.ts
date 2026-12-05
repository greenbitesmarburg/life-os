import { describe, expect, it } from 'vitest';
import { collapseDiff, compareFacts, diffLines, diffStats, excerpt, explainRules, highlight, keyFacts, looksLikeQuestion, searchTerms } from './doc-intel';

const contractV1 = `Mobilfunkvertrag Telekom
Vertragsbeginn: 01.03.2026
Der monatliche Grundpreis beträgt 39,99 EUR.
Die Mindestlaufzeit beträgt 24 Monate.
Die Kündigungsfrist beträgt drei Monate zum Ende der Laufzeit.
Der Vertrag verlängert sich automatisch um 12 Monate, wenn er nicht gekündigt wird.`;
const contractV2 = contractV1.replace('39,99', '44,99').replace('drei Monate', 'einen Monat');

describe('search helpers', () => {
  it('extracts meaningful terms from a question', () => {
    expect(searchTerms('Wie lange ist die Kündigungsfrist bei der Telekom?')).toEqual(['kündigungsfrist', 'telekom']);
    expect(searchTerms('the notice period of my contract')).toEqual(['notice', 'period', 'contract']);
  });
  it('tells questions from keywords', () => {
    expect(looksLikeQuestion('Kündigungsfrist Telekom')).toBe(false);
    expect(looksLikeQuestion('wann muss ich kündigen')).toBe(true);
    expect(looksLikeQuestion('notice period?')).toBe(true);
  });
  it('cuts an excerpt around the first hit', () => {
    const text = 'Lorem ipsum '.repeat(60) + 'Die Kündigungsfrist beträgt drei Monate. ' + 'dolor sit '.repeat(60);
    const e = excerpt(text, ['kündigungsfrist'], 120);
    expect(e).toContain('Kündigungsfrist');
    expect(e.startsWith('… ')).toBe(true);
    expect(e.length).toBeLessThan(140);
    expect(excerpt('short', ['x'])).toBe('short');
  });
  it('highlights word starts like the prefix search', () => {
    const parts = highlight('Kündigung und Kündigungsfrist, nicht Abkündigung', ['kündigung']);
    expect(parts.filter((p) => p.hit).map((p) => p.text)).toEqual(['Kündigung', 'Kündigungsfrist']);
    expect(parts.map((p) => p.text).join('')).toBe('Kündigung und Kündigungsfrist, nicht Abkündigung');
  });
});

describe('diff', () => {
  it('finds changed lines and ignores whitespace', () => {
    const ops = diffLines('a\nb\n  c  \nd', 'a\nB\nc\nd\ne');
    expect(ops).toEqual([
      { type: 'same', text: 'a' }, { type: 'del', text: 'b' }, { type: 'add', text: 'B' }, { type: 'same', text: 'c' }, { type: 'same', text: 'd' }, { type: 'add', text: 'e' },
    ]);
    expect(diffStats(ops)).toEqual({ added: 2, removed: 1, same: 3 });
  });
  it('collapses unchanged runs', () => {
    const a = Array.from({ length: 20 }, (_, i) => `line ${i}`).join('\n');
    const out = collapseDiff(diffLines(a, a.replace('line 10', 'line ten')), 1);
    expect(out[0]).toEqual({ type: 'skip', count: 9 });
    expect(out.filter((o) => o.type !== 'skip').map((o) => (o as { text: string }).text)).toEqual(['line 9', 'line 10', 'line ten', 'line 11']);
    expect(out.at(-1)).toEqual({ type: 'skip', count: 8 });
  });
  it('handles identical and empty texts', () => {
    expect(diffStats(diffLines('x\ny', 'x\ny'))).toEqual({ added: 0, removed: 0, same: 2 });
    expect(diffLines('', 'new')).toEqual([{ type: 'add', text: 'new' }]);
  });
});

describe('key facts', () => {
  it('reads price, term, notice period and renewal', () => {
    const f = keyFacts(contractV1);
    expect(f.monthly).toBe(39.99);
    expect(f.term).toEqual({ n: 24, unit: 'month' });
    expect(f.notice).toEqual({ n: 3, unit: 'month' });
    expect(f.renewal).toEqual({ n: 12, unit: 'month' });
    expect(f.dates).toEqual(['2026-03-01']);
  });
  it('reads English contracts', () => {
    const f = keyFacts('Monthly fee: EUR 12.50\nThe notice period is 30 days.\nMinimum term of 1 year.\nRenews automatically for 1 year.');
    expect(f.monthly).toBe(12.5);
    expect(f.notice).toEqual({ n: 30, unit: 'day' });
    expect(f.term).toEqual({ n: 1, unit: 'year' });
    expect(f.renewal).toEqual({ n: 1, unit: 'year' });
  });
  it('compares two versions', () => {
    const rows = compareFacts(keyFacts(contractV1), keyFacts(contractV2));
    const changed = rows.filter((r) => r.changed).map((r) => [r.label, r.before, r.after]);
    expect(changed).toContainEqual(['Monthly price', '39,99 €', '44,99 €']);
    expect(changed).toContainEqual(['Notice period', '3 months', '1 month']);
    expect(rows.find((r) => r.key === 'term')?.changed).toBe(false);
  });
});

describe('explainRules', () => {
  const now = new Date('2026-12-05T10:00:00Z');
  it('explains a contract in German and English', () => {
    const de = explainRules(contractV1, 'de', now);
    expect(de.headline).toMatch(/^Das ist ein Vertrag/);
    expect(de.points.join(' ')).toContain('Kündigungsfrist: 3 Monate');
    expect(de.watch_out[0]).toContain('12 Monate');
    const en = explainRules(contractV1, 'en', now);
    expect(en.headline).toMatch(/^This is a contract/);
    expect(en.points.join(' ')).toContain('Notice period: 3 months');
    expect(en.provider).toBe('rules');
  });
  it('turns an invoice into a payment action with its due date', () => {
    const inv = 'Rechnung Nr. 4711\nRechnungsdatum: 01.12.2026\nGesamtbetrag: 120,00 EUR\nZahlbar bis 20.12.2026';
    const e = explainRules(inv, 'en', now);
    expect(e.actions[0]).toEqual({ text: 'Pay 120,00 €', due: '2026-12-20' });
  });
  it('admits when nothing was found', () => {
    const e = explainRules('Hallo, nur ein kurzer Gruß.', 'de', now);
    expect(e.points[0]).toMatch(/konnten keine/);
    expect(e.actions).toEqual([]);
  });
  it('flags reminders and objection deadlines', () => {
    const e = explainRules('Mahnung\nGegen diesen Bescheid kann innerhalb eines Monats Einspruch eingelegt werden.', 'en', now);
    expect(e.watch_out.join(' ')).toMatch(/objection/);
    expect(e.watch_out.join(' ')).toMatch(/reminder/);
  });
});

describe('grouping & language', () => {
  it('groups passages by document in rank order', async () => {
    const { groupHits, questionLang } = await import('./doc-intel');
    const h = (doc: string, id: number) => ({ chunk_id: id, document_id: doc, workspace_id: 'w', title: doc, doc_type: 'other' as const, document_date: null, chunk_index: id, content: '', score: 1, keyword_rank: 1, meaning_rank: null });
    const g = groupHits([h('b', 1), h('a', 2), h('b', 3), h('b', 4), h('b', 5)], 2);
    expect(g.map((x) => [x.document_id, x.hits.map((y) => y.chunk_id)])).toEqual([['b', [1, 3]], ['a', [2]]]);
    expect(questionLang('Wann endet mein Vertrag?')).toBe('de');
    expect(questionLang('When does my contract end?')).toBe('en');
  });
});
