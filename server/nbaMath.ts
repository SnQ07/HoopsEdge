import { PLAYER_ALIASES, SUFFIX_TOKENS } from './nbaConstants.ts';

export function getDatePartsInTZ(date: Date, timeZone: string): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  ymd: string;
} {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const map: Record<string, string> = {};
  for (const p of parts) {
    if (p.type !== 'literal') map[p.type] = p.value;
  }
  const year = Number(map.year);
  const month = Number(map.month);
  const day = Number(map.day);
  const hour = Number(map.hour === '24' ? '0' : map.hour);
  const minute = Number(map.minute);
  const ymd = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  return { year, month, day, hour, minute, ymd };
}

export function getPhtDateStr(date: Date = new Date()): string {
  return getDatePartsInTZ(date, 'Asia/Manila').ymd;
}

export function getUsEtDateStr(date: Date = new Date()): string {
  return getDatePartsInTZ(date, 'America/New_York').ymd;
}

export function shiftYmd(ymd: string, deltaDays: number): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  return dt.toISOString().slice(0, 10);
}

export function daysBetweenYmd(laterYmd: string, earlierYmd: string): number {
  const [y1, m1, d1] = laterYmd.split('-').map(Number);
  const [y2, m2, d2] = earlierYmd.split('-').map(Number);
  const t1 = Date.UTC(y1, m1 - 1, d1);
  const t2 = Date.UTC(y2, m2 - 1, d2);
  return Math.round((t1 - t2) / 86_400_000);
}

export function getCurrentNbaSeason(): string {
  const { year, month } = getDatePartsInTZ(new Date(), 'America/New_York');
  return month >= 10
    ? `${year}-${String(year + 1).slice(-2)}`
    : `${year - 1}-${String(year).slice(-2)}`;
}

export function getPrevNbaSeason(season: string): string {
  const startYr = Number(season.split('-')[0]);
  return `${startYr - 1}-${String(startYr).slice(-2)}`;
}

export function parseIsoUtc(dateStr: unknown): Date | null {
  if (!dateStr) return null;
  const s = String(dateStr).trim();
  const dt = new Date(s);
  if (!Number.isNaN(dt.getTime())) return dt;
  return null;
}

export function formatPhtTime(isoStr: unknown): string {
  const dt = parseIsoUtc(isoStr);
  if (!dt) return '';
  const formatted = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila',
    month: 'short',
    day: '2-digit',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(dt);
  return `${formatted} PHT`;
}

export function formatPhtDateLabel(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'short',
    day: '2-digit',
    year: 'numeric',
  }).format(dt);
}

export function formatShortDate(ymd: string): string {
  const [y, m, d] = ymd.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'UTC',
    month: 'short',
    day: '2-digit',
  }).format(dt);
}

export function normalizeName(name: unknown): string {
  if (!name) return '';
  const ascii = String(name)
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '');
  return ascii
    .toLowerCase()
    .replace(/\./g, '')
    .replace(/'/g, '')
    .replace(/-/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

export function stripSuffix(normName: string): string {
  return normName
    .split(' ')
    .filter((p) => !SUFFIX_TOKENS.has(p))
    .join(' ');
}

export function canonicalNorm(name: unknown): string {
  const norm = normalizeName(name);
  return PLAYER_ALIASES[norm] ?? norm;
}

export function parseGameDateYmd(dateStr: unknown): string | null {
  if (!dateStr) return null;
  const s = String(dateStr).trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const dt = new Date(s);
  if (Number.isNaN(dt.getTime())) return null;
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function parseMinutes(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (typeof val === 'string' && val.includes(':')) {
    const [m, sec] = val.split(':');
    const mn = Number(m);
    const sn = Number(sec);
    if (Number.isFinite(mn) && Number.isFinite(sn)) return mn + sn / 60;
    return 0;
  }
  const n = Number(val);
  return Number.isFinite(n) ? n : 0;
}

export function parseAmericanOdds(val: unknown): number | null {
  if (val === null || val === undefined || val === '') return null;
  const s = String(val).trim().toUpperCase();
  if (s === 'EVEN' || s === 'EV' || s === 'PK' || s === 'PICK') return 100;
  const n = Math.round(Number(s.replace(/\+/g, '')));
  if (!Number.isFinite(n) || n === 0) return null;
  return n;
}

export function isValidAmericanOdds(val: number | null): val is number {
  return val !== null && (val <= -100 || val >= 100);
}

export function probToFairOdds(probPct: number): number {
  const p = Math.max(1.0, Math.min(99.0, Number(probPct)));
  return p >= 50.0
    ? Math.round(-((p / (100.0 - p)) * 100.0))
    : Math.round(((100.0 - p) / p) * 100.0);
}

export function erf(x: number): number {
  const sign = x >= 0 ? 1 : -1;
  const ax = Math.abs(x);
  const a1 = 0.254829592;
  const a2 = -0.284496736;
  const a3 = 1.421413741;
  const a4 = -1.453152027;
  const a5 = 1.061405429;
  const p = 0.3275911;
  const t = 1.0 / (1.0 + p * ax);
  const y = 1.0 - (((((a5 * t + a4) * t) + a3) * t + a2) * t + a1) * t * Math.exp(-ax * ax);
  return sign * y;
}

export function normalCdf(x: number, mean: number, std: number): number {
  if (std <= 0) return x < mean ? 1.0 : 0.0;
  return 0.5 * (1.0 + erf((x - mean) / (std * Math.sqrt(2.0))));
}

export function poissonCdf(kMax: number, lam: number): number {
  if (lam <= 0 || kMax < 0) return kMax >= 0 ? 1.0 : 0.0;
  let term = Math.exp(-lam);
  let cdf = term;
  for (let k = 1; k <= kMax; k++) {
    term *= lam / k;
    cdf += term;
  }
  return Math.min(Math.max(cdf, 0.0), 1.0);
}

export function poissonOverProb(line: number, lam: number): number {
  if (lam <= 0) return 0.0;
  const kMax = Math.floor(line);
  if (kMax < 0) return 100.0;
  return Math.max(0.0, Math.min(100.0, (1.0 - poissonCdf(kMax, lam)) * 100.0));
}

export function poissonUnderProb(line: number, lam: number): number {
  if (lam <= 0) return 100.0;
  const isInt = Number.isInteger(line);
  const kMax = isInt ? Math.round(line) - 1 : Math.floor(line);
  if (kMax < 0) return 0.0;
  return Math.max(0.0, Math.min(100.0, poissonCdf(kMax, lam) * 100.0));
}

export function calcImpliedProb(americanOdds: number): number {
  const o = Number(americanOdds);
  return o < 0 ? ((-o) / (-o + 100.0)) * 100.0 : (100.0 / (o + 100.0)) * 100.0;
}

export function clamp(val: number, minVal: number, maxVal: number): number {
  return Math.max(minVal, Math.min(maxVal, val));
}

export function roundTo(val: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(val * factor) / factor;
}

export function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
