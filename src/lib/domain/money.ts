export function fmtMoney(amount: number | null | undefined, currency = 'EUR', opts: { sign?: boolean; compact?: boolean } = {}): string {
  if (amount == null || Number.isNaN(Number(amount))) return '—';
  const n = Number(amount);
  const f = new Intl.NumberFormat('de-DE', {
    style: 'currency',
    currency,
    notation: opts.compact ? 'compact' : 'standard',
    maximumFractionDigits: opts.compact ? 1 : 2,
    minimumFractionDigits: opts.compact ? 0 : 2,
  });
  const s = f.format(Math.abs(n));
  if (opts.sign) return (n < 0 ? '−' : '+') + s;
  return n < 0 ? '−' + s : s;
}

/**
 * Parses an amount written in German ("1.234,56", "12,5") or English ("1,234.56") notation.
 * Returns null when the text holds no number.
 */
export function parseAmount(raw: string | number | null | undefined): number | null {
  if (raw == null) return null;
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : null;
  let s = raw.replace(/[€$£\s ]|EUR|USD|GBP/gi, '').trim();
  if (!s) return null;
  let negative = false;
  if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
  if (s.startsWith('-') || s.startsWith('−')) { negative = true; s = s.slice(1); }
  if (s.endsWith('-')) { negative = true; s = s.slice(0, -1); }
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  if (lastComma > -1 && lastDot > -1) {
    // the later separator is the decimal one
    s = lastComma > lastDot ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
  } else if (lastComma > -1) {
    const decimals = s.length - lastComma - 1;
    s = decimals === 3 && s.indexOf(',') === lastComma && s.length > 4 ? s.replace(',', '') : s.replace(/\./g, '').replace(',', '.');
  } else if (lastDot > -1) {
    const parts = s.split('.');
    // "1.234" (German thousands) vs "12.34"
    if (parts.length > 2 || (parts[parts.length - 1].length === 3 && parts[0].length <= 3 && parts.length === 2 && !/^0/.test(parts[0]))) {
      s = s.replace(/\./g, '');
    }
  }
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return Math.round((negative ? -n : n) * 10000) / 10000;
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
