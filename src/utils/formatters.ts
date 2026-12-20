import type { OddsFormat, TimezoneMode } from '../types/nba';

export function formatAmericanToDecimal(americanOdds: number): string {
  const dec =
    americanOdds < 0
      ? 1 + 100 / Math.abs(americanOdds)
      : 1 + americanOdds / 100;
  return dec.toFixed(2);
}

export function formatOdds(americanOdds: number | null | undefined, format: OddsFormat): string {
  if (americanOdds === null || americanOdds === undefined || !Number.isFinite(americanOdds)) {
    return '—';
  }
  if (format === 'decimal') {
    return formatAmericanToDecimal(americanOdds);
  }
  return americanOdds > 0 ? `+${Math.round(americanOdds)}` : `${Math.round(americanOdds)}`;
}

export function formatTipoffTime(dateIso: string, tz: TimezoneMode, fallbackText: string): string {
  if (!dateIso) return fallbackText;
  const dt = new Date(dateIso);
  if (Number.isNaN(dt.getTime())) return fallbackText;
  const timeZone = tz === 'PHT' ? 'Asia/Manila' : 'America/New_York';
  const formatted = new Intl.DateTimeFormat('en-US', {
    timeZone,
    month: 'short',
    day: '2-digit',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(dt);
  return `${formatted} ${tz}`;
}

export function getTodayPhtYmd(): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  return `${map.year}-${map.month}-${map.day}`;
}

export function shiftYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function calcImpliedFromAmerican(americanOdds: number | null | undefined): number | null {
  if (americanOdds === null || americanOdds === undefined || !Number.isFinite(americanOdds)) return null;
  return americanOdds < 0
    ? ((-americanOdds) / (-americanOdds + 100)) * 100
    : (100 / (americanOdds + 100)) * 100;
}
