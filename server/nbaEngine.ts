import {
  CACHE_TTL_MS,
  DEGRADED_TTL_MS,
  ESPN_TO_NBA_ABBR,
  LIVE_TTL_MS,
  NBA_TEAMS,
  NBA_TO_ESPN_ABBR,
  NEWS_TTL_MS,
  PLAYER_ALIASES,
  TEAM_BY_ABBR,
  TEAM_BY_ID,
  TEAM_GEO,
} from './nbaConstants.ts';
import {
  calcImpliedProb,
  canonicalNorm,
  clamp,
  daysBetweenYmd,
  escapeRegex,
  formatPhtDateLabel,
  formatPhtTime,
  formatShortDate,
  getCurrentNbaSeason,
  getDatePartsInTZ,
  getPhtDateStr,
  getPrevNbaSeason,
  isValidAmericanOdds,
  normalCdf,
  normalizeName,
  parseAmericanOdds,
  parseGameDateYmd,
  parseIsoUtc,
  parseMinutes,
  poissonOverProb,
  poissonUnderProb,
  probToFairOdds,
  roundTo,
  shiftYmd,
  stripSuffix,
} from './nbaMath.ts';
import type {
  AccuracyResponse,
  BoxscoreTeamStats,
  DefenderMatchupItem,
  GameBoxscoreEvidence,
  GameNewsAlert,
  GameOddsInfo,
  GamePrediction,
  GradedGame,
  InjuriesResponse,
  InjuryItem,
  NewsArticle,
  NewsResponse,
  PlayerAnalysisResponse,
  PlayerGameLogEntry,
  PlayerListItem,
  StatType,
  TeamListItem,
  TodayGamesResponse,
  TransactionItem,
} from '../src/types/nba.ts';

interface PlayerMetaEntry {
  player_id: number;
  espn_id?: string;
  name: string;
  team_id: number;
  team_abbr: string;
  gp: number;
  ppg: number;
  rpg: number;
  apg: number;
  stl: number;
  blk: number;
  fg3m: number;
  mpg: number;
  plus_minus: number;
  net_rating: number;
  usg_pct: number;
  pie: number;
  deflections: number;
  contested_shots: number;
  rim_deterrence: number;
  def_score: number;
  talent_score: number;
  impact_pts: number;
}

interface PlayerBundle {
  by_id: Map<number, PlayerMetaEntry>;
  by_norm: Map<string, PlayerMetaEntry>;
  by_nosuf: Map<string, PlayerMetaEntry>;
  source: 'nba_api' | 'espn_fallback';
}

interface RawTeamLog {
  date: string | null;
  wl: string;
  pm: number;
  pts: number;
  fg3m: number;
  fg3a: number;
  opp_abbr: string;
  opp_id: number;
  opp_pts: number;
  opp_net: number;
  opp_fg3m: number;
  opp_fg3a: number;
  is_home: boolean;
}

interface H2HGame {
  date: string;
  wl: string;
  pm: number;
  is_home: boolean;
  my_pts: number;
  opp_pts: number;
}

interface TeamStatsEntry {
  team_id: number;
  name: string;
  nickname: string;
  abbr: string;
  ppg: number;
  opp_ppg: number;
  off_rating: number;
  def_rating: number;
  net_rating: number;
  fg3_pct: number;
  fg3a_rate: number;
  ft_pct: number;
  pace: number;
  efg_pct: number;
  opp_efg_pct: number;
  tov_pct: number;
  opp_tov_pct: number;
  oreb_pct: number;
  opp_oreb_pct: number;
  fta_rate: number;
  opp_fta_rate: number;
  hustle_edge: number;
  raw_logs: RawTeamLog[];
  gp: number;
  wins: number;
  losses: number;
  sos: number;
  sos_adj_net: number;
  l12_sos_form: number;
  l8_sos_form: number;
  l5_sos_form: number;
  shooting_luck_adj: number;
  opp_fg3_pct: number;
  l5_net: number;
  l5_record: string;
  l10_net: number;
  l10_record: string;
  l10_ppg: number;
  home_net: number;
  road_net: number;
  clutch_win_pct: number;
  h2h_by_opp: Record<number, H2HGame[]>;
  recent_logs: Array<{ date: string; is_home: boolean; opp_abbr: string }>;
  data_source: 'nba_api' | 'espn_fallback';
}

interface RosterProfile {
  star_name: string;
  star_share: number;
  active_talent: number;
  support_talent: number;
  active_def_sum: number;
  retention: number;
  supporting_net: number;
  best_defender: string;
  best_def_score: number;
  talent_vs_avg: number;
  support_vs_avg: number;
  def_vs_avg: number;
  fragility_pen: number;
}

interface ScheduleEntry {
  dt_utc: Date;
  us_date: string;
  is_home: boolean;
  opp_abbr: string;
}

interface PlayerAppearances {
  by_pid_tid: Map<string, Set<string>>;
  first_by_pid_tid: Map<string, string>;
}

const NBA_HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
  Accept: 'application/json, text/plain, */*',
  'Accept-Language': 'en-US,en;q=0.9',
  Origin: 'https://www.nba.com',
  Referer: 'https://www.nba.com/',
  'x-nba-stats-origin': 'stats',
  'x-nba-stats-token': 'true',
};

const ESPN_HEADERS: Record<string, string> = {
  'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
  Accept: 'application/json, text/plain, */*',
};

const CACHE = {
  team_stats: { time: 0, ttl: CACHE_TTL_MS, data: null as Map<number, TeamStatsEntry> | null },
  player_stats: { time: 0, ttl: CACHE_TTL_MS, data: null as PlayerBundle | null },
  injuries: { time: 0, data: null as InjuriesResponse | null },
  news: { time: 0, data: null as NewsResponse | null },
  official_inj: {
    time: 0,
    data: null as {
      report_url: string | null;
      report_time: string | null;
      not_submitted_teams: Set<number>;
      player_statuses: Map<string, string>;
    } | null,
  },
  player_appearances: { time: 0, data: null as PlayerAppearances | null },
  espn_summary: new Map<string, { dnps: Record<string, Record<string, string>>; closingOdds: GameOddsInfo | null }>(),
  boxscore_evidence: new Map<string, { time: number; isFinal: boolean; data: GameBoxscoreEvidence }>(),
  recent_misses: new Map<number, { time: number; data: Array<{ graded: GradedGame; evidence: GameBoxscoreEvidence | null }> }>(),
  espn_by_date: new Map<string, { time: number; events: any[] }>(),
  matchups: new Map<string, { time: number; data: any[] }>(),
  player_logs: new Map<string, { time: number; data: any[] }>(),
};

const inflight = new Map<string, Promise<any>>();

function singleFlight<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = inflight.get(key);
  if (existing) return existing;
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

async function fetchJson(url: string, headers: Record<string, string>, timeoutMs = 8000): Promise<any> {
  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return res.json();
}

async function fetchText(url: string, headers: Record<string, string>, timeoutMs = 6000): Promise<string> {
  const res = await fetch(url, {
    headers,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status} from ${url}`);
  }
  return res.text();
}

async function fetchNbaEndpoint(endpoint: string, params: Record<string, string | number>, timeoutMs = 8500): Promise<any[]> {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    qs.set(k, String(v));
  }
  const url = `https://stats.nba.com/stats/${endpoint}?${qs.toString()}`;
  const data = await fetchJson(url, NBA_HEADERS, timeoutMs);
  const rs = data?.resultSets?.[0] ?? data?.resultSet;
  if (!rs || !Array.isArray(rs.headers) || !Array.isArray(rs.rowSet)) {
    return [];
  }
  const headers: string[] = rs.headers;
  return rs.rowSet.map((row: any[]) => {
    const obj: Record<string, any> = {};
    for (let i = 0; i < headers.length; i++) {
      obj[headers[i]] = row[i];
    }
    return obj;
  });
}

function lookupPlayerMeta(name: string, bundle: PlayerBundle | null): PlayerMetaEntry | null {
  if (!name || !bundle) return null;
  const norm = normalizeName(name);
  const alias = PLAYER_ALIASES[norm];
  const candidates = [
    [norm, bundle.by_norm] as const,
    [alias, bundle.by_norm] as const,
    [stripSuffix(norm), bundle.by_nosuf] as const,
    [alias ? stripSuffix(alias) : undefined, bundle.by_nosuf] as const,
  ];
  for (const [key, store] of candidates) {
    if (key && store.has(key)) {
      return store.get(key) ?? null;
    }
  }
  return null;
}

function buildPlayerEntry(raw: {
  player_id: number;
  espn_id?: string;
  name: string;
  team_id: number;
  team_abbr: string;
  gp: number;
  ppg: number;
  rpg: number;
  apg: number;
  stl: number;
  blk: number;
  fg3m: number;
  mpg: number;
  plus_minus: number;
  net_rating: number;
  usg_pct: number;
  pie: number;
  ts_pct: number;
  deflections: number;
  contested_shots: number;
  charges_drawn: number;
  loose_balls: number;
  rim_d_fga: number;
  rim_pct_pm: number;
}): PlayerMetaEntry {
  const rimDeterrence =
    raw.rim_d_fga >= 2.0 && raw.rim_pct_pm < 0
      ? Math.min((-raw.rim_pct_pm * 100.0) * Math.min(raw.rim_d_fga / 5.0, 1.4) * 0.32, 4.5)
      : 0.0;

  const defScore =
    raw.stl * 1.35 +
    raw.blk * 1.25 +
    raw.deflections * 0.7 +
    raw.contested_shots * 0.25 +
    raw.charges_drawn * 1.0 +
    raw.loose_balls * 0.35 +
    rimDeterrence;

  const tsBonus = raw.ppg >= 8.0 ? clamp((raw.ts_pct - 0.56) * 20.0, -2.5, 2.5) : 0.0;
  const offScore = raw.ppg * 0.42 + raw.apg * 0.68 + raw.rpg * 0.18 + Math.max(raw.pie, 0.0) * 42.0 + tsBonus;
  const talentScore = roundTo((offScore + defScore) * Math.min(raw.mpg / 28.0, 1.15), 2);

  const gpShrink = raw.gp / (raw.gp + 8.0);
  const minFactor = Math.min(raw.mpg / 32.0, 1.1) ** 1.35;
  const cappedDef = Math.min(defScore, 1.5 + raw.ppg * 0.22);
  const rawInjValue =
    raw.ppg * 0.2 +
    raw.apg * 0.28 +
    cappedDef * 0.3 +
    clamp(raw.net_rating, -8.0, 10.0) * 0.06 * gpShrink;
  const impactPts = roundTo(clamp(rawInjValue * minFactor, 0.25, 7.5), 2);

  return {
    player_id: raw.player_id,
    espn_id: raw.espn_id,
    name: raw.name,
    team_id: raw.team_id,
    team_abbr: raw.team_abbr,
    gp: raw.gp,
    ppg: roundTo(raw.ppg, 2),
    rpg: roundTo(raw.rpg, 2),
    apg: roundTo(raw.apg, 2),
    stl: roundTo(raw.stl, 2),
    blk: roundTo(raw.blk, 2),
    fg3m: roundTo(raw.fg3m, 2),
    mpg: roundTo(raw.mpg, 2),
    plus_minus: raw.plus_minus,
    net_rating: raw.net_rating,
    usg_pct: raw.usg_pct,
    pie: raw.pie,
    deflections: roundTo(raw.deflections, 1),
    contested_shots: roundTo(raw.contested_shots, 1),
    rim_deterrence: roundTo(rimDeterrence, 2),
    def_score: roundTo(defScore, 2),
    talent_score: talentScore,
    impact_pts: impactPts,
  };
}

async function fetchEspnFallbackPlayers(): Promise<PlayerBundle> {
  const by_id = new Map<number, PlayerMetaEntry>();
  const by_norm = new Map<string, PlayerMetaEntry>();
  const by_nosuf = new Map<string, PlayerMetaEntry>();

  try {
    const url =
      'https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/statistics/byathlete?region=us&lang=en&contentorigin=espn&isqualified=false&page=1&limit=492&sort=offensive.avgPoints:desc';
    const data = await fetchJson(url, ESPN_HEADERS, 9000);
    const topCategoryNames = new Map<string, string[]>();
    for (const tc of data?.categories ?? []) {
      if (tc?.name && Array.isArray(tc?.names)) {
        topCategoryNames.set(String(tc.name), tc.names.map(String));
      }
    }
    const athletes: any[] = data?.athletes ?? [];

    for (const item of athletes) {
      const ath = item.athlete ?? {};
      const espnId = String(ath.id ?? '');
      const numericId = Number(espnId) || 0;
      const name = String(ath.displayName ?? ath.fullName ?? '').trim();
      if (!name || !numericId) continue;

      const rawAbbr = String(
        ath.teams?.[0]?.abbreviation ?? ath.team?.abbreviation ?? ath.teamShortName ?? ''
      ).toUpperCase();
      const abbr = ESPN_TO_NBA_ABBR[rawAbbr] ?? rawAbbr;
      const tInfo = TEAM_BY_ABBR.get(abbr);
      if (!tInfo) continue;

      const catMap = new Map<string, Map<string, number>>();
      for (const cat of item.categories ?? []) {
        const catName = String(cat.name ?? '');
        const names: string[] = Array.isArray(cat.names) ? cat.names : topCategoryNames.get(catName) ?? [];
        const vals: number[] = cat.values ?? [];
        const m = new Map<string, number>();
        for (let i = 0; i < names.length; i++) {
          m.set(names[i], Number(vals[i] ?? 0));
        }
        catMap.set(catName, m);
      }

      const gen = catMap.get('general') ?? new Map<string, number>();
      const off = catMap.get('offensive') ?? new Map<string, number>();
      const def = catMap.get('defensive') ?? new Map<string, number>();

      const gp = Math.round(gen.get('gamesPlayed') ?? 0);
      const mpg = gen.get('avgMinutes') ?? 0;
      const ppg = off.get('avgPoints') ?? 0;
      const rpg = gen.get('avgRebounds') ?? 0;
      const apg = off.get('avgAssists') ?? 0;
      const stl = def.get('avgSteals') ?? 0;
      const blk = def.get('avgBlocks') ?? 0;
      const fg3m = off.get('avgThreePointFieldGoalsMade') ?? 0;
      const fga = off.get('avgFieldGoalsAttempted') ?? 0;
      const fta = off.get('avgFreeThrowsAttempted') ?? 0;
      const rawPm = gen.get('plusMinus') ?? 0;
      const pm = gp > 0 && Math.abs(rawPm) > 25 ? rawPm / gp : rawPm;
      const fgPct = (off.get('fieldGoalPct') ?? 46) / 100;
      const tsDenom = 2 * (fga + 0.44 * fta);
      const tsPct = tsDenom > 1.0 ? clamp(ppg / tsDenom, 0.46, 0.72) : clamp(fgPct + 0.08 + fg3m * 0.012, 0.48, 0.68);

      const entry = buildPlayerEntry({
        player_id: numericId,
        espn_id: espnId,
        name,
        team_id: tInfo.id,
        team_abbr: tInfo.abbr,
        gp,
        ppg,
        rpg,
        apg,
        stl,
        blk,
        fg3m,
        mpg,
        plus_minus: roundTo(pm, 2),
        net_rating: roundTo(pm, 2),
        usg_pct: clamp(0.14 + ppg * 0.0045, 0.12, 0.36),
        pie: clamp(0.05 + (ppg * 0.002 + rpg * 0.0015 + apg * 0.0025), 0.04, 0.22),
        ts_pct: tsPct,
        deflections: stl * 1.8,
        contested_shots: blk * 2.5 + 3.0,
        charges_drawn: 0.05,
        loose_balls: 0.5,
        rim_d_fga: blk * 2.2,
        rim_pct_pm: blk >= 1.0 ? -0.04 : 0.0,
      });

      by_id.set(entry.player_id, entry);
      const nk = normalizeName(entry.name);
      by_norm.set(nk, entry);
      by_nosuf.set(stripSuffix(nk), entry);
    }
  } catch {
    // Ignore if ESPN byathlete fails
  }

  return { by_id, by_norm, by_nosuf, source: 'espn_fallback' };
}

export async function fetchAllPlayerStats(): Promise<PlayerBundle> {
  return singleFlight('player_stats', async () => {
    const nowTs = Date.now();
    const cached = CACHE.player_stats.data;
    if (cached && nowTs - CACHE.player_stats.time < CACHE.player_stats.ttl) {
      return cached;
    }

    const season = getCurrentNbaSeason();
    let rows: any[] = [];
    let nbaOk = false;

    try {
      rows = await fetchNbaEndpoint(
        'leaguedashplayerstats',
        { Season: season, PerMode: 'PerGame', MeasureType: 'Base', SeasonType: 'Regular Season' },
        8000
      );
      if (rows.length > 0) nbaOk = true;
    } catch {
      nbaOk = false;
    }

    if (!nbaOk) {
      const fallback = await fetchEspnFallbackPlayers();
      if (fallback.by_id.size > 0) {
        CACHE.player_stats = { time: nowTs, ttl: CACHE_TTL_MS, data: fallback };
        return fallback;
      }
      if (cached) return cached;
      return fallback;
    }

    let degraded = false;
    const safeMap = async (fn: () => Promise<any[]>, keyFn: (r: any) => any) => {
      try {
        const res = await fn();
        const m = new Map<any, any>();
        for (const r of res) {
          const k = keyFn(r);
          if (k) m.set(k, r);
        }
        return m;
      } catch {
        degraded = true;
        return new Map<any, any>();
      }
    };

    const [l10Map, advMap, hustleMap, rimDefMap] = await Promise.all([
      safeMap(
        () => fetchNbaEndpoint('leaguedashplayerstats', { Season: season, LastNGames: 10, PerMode: 'PerGame', SeasonType: 'Regular Season' }, 7000),
        (r) => r.PLAYER_ID
      ),
      safeMap(
        () => fetchNbaEndpoint('leaguedashplayerstats', { Season: season, MeasureType: 'Advanced', PerMode: 'PerGame', SeasonType: 'Regular Season' }, 7000),
        (r) => r.PLAYER_ID
      ),
      safeMap(
        () => fetchNbaEndpoint('leaguehustlestatsplayer', { Season: season, PerMode: 'PerGame', SeasonType: 'Regular Season' }, 7000),
        (r) => r.PLAYER_ID
      ),
      safeMap(
        () => fetchNbaEndpoint('leaguedashptdefend', { Season: season, DefenseCategory: 'Less Than 6Ft', PerMode: 'PerGame', SeasonType: 'Regular Season' }, 7000),
        (r) => r.CLOSE_DEF_PERSON_ID || r.PLAYER_ID
      ),
    ]);

    const by_id = new Map<number, PlayerMetaEntry>();
    const by_norm = new Map<string, PlayerMetaEntry>();
    const by_nosuf = new Map<string, PlayerMetaEntry>();

    for (const r of rows) {
      const pid = Number(r.PLAYER_ID);
      const l10 = l10Map.get(pid) ?? {};
      const adv = advMap.get(pid) ?? {};
      const hus = hustleMap.get(pid) ?? {};
      const rim = rimDefMap.get(pid) ?? {};

      const gp = Number(r.GP ?? 0) || 0;
      const l10Gp = Number(l10.GP ?? 0) || 0;
      const l10W = Math.min(l10Gp / 10.0, 1.0) * 0.35;

      const blend = (col: string) => {
        const sVal = Number(r[col] ?? 0) || 0;
        const lVal = Number(l10[col] ?? sVal) || sVal;
        return sVal * (1.0 - l10W) + lVal * l10W;
      };

      const entry = buildPlayerEntry({
        player_id: pid,
        name: String(r.PLAYER_NAME),
        team_id: Number(r.TEAM_ID),
        team_abbr: String(r.TEAM_ABBREVIATION),
        gp,
        ppg: blend('PTS'),
        rpg: blend('REB'),
        apg: blend('AST'),
        stl: blend('STL'),
        blk: blend('BLK'),
        fg3m: blend('FG3M'),
        mpg: blend('MIN'),
        plus_minus: Number(r.PLUS_MINUS ?? 0) || 0,
        net_rating: Number(adv.NET_RATING ?? r.PLUS_MINUS ?? 0) || 0,
        usg_pct: Number(adv.USG_PCT ?? 0.18) || 0.18,
        pie: Number(adv.PIE ?? 0.08) || 0.08,
        ts_pct: Number(adv.TS_PCT ?? 0.56) || 0.56,
        deflections: Number(hus.DEFLECTIONS ?? 0) || 0,
        contested_shots: Number(hus.CONTESTED_SHOTS ?? 0) || 0,
        charges_drawn: Number(hus.CHARGES_DRAWN ?? 0) || 0,
        loose_balls: Number(hus.LOOSE_BALLS_RECOVERED ?? 0) || 0,
        rim_d_fga: Number(rim.D_FGA ?? 0) || 0,
        rim_pct_pm: Number(rim.PCT_PLUSMINUS ?? 0) || 0,
      });

      by_id.set(pid, entry);
      const nk = normalizeName(entry.name);
      by_norm.set(nk, entry);
      by_nosuf.set(stripSuffix(nk), entry);
    }

    const bundle: PlayerBundle = { by_id, by_norm, by_nosuf, source: 'nba_api' };
    CACHE.player_stats = {
      time: nowTs,
      ttl: degraded ? DEGRADED_TTL_MS : CACHE_TTL_MS,
      data: bundle,
    };
    return bundle;
  });
}

export async function fetchPlayerGameAppearances(): Promise<PlayerAppearances> {
  return singleFlight('player_appearances', async () => {
    const nowTs = Date.now();
    const cached = CACHE.player_appearances.data;
    if (cached && nowTs - CACHE.player_appearances.time < CACHE_TTL_MS) {
      return cached;
    }

    const season = getCurrentNbaSeason();
    const by_pid_tid = new Map<string, Set<string>>();
    const first_by_pid_tid = new Map<string, string>();

    try {
      const rows = await fetchNbaEndpoint(
        'leaguegamelog',
        { Season: season, PlayerOrTeam: 'P', SeasonType: 'Regular Season' },
        8000
      );
      for (const r of rows) {
        const pid = r.PLAYER_ID;
        const tid = r.TEAM_ID;
        const gd = parseGameDateYmd(r.GAME_DATE);
        if (pid && tid && gd && parseMinutes(r.MIN) > 0) {
          const key = `${pid}:${tid}`;
          let set = by_pid_tid.get(key);
          if (!set) {
            set = new Set<string>();
            by_pid_tid.set(key, set);
          }
          set.add(gd);
        }
      }
      for (const [k, dates] of by_pid_tid.entries()) {
        const sorted = Array.from(dates).sort();
        if (sorted.length > 0) first_by_pid_tid.set(k, sorted[0]);
      }
      const payload = { by_pid_tid, first_by_pid_tid };
      if (rows.length > 0) {
        CACHE.player_appearances = { time: nowTs, data: payload };
      }
      return payload;
    } catch {
      return cached ?? { by_pid_tid, first_by_pid_tid };
    }
  });
}

async function fetchOfficialNbaInjuryStatus() {
  return singleFlight('official_inj', async () => {
    const nowTs = Date.now();
    const cached = CACHE.official_inj.data;
    if (cached && nowTs - CACHE.official_inj.time < CACHE_TTL_MS) {
      return cached;
    }

    const season = getCurrentNbaSeason();
    const pageUrl = `https://official.nba.com/nba-injury-report-${season}-season/`;
    const result = {
      report_url: null as string | null,
      report_time: null as string | null,
      not_submitted_teams: new Set<number>(),
      player_statuses: new Map<string, string>(),
    };

    try {
      const html = await fetchText(pageUrl, ESPN_HEADERS, 4500);
      const matches = html.match(/https:\/\/ak-static\.cms\.nba\.com\/referee\/injury\/Injury-Report_[^"'\s<>]+\.pdf/g);
      if (matches && matches.length > 0) {
        const latestPdf = matches[matches.length - 1];
        result.report_url = latestPdf;
        const m = latestPdf.match(/Injury-Report_(\d{4}-\d{2}-\d{2})_(\d{2}(?:_\d{2})?[AP]M)\.pdf/);
        if (m) {
          result.report_time = `${m[1]} ${m[2].replace('_', ':')} ET`;
        }
      }
    } catch {
      // Optional official report metadata
    }

    CACHE.official_inj = { time: nowTs, data: result };
    return result;
  });
}

function extractPickcenterOdds(raw: any): GameOddsInfo | null {
  const pc = Array.isArray(raw?.pickcenter) ? raw.pickcenter[0] : null;
  if (!pc || typeof pc !== 'object') return null;
  const homeSpreadRaw = pc?.pointSpread?.home?.close?.line ?? pc?.pointSpread?.home?.open?.line ?? null;
  const hMl =
    parseAmericanOdds(pc?.homeTeamOdds?.moneyLine) ??
    parseAmericanOdds(pc?.moneyline?.home?.close?.odds ?? pc?.moneyline?.home?.open?.odds);
  const aMl =
    parseAmericanOdds(pc?.awayTeamOdds?.moneyLine) ??
    parseAmericanOdds(pc?.moneyline?.away?.close?.odds ?? pc?.moneyline?.away?.open?.odds);
  const detailsStr = pc.details ? String(pc.details) : null;
  const ouVal = typeof pc.overUnder === 'number' ? pc.overUnder : null;
  if (!detailsStr && homeSpreadRaw === null && hMl === null && aMl === null) return null;
  return {
    spread: detailsStr,
    over_under: ouVal,
    home_ml: hMl,
    away_ml: aMl,
    home_spread_line: homeSpreadRaw !== null && homeSpreadRaw !== undefined ? String(homeSpreadRaw) : null,
  };
}

async function fetchEspnGameSummaryData(
  gameId: string
): Promise<{ dnps: Record<string, Record<string, string>>; closingOdds: GameOddsInfo | null }> {
  if (!gameId) return { dnps: {}, closingOdds: null };
  const existing = CACHE.espn_summary.get(gameId);
  if (existing) return existing;

  const outByAbbr: Record<string, Record<string, string>> = {};
  let closingOdds: GameOddsInfo | null = null;
  try {
    const raw = await fetchJson(
      `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${gameId}`,
      ESPN_HEADERS,
      5000
    );
    for (const tBlk of raw?.boxscore?.players ?? []) {
      const rawAbbr = String(tBlk?.team?.abbreviation ?? '').toUpperCase();
      const nbaAbbr = ESPN_TO_NBA_ABBR[rawAbbr] ?? rawAbbr;
      const dnpMap = (outByAbbr[nbaAbbr] ??= {});
      for (const statGrp of tBlk?.statistics ?? []) {
        for (const ath of statGrp?.athletes ?? []) {
          if (!ath?.didNotPlay) continue;
          const reason = String(ath?.reason ?? '').trim();
          const rLow = reason.toLowerCase();
          if (rLow.includes('coach') || rLow === 'dnp - cd' || rLow === 'cd') continue;
          const pName = String(ath?.athlete?.displayName ?? '').trim();
          if (pName) {
            const canonP = canonicalNorm(pName);
            dnpMap[canonP] = reason || 'Did Not Play (ESPN Boxscore)';
            dnpMap[stripSuffix(canonP)] = reason || 'Did Not Play (ESPN Boxscore)';
          }
        }
      }
    }

    closingOdds = extractPickcenterOdds(raw);
  } catch {
    // Ignore summary errors
  }

  const entry = { dnps: outByAbbr, closingOdds };
  if (Object.keys(outByAbbr).length > 0 || closingOdds !== null) {
    CACHE.espn_summary.set(gameId, entry);
    if (CACHE.espn_summary.size > 300) {
      const firstKey = CACHE.espn_summary.keys().next().value;
      if (firstKey) CACHE.espn_summary.delete(firstKey);
    }
  }
  return entry;
}

function emptyTeamBoxscoreStats(): BoxscoreTeamStats {
  return {
    fg: '0-0',
    fg_pct: '0%',
    three_pt: '0-0',
    three_pct: '0%',
    ft: '0-0',
    ft_pct: '0%',
    rebounds: '0',
    orb: '0',
    assists: '0',
    turnovers: '0',
    turnover_pts: '0',
    steals: '0',
    blocks: '0',
    paint_pts: '0',
    fast_break_pts: '0',
    bench_pts: 0,
    largest_lead: '0',
  };
}

export async function fetchGameBoxscoreEvidence(
  gameId: string,
  isFinal = true
): Promise<GameBoxscoreEvidence | null> {
  if (!gameId) return null;
  const cached = CACHE.boxscore_evidence.get(gameId);
  if (cached) {
    if (cached.isFinal || Date.now() - cached.time < 60_000) {
      return cached.data;
    }
  }

  return singleFlight(`boxscore:${gameId}`, async () => {
    try {
      const raw = await fetchJson(
        `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/summary?event=${encodeURIComponent(gameId)}`,
        ESPN_HEADERS,
        5500
      );

      const comp = raw?.header?.competitions?.[0];
      const competitors: any[] = comp?.competitors ?? [];
      const homeComp = competitors.find((c) => c?.homeAway === 'home') ?? competitors[0];
      const awayComp = competitors.find((c) => c?.homeAway === 'away') ?? competitors[1];
      if (!homeComp || !awayComp) return null;

      const normAbbr = (rawAb: unknown) => {
        const up = String(rawAb ?? '').toUpperCase();
        return ESPN_TO_NBA_ABBR[up] ?? up;
      };

      const awayAbbr = normAbbr(awayComp?.team?.abbreviation);
      const homeAbbr = normAbbr(homeComp?.team?.abbreviation);
      const awayScore = String(awayComp?.score ?? '0');
      const homeScore = String(homeComp?.score ?? '0');
      const awayQuarters = (awayComp?.linescores ?? []).map((q: any) => String(q?.displayValue ?? '0'));
      const homeQuarters = (homeComp?.linescores ?? []).map((q: any) => String(q?.displayValue ?? '0'));

      const statsByAbbr: Record<string, BoxscoreTeamStats> = {
        [awayAbbr]: emptyTeamBoxscoreStats(),
        [homeAbbr]: emptyTeamBoxscoreStats(),
      };
      let leadChanges = '0';

      for (const tBlk of raw?.boxscore?.teams ?? []) {
        const ab = normAbbr(tBlk?.team?.abbreviation);
        const target = (statsByAbbr[ab] ??= emptyTeamBoxscoreStats());
        for (const st of tBlk?.statistics ?? []) {
          const name = String(st?.name ?? '');
          const val = String(st?.displayValue ?? '0');
          if (name === 'fieldGoalsMade-fieldGoalsAttempted') target.fg = val;
          else if (name === 'fieldGoalPct') target.fg_pct = `${val}%`;
          else if (name === 'threePointFieldGoalsMade-threePointFieldGoalsAttempted') target.three_pt = val;
          else if (name === 'threePointFieldGoalPct') target.three_pct = `${val}%`;
          else if (name === 'freeThrowsMade-freeThrowsAttempted') target.ft = val;
          else if (name === 'freeThrowPct') target.ft_pct = `${val}%`;
          else if (name === 'totalRebounds') target.rebounds = val;
          else if (name === 'offensiveRebounds') target.orb = val;
          else if (name === 'assists') target.assists = val;
          else if (name === 'totalTurnovers') target.turnovers = val;
          else if (name === 'turnoverPoints') target.turnover_pts = val;
          else if (name === 'steals') target.steals = val;
          else if (name === 'blocks') target.blocks = val;
          else if (name === 'pointsInPaint') target.paint_pts = val;
          else if (name === 'fastBreakPoints') target.fast_break_pts = val;
          else if (name === 'largestLead') target.largest_lead = val;
          else if (name === 'leadChanges') leadChanges = val;
        }
      }

      const topPerformers: Record<string, string[]> = { [awayAbbr]: [], [homeAbbr]: [] };
      const dnpsByAbbr: Record<string, string[]> = { [awayAbbr]: [], [homeAbbr]: [] };
      const summaryOutByAbbr: Record<string, Record<string, string>> = {};

      for (const pBlk of raw?.boxscore?.players ?? []) {
        const ab = normAbbr(pBlk?.team?.abbreviation);
        const performers: Array<{ pts: number; line: string }> = [];
        const dnps: string[] = [];
        let benchPts = 0;

        for (const statGrp of pBlk?.statistics ?? []) {
          const keys: string[] = statGrp?.keys ?? [];
          const keyIdx = new Map(keys.map((k, i) => [k, i]));
          const getStat = (stats: string[], key: string) => {
            const idx = keyIdx.get(key);
            return idx !== undefined ? String(stats[idx] ?? '0') : '0';
          };

          for (const ath of statGrp?.athletes ?? []) {
            const pName = String(ath?.athlete?.displayName ?? '').trim();
            if (!pName) continue;

            if (ath?.didNotPlay) {
              const reason = String(ath?.reason ?? '').trim();
              const rLow = reason.toLowerCase();
              if (!rLow.includes('coach') && rLow !== 'dnp - cd' && rLow !== 'cd') {
                const label = reason || 'DNP (Injury/Out)';
                dnps.push(`${pName} (${label})`);
                const dnpMap = (summaryOutByAbbr[ab] ??= {});
                const canonP = canonicalNorm(pName);
                dnpMap[canonP] = label;
                dnpMap[stripSuffix(canonP)] = label;
              }
              continue;
            }

            const stats: string[] = ath?.stats ?? [];
            if (stats.length === 0) continue;
            const pts = Number(getStat(stats, 'points')) || 0;
            const reb = Number(getStat(stats, 'rebounds')) || 0;
            const ast = Number(getStat(stats, 'assists')) || 0;
            const fg = getStat(stats, 'fieldGoalsMade-fieldGoalsAttempted');
            const three = getStat(stats, 'threePointFieldGoalsMade-threePointFieldGoalsAttempted');
            const pm = getStat(stats, 'plusMinus');

            if (ath?.starter === false) {
              benchPts += pts;
            }

            performers.push({
              pts,
              line: `${pName} ${pts}p/${reb}r/${ast}a (${fg} FG, ${three} 3PT, ${pm} +/-)`,
            });
          }
        }

        if (statsByAbbr[ab]) {
          statsByAbbr[ab].bench_pts = benchPts;
        }
        performers.sort((a, b) => b.pts - a.pts);
        topPerformers[ab] = performers.slice(0, 3).map((p) => p.line);
        dnpsByAbbr[ab] = dnps.slice(0, 6);
      }

      if ((Object.keys(summaryOutByAbbr).length > 0 || raw?.pickcenter?.[0]) && !CACHE.espn_summary.has(gameId)) {
        CACHE.espn_summary.set(gameId, {
          dnps: summaryOutByAbbr,
          closingOdds: extractPickcenterOdds(raw),
        });
      }

      const evidence: GameBoxscoreEvidence = {
        game_id: String(gameId),
        away_abbr: awayAbbr,
        home_abbr: homeAbbr,
        away_score: awayScore,
        home_score: homeScore,
        quarters: {
          away: awayQuarters,
          home: homeQuarters,
        },
        lead_changes: leadChanges,
        team_stats: {
          away: statsByAbbr[awayAbbr] ?? emptyTeamBoxscoreStats(),
          home: statsByAbbr[homeAbbr] ?? emptyTeamBoxscoreStats(),
        },
        top_performers: {
          away: topPerformers[awayAbbr] ?? [],
          home: topPerformers[homeAbbr] ?? [],
        },
        dnps: {
          away: dnpsByAbbr[awayAbbr] ?? [],
          home: dnpsByAbbr[homeAbbr] ?? [],
        },
      };

      const stateCompleted = Boolean(comp?.status?.type?.completed) || comp?.status?.type?.state === 'post' || isFinal;
      CACHE.boxscore_evidence.set(gameId, {
        time: Date.now(),
        isFinal: stateCompleted,
        data: evidence,
      });
      if (CACHE.boxscore_evidence.size > 200) {
        const firstKey = CACHE.boxscore_evidence.keys().next().value;
        if (firstKey) CACHE.boxscore_evidence.delete(firstKey);
      }

      return evidence;
    } catch {
      return null;
    }
  });
}

function resolveTeamMetaFromName(teamName: string): { id: number | null; nickname: string } {
  if (!teamName) return { id: null, nickname: '' };
  const low = teamName.toLowerCase().trim();
  for (const t of NBA_TEAMS) {
    if (t.full_name.toLowerCase() === low || t.nickname.toLowerCase() === low) {
      return { id: t.id, nickname: t.nickname.toLowerCase() };
    }
  }
  if (low.includes('clippers')) {
    const t = TEAM_BY_ABBR.get('LAC');
    if (t) return { id: t.id, nickname: t.nickname.toLowerCase() };
  }
  if (low.includes('blazers')) {
    const t = TEAM_BY_ABBR.get('POR');
    if (t) return { id: t.id, nickname: t.nickname.toLowerCase() };
  }
  const lastTok = low.split(/\s+/).pop() ?? '';
  for (const t of NBA_TEAMS) {
    if (t.nickname.toLowerCase() === lastTok || t.nickname.toLowerCase().includes(lastTok)) {
      return { id: t.id, nickname: t.nickname.toLowerCase() };
    }
  }
  return { id: null, nickname: lastTok };
}

export async function fetchInjuries(): Promise<InjuriesResponse> {
  return singleFlight('injuries', async () => {
    const nowTs = Date.now();
    const cached = CACHE.injuries.data;
    if (cached && nowTs - CACHE.injuries.time < CACHE_TTL_MS) {
      return cached;
    }

    let playerBundle: PlayerBundle | null = null;
    try {
      playerBundle = await fetchAllPlayerStats();
    } catch {
      if (cached) return cached;
    }

    const officialInfo = await fetchOfficialNbaInjuryStatus();
    const injuriesList: InjuryItem[] = [];

    try {
      const raw = await fetchJson(
        'https://site.api.espn.com/apis/site/v2/sports/basketball/nba/injuries',
        ESPN_HEADERS,
        8000
      );

      const seenPlayers = new Set<string>();
      const seenPids = new Set<number>();

      for (const teamEntry of raw?.injuries ?? []) {
        const teamName = String(teamEntry?.displayName ?? 'Unknown').trim();
        const { id: resolvedTid, nickname: resolvedNick } = resolveTeamMetaFromName(teamName);

        for (const item of teamEntry?.injuries ?? []) {
          const athlete = item?.athlete ?? {};
          const pName = String(athlete?.displayName ?? 'Unknown').trim();
          const pInfo = lookupPlayerMeta(pName, playerBundle);
          const canonP = canonicalNorm(pInfo?.name ?? pName);
          const nosufP = stripSuffix(canonP);

          const offSt = officialInfo.player_statuses.get(canonP) ?? officialInfo.player_statuses.get(nosufP);
          const finalStatus = offSt ?? item?.status ?? 'Questionable';
          seenPlayers.add(canonP);
          seenPlayers.add(nosufP);
          if (pInfo?.player_id) seenPids.add(pInfo.player_id);

          injuriesList.push({
            player_id: pInfo?.player_id ?? null,
            team: teamName,
            team_nickname: resolvedNick,
            player: pName,
            norm_player: canonP,
            position: String(athlete?.position?.abbreviation ?? ''),
            status: finalStatus,
            source: offSt ? 'NBA Official + ESPN' : 'ESPN',
            ppg: pInfo?.ppg ?? 0.0,
            rpg: pInfo?.rpg ?? 0.0,
            apg: pInfo?.apg ?? 0.0,
            fg3m: pInfo?.fg3m ?? 0.0,
            gp: pInfo?.gp ?? 0,
            impact_pts: pInfo?.impact_pts ?? 0.4,
            def_score: pInfo?.def_score ?? 0.0,
            team_id: pInfo?.team_id ?? resolvedTid,
            details: String(item?.shortComment || item?.longComment || ''),
          });
        }
      }

      const result: InjuriesResponse = {
        error: null,
        injuries: injuriesList,
        official_meta: {
          report_url: officialInfo.report_url,
          report_time: officialInfo.report_time,
          not_submitted_team_ids: Array.from(officialInfo.not_submitted_teams),
        },
      };
      if (playerBundle) {
        CACHE.injuries = { time: nowTs, data: result };
      }
      return result;
    } catch (e: any) {
      if (cached) return cached;
      return {
        error: String(e?.message ?? e),
        injuries: [],
        official_meta: { report_url: null, report_time: null, not_submitted_team_ids: [] },
      };
    }
  });
}

function tagNewsText(text: string): string[] {
  const low = text.toLowerCase();
  const rules: Array<[string, RegExp[]]> = [
    ['OUT / INJURY', [/\bruled out\b/, /\bwill not play\b/, /\bout for\b/, /\bout indefinitely\b/, /\bsidelined\b/, /\bsurgery\b/, /\btorn\b/, /\bfracture\b/, /\bknock him out\b/, /\bmiss the next\b/]],
    ['MINUTES LIMIT', [/\bminutes restriction\b/, /\bminute limit\b/, /\bminutes limit\b/, /\blimited minutes\b/, /\bramp up\b/]],
    ['STATUS WATCH', [/\bquestionable\b/, /\bdoubtful\b/, /\bgame-time decision\b/, /\bgtd\b/]],
    ['RETURNING / AVAILABLE', [/\bwill play\b/, /\bexpected to play\b/, /\bexpected back\b/, /\bback vs\b/, /\bback against\b/, /\bcleared to play\b/, /\breturns\b/, /\breturn tonight\b/, /\blikely to play\b/, /\bupgraded to\b/]],
    ['LINEUP', [/\bwill start\b/, /\bstarting lineup\b/, /\bmove to the bench\b/, /\binserted into\b/]],
    ['REST', [/\brest\b/, /\bresting\b/, /\bload management\b/, /\binjury management\b/]],
    ['TRANSACTION', [/\btraded\b/, /\bacquires\b/, /\bacquiring\b/, /\btrade for\b/, /\bwaived\b/, /\bsigned\b/, /\b10-day\b/, /\bassigned\b/, /\brecalled\b/]],
  ];

  const tags = rules
    .filter(([, pats]) => pats.some((p) => p.test(low)))
    .map(([tag]) => tag);

  if (!tags.includes('RETURNING / AVAILABLE')) {
    if ((/\bavailable\b/.test(low) && !low.includes('unavailable')) || (low.includes('expect ') && low.includes(' back'))) {
      tags.push('RETURNING / AVAILABLE');
    }
  }
  return tags.length > 0 ? tags : ['NEWS'];
}

function decodeXmlEntities(str: string): string {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRssItems(xmlText: string): Array<{ title: string; description: string; link: string; pubDate: string }> {
  const items: Array<{ title: string; description: string; link: string; pubDate: string }> = [];
  const itemMatches = xmlText.match(/<item\b[\s\S]*?<\/item>/gi) ?? [];
  for (const block of itemMatches.slice(0, 20)) {
    const extract = (tag: string) => {
      const m = block.match(new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, 'i'));
      return m ? decodeXmlEntities(m[1]) : '';
    };
    items.push({
      title: extract('title'),
      description: extract('description'),
      link: extract('link'),
      pubDate: extract('pubDate'),
    });
  }
  return items;
}

export async function fetchNbaNews(): Promise<NewsResponse> {
  return singleFlight('news', async () => {
    const nowTs = Date.now();
    const cached = CACHE.news.data;
    if (cached && nowTs - CACHE.news.time < NEWS_TTL_MS) {
      return cached;
    }

    const notablePlayers: Array<{ pat: RegExp; disp: string; tid: number; abbr: string }> = [];
    try {
      const pb = await fetchAllPlayerStats();
      for (const p of pb.by_id.values()) {
        if (p.mpg >= 15.0 || p.ppg >= 8.0) {
          const np = normalizeName(p.name);
          if (np.length >= 4) {
            notablePlayers.push({
              pat: new RegExp(`\\b${escapeRegex(np)}\\b`),
              disp: p.name,
              tid: p.team_id,
              abbr: p.team_abbr,
            });
          }
        }
      }
      for (const [aliasK, targetK] of Object.entries(PLAYER_ALIASES)) {
        const p = pb.by_norm.get(targetK);
        if (p) {
          const ak = normalizeName(aliasK);
          notablePlayers.push({
            pat: new RegExp(`\\b${escapeRegex(ak)}\\b`),
            disp: p.name,
            tid: p.team_id,
            abbr: p.team_abbr,
          });
        }
      }
    } catch {
      // Optional enrichment
    }

    const articles: NewsArticle[] = [];
    const seenTitles = new Set<string>();
    const alertTags = new Set(['OUT / INJURY', 'MINUTES LIMIT', 'STATUS WATCH', 'RETURNING / AVAILABLE', 'LINEUP', 'REST']);

    const addArticle = (title?: string, summary?: string, source = 'ESPN NBA', url = '', published = '') => {
      const tClean = (title ?? '').trim();
      const key = normalizeName(tClean).slice(0, 80);
      if (!tClean || seenTitles.has(key)) return;
      seenTitles.add(key);

      const blob = `${tClean} ${summary ?? ''}`;
      const blobLow = blob.toLowerCase();
      const blobNorm = normalizeName(blob);

      const matchedTids = new Set<number>();
      const matchedAbbrs = new Set<string>();
      for (const t of NBA_TEAMS) {
        if (
          blobLow.includes(t.full_name.toLowerCase()) ||
          new RegExp(`\\b${escapeRegex(t.nickname)}\\b`, 'i').test(blob) ||
          new RegExp(`\\b${escapeRegex(t.abbr)}\\b`).test(blob)
        ) {
          matchedTids.add(t.id);
          matchedAbbrs.add(t.abbr);
        }
      }

      const matchedPlayers: string[] = [];
      const seenP = new Set<string>();
      for (const np of notablePlayers) {
        if (!seenP.has(np.disp) && np.pat.test(blobNorm)) {
          seenP.add(np.disp);
          matchedPlayers.push(np.disp);
          matchedTids.add(np.tid);
          matchedAbbrs.add(np.abbr);
        }
      }

      const tags = tagNewsText(blob);
      articles.push({
        title: tClean,
        summary: (summary ?? '').trim().slice(0, 260),
        source,
        url,
        published,
        pht_time: published ? formatPhtTime(published) : '',
        tags,
        team_ids: Array.from(matchedTids),
        team_abbrs: Array.from(matchedAbbrs).sort(),
        players: matchedPlayers.slice(0, 4),
        is_alert: tags.some((tag) => alertTags.has(tag)),
      });
    };

    const rssSources: Array<[string, string]> = [
      ['ESPN RSS', 'https://www.espn.com/espn/rss/nba/news'],
      ['Yahoo Sports NBA', 'https://sports.yahoo.com/nba/rss/'],
      ['CBS Sports NBA', 'https://www.cbssports.com/rss/headlines/nba/'],
    ];

    const [espnNewsRes, espnTxRes, ...rssResults] = await Promise.allSettled([
      fetchJson('https://site.api.espn.com/apis/site/v2/sports/basketball/nba/news?limit=35', ESPN_HEADERS, 7000),
      fetchJson('https://site.api.espn.com/apis/site/v2/sports/basketball/nba/transactions?limit=25', ESPN_HEADERS, 6000),
      ...rssSources.map(([, u]) => fetchText(u, ESPN_HEADERS, 6000)),
    ]);

    if (espnNewsRes.status === 'fulfilled') {
      for (const item of espnNewsRes.value?.articles ?? []) {
        addArticle(
          item?.headline,
          item?.description,
          'ESPN NBA',
          item?.links?.web?.href ?? '',
          item?.published ?? ''
        );
      }
    }

    rssResults.forEach((res, idx) => {
      if (res.status === 'fulfilled' && res.value) {
        const srcName = rssSources[idx][0];
        for (const item of parseRssItems(res.value)) {
          addArticle(item.title, item.description, srcName, item.link, item.pubDate);
        }
      }
    });

    const transactions: TransactionItem[] = [];
    if (espnTxRes.status === 'fulfilled') {
      for (const tx of espnTxRes.value?.transactions ?? []) {
        const desc = String(tx?.description ?? '').trim();
        if (desc) {
          const rawAbbr = String(tx?.team?.abbreviation ?? '').toUpperCase();
          transactions.push({
            team: String(tx?.team?.displayName ?? ''),
            abbr: ESPN_TO_NBA_ABBR[rawAbbr] ?? rawAbbr,
            description: desc,
            date: formatPhtTime(tx?.date) || String(tx?.date ?? ''),
          });
        }
      }
    }

    const payload: NewsResponse = {
      articles: articles.slice(0, 55),
      transactions: transactions.slice(0, 20),
      error: null,
    };
    CACHE.news = { time: nowTs, data: payload };
    return payload;
  });
}

function extractNewsSignals(newsData: NewsResponse) {
  const minLimit = new Set<string>();
  const returning = new Set<string>();
  const nowMs = Date.now();
  for (const art of newsData.articles) {
    const pubDt = parseIsoUtc(art.published);
    if (pubDt && (nowMs - pubDt.getTime()) / 1000 > 172_800) continue;
    if (!art.players || art.players.length === 0 || art.players.length > 2) continue;
    const tags = new Set(art.tags);
    for (const pName of art.players) {
      const np = canonicalNorm(pName);
      if (tags.has('MINUTES LIMIT')) minLimit.add(np);
      if (tags.has('RETURNING / AVAILABLE') && !tags.has('OUT / INJURY')) returning.add(np);
    }
  }
  return { minLimit, returning };
}

function buildStatusAvailMap(
  injuriesList: InjuryItem[],
  minLimitPlayers?: Set<string>,
  returningPlayers?: Set<string>
): Map<string, number> {
  const statusByNorm = new Map<string, number>();
  for (const inj of injuriesList) {
    const st = (inj.status || '').toLowerCase();
    const np = canonicalNorm(inj.norm_player || inj.player);
    if (st.includes('out')) statusByNorm.set(np, 0.0);
    else if (st.includes('doubtful')) statusByNorm.set(np, 0.25);
    else if (st.includes('questionable') || st.includes('day-to-day')) statusByNorm.set(np, 0.7);
    else if (st.includes('probable')) statusByNorm.set(np, 0.92);
  }
  if (returningPlayers) {
    for (const np of returningPlayers) {
      const cn = canonicalNorm(np);
      if ((statusByNorm.get(cn) ?? 1.0) <= 0.25) statusByNorm.set(cn, 0.78);
    }
  }
  if (minLimitPlayers) {
    for (const np of minLimitPlayers) {
      const cn = canonicalNorm(np);
      statusByNorm.set(cn, Math.min(statusByNorm.get(cn) ?? 1.0, 0.8));
    }
  }
  return statusByNorm;
}

function computeSingleTeamRawProfile(
  teamPlayers: PlayerMetaEntry[],
  tGp: number,
  statusByNorm: Map<string, number>,
  excludedPids?: Set<number>
): Omit<RosterProfile, 'talent_vs_avg' | 'support_vs_avg' | 'def_vs_avg' | 'fragility_pen'> {
  const fullList: PlayerMetaEntry[] = [];
  const activeList: Array<PlayerMetaEntry & { adj_talent: number; adj_def: number }> = [];
  const minGpReq = tGp >= 8 ? Math.max(2, Math.floor(tGp * 0.22)) : 1;

  for (const p of teamPlayers) {
    if (excludedPids?.has(p.player_id)) continue;
    if (p.mpg < 10.0 || p.gp < minGpReq) continue;
    fullList.push(p);
    const np = canonicalNorm(p.name);
    const avail = statusByNorm.get(np) ?? statusByNorm.get(stripSuffix(np)) ?? 1.0;
    if (avail > 0.0) {
      activeList.push({
        ...p,
        adj_talent: p.talent_score * avail,
        adj_def: p.def_score * avail,
      });
    }
  }

  const fullTop8 = [...fullList].sort((a, b) => b.talent_score - a.talent_score).slice(0, 8);
  const activeTop8 = [...activeList].sort((a, b) => b.adj_talent - a.adj_talent).slice(0, 8);
  const fullSum = fullTop8.reduce((acc, x) => acc + x.talent_score, 0);
  // Fill missing rotation slots with replacement-level bench minutes (~6.8 talent) so 1-2 outs don't create -15 cliffs
  const missingSlots = Math.max(0, Math.min(8, fullTop8.length) - activeTop8.length);
  const rawActiveSum = activeTop8.reduce((acc, x, i) => acc + x.adj_talent * (i < 5 ? 1.0 : 0.68), 0);
  const activeSum = rawActiveSum + missingSlots * 6.8 * 0.68;
  const retention = activeTop8.reduce((acc, x) => acc + x.adj_talent, 0) / Math.max(fullSum, 1.0);

  if (activeTop8.length > 0) {
    const star = activeTop8[0];
    const support = activeTop8.slice(1);
    const totalActive = activeTop8.reduce((acc, x) => acc + x.adj_talent, 0);
    const starShare = star.adj_talent / Math.max(totalActive, 1.0);
    const supportTalent = support.reduce((acc, x, i) => acc + x.adj_talent * (i < 4 ? 1.0 : 0.65), 0);
    const activeDefSum = activeTop8.reduce((acc, x) => acc + x.adj_def, 0);
    const supMins = support.reduce((acc, x) => acc + x.mpg, 0);
    const supportingNet =
      support.length > 0
        ? support.reduce((acc, x) => acc + x.net_rating * x.mpg, 0) / Math.max(supMins, 1.0)
        : 0.0;
    const bestDefender = activeTop8.reduce((best, cur) => (cur.adj_def > best.adj_def ? cur : best), activeTop8[0]);

    return {
      star_name: star.name,
      star_share: roundTo(starShare, 3),
      active_talent: roundTo(activeSum, 1),
      support_talent: roundTo(supportTalent, 1),
      active_def_sum: roundTo(activeDefSum, 1),
      retention: roundTo(Math.min(retention, 1.0), 2),
      supporting_net: roundTo(supportingNet, 1),
      best_defender: bestDefender.name,
      best_def_score: roundTo(bestDefender.adj_def, 1),
    };
  }

  return {
    star_name: '',
    star_share: 0.25,
    active_talent: 40.0,
    support_talent: 40.0,
    active_def_sum: 20.0,
    retention: 1.0,
    supporting_net: 0.0,
    best_defender: '',
    best_def_score: 0.0,
  };
}

function finalizeTeamProfileVsAvg(
  prof: Omit<RosterProfile, 'talent_vs_avg' | 'support_vs_avg' | 'def_vs_avg' | 'fragility_pen'>,
  avgAct: number,
  avgSup: number,
  avgDef: number
): RosterProfile {
  const supDiff = prof.support_talent - avgSup;
  let noHelpPen = 0.0;
  if (prof.star_share >= 0.24 && supDiff < -3.0) {
    noHelpPen = Math.min((prof.star_share - 0.22) * 12.0 + Math.abs(supDiff) * 0.1, 2.6);
  } else if (supDiff >= 6.0 && prof.star_share <= 0.23) {
    noHelpPen = -Math.min(supDiff * 0.07, 1.3);
  }
  return {
    ...prof,
    talent_vs_avg: roundTo(prof.active_talent - avgAct, 1),
    support_vs_avg: roundTo(supDiff, 1),
    def_vs_avg: roundTo(prof.active_def_sum - avgDef, 1),
    fragility_pen: roundTo(noHelpPen, 2),
  };
}

async function computeTeamRosterProfiles(
  teamGpMap: Map<number, number>,
  injuriesList: InjuryItem[],
  minLimitPlayers?: Set<string>,
  returningPlayers?: Set<string>
): Promise<{ profiles: Map<number, RosterProfile>; leagueAvgs: [number, number, number] }> {
  const statusByNorm = buildStatusAvailMap(injuriesList, minLimitPlayers, returningPlayers);
  const pb = await fetchAllPlayerStats();
  const playersByTeam = new Map<number, PlayerMetaEntry[]>();
  for (const p of pb.by_id.values()) {
    const arr = playersByTeam.get(p.team_id) ?? [];
    arr.push(p);
    playersByTeam.set(p.team_id, arr);
  }

  const rawMap = new Map<number, Omit<RosterProfile, 'talent_vs_avg' | 'support_vs_avg' | 'def_vs_avg' | 'fragility_pen'>>();
  for (const [tid, plist] of playersByTeam.entries()) {
    const tGp = Math.max(teamGpMap.get(tid) ?? 10, 1);
    rawMap.set(tid, computeSingleTeamRawProfile(plist, tGp, statusByNorm));
  }

  if (rawMap.size === 0) {
    return { profiles: new Map(), leagueAvgs: [80.0, 50.0, 20.0] };
  }

  const vals = Array.from(rawMap.values());
  const avgAct = vals.reduce((a, v) => a + v.active_talent, 0) / vals.length;
  const avgSup = vals.reduce((a, v) => a + v.support_talent, 0) / vals.length;
  const avgDef = vals.reduce((a, v) => a + v.active_def_sum, 0) / vals.length;

  const profiles = new Map<number, RosterProfile>();
  for (const [tid, prof] of rawMap.entries()) {
    profiles.set(tid, finalizeTeamProfileVsAvg(prof, avgAct, avgSup, avgDef));
  }
  return { profiles, leagueAvgs: [avgAct, avgSup, avgDef] };
}

function computeLogDerivedMetrics(
  rawTlogs: RawTeamLog[],
  seasonNet: number,
  seasonFg3Pct: number,
  oppNetLookup?: Map<number, number>,
  fallbackPpg = 112.0
) {
  const tlogs = [...rawTlogs].sort((a, b) => (b.date ?? '').localeCompare(a.date ?? ''));
  const gp = Math.max(tlogs.length, 1);
  const wins = tlogs.filter((g) => g.wl === 'W').length;
  const losses = tlogs.length - wins;

  const oppNet = (g: RawTeamLog) =>
    oppNetLookup ? oppNetLookup.get(g.opp_id) ?? g.opp_net : g.opp_net;

  const sos = tlogs.length > 0 ? tlogs.reduce((acc, g) => acc + oppNet(g), 0) / tlogs.length : 0.0;
  const sosAdjNet = (seasonNet + 0.85 * sos) * (gp / (gp + 5.0));

  const totOpp3a = tlogs.reduce((acc, g) => acc + g.opp_fg3a, 0);
  const seasonOpp3p = totOpp3a > 0 ? tlogs.reduce((acc, g) => acc + g.opp_fg3m, 0) / totOpp3a : 0.36;
  const opp3pBase = 0.5 * seasonOpp3p + 0.5 * 0.36;

  const sosForm = (sub: RawTeamLog[], decay: number, fallback: number) => {
    if (sub.length === 0) return fallback;
    let num = 0;
    let den = 0;
    for (let i = 0; i < sub.length; i++) {
      const w = decay ** i;
      const m = clamp(sub[i].pm, -14.0, 14.0) + 0.75 * oppNet(sub[i]);
      num += m * w;
      den += w;
    }
    return num / den;
  };

  const l12SosForm = sosForm(tlogs.slice(0, 14), 0.88, sosAdjNet);
  const l8SosForm = sosForm(tlogs.slice(0, 8), 0.85, l12SosForm);
  const l5SosForm = sosForm(tlogs.slice(0, 5), 0.85, l8SosForm);
  const l5 = tlogs.slice(0, 5);
  const l10 = tlogs.slice(0, 10);
  const l6 = tlogs.slice(0, 6);
  const l5W = l5.filter((g) => g.wl === 'W').length;
  const l10W = l10.filter((g) => g.wl === 'W').length;

  let shootingLuckAdj = 0.0;
  if (l6.length > 0) {
    const t3a = l6.reduce((a, g) => a + g.fg3a, 0);
    const o3a = l6.reduce((a, g) => a + g.opp_fg3a, 0);
    const l6_3p = t3a > 0 ? l6.reduce((a, g) => a + g.fg3m, 0) / t3a : seasonFg3Pct;
    const l6_o3p = o3a > 0 ? l6.reduce((a, g) => a + g.opp_fg3m, 0) / o3a : opp3pBase;
    const offLuck = t3a > 0 ? (l6_3p - seasonFg3Pct) * (t3a / l6.length) * 3.0 : 0.0;
    const defLuck = o3a > 0 ? (l6_o3p - opp3pBase) * (o3a / l6.length) * 3.0 : 0.0;
    // Regress hot/cold 3PT shooting over last 6 games toward season norms without over-penalizing
    shootingLuckAdj = clamp((defLuck - offLuck) * 0.14, -1.2, 1.2);
  }

  const homeGames = tlogs.filter((g) => g.is_home);
  const roadGames = tlogs.filter((g) => !g.is_home);
  const homePm =
    homeGames.length > 0
      ? homeGames.reduce((a, g) => a + clamp(g.pm, -15.0, 15.0) + 0.65 * oppNet(g), 0) / homeGames.length
      : sosAdjNet + 1.5;
  const roadPm =
    roadGames.length > 0
      ? roadGames.reduce((a, g) => a + clamp(g.pm, -15.0, 15.0) + 0.65 * oppNet(g), 0) / roadGames.length
      : sosAdjNet - 1.5;

  const clutchGames = tlogs.filter((g) => Math.abs(g.pm) <= 5.0);
  const clutchWinPct =
    clutchGames.length >= 3
      ? clutchGames.filter((g) => g.wl === 'W').length / clutchGames.length
      : 0.5;

  const h2hByOpp: Record<number, H2HGame[]> = {};
  for (const g of tlogs) {
    if (g.opp_id && g.date) {
      (h2hByOpp[g.opp_id] ??= []).push({
        date: formatShortDate(g.date),
        wl: g.wl,
        pm: g.pm,
        is_home: g.is_home,
        my_pts: Math.round(g.pts),
        opp_pts: Math.round(g.opp_pts),
      });
    }
  }

  return {
    gp,
    wins,
    losses,
    sos: roundTo(sos, 1),
    sos_adj_net: roundTo(sosAdjNet, 2),
    l12_sos_form: roundTo(l12SosForm, 2),
    l8_sos_form: roundTo(l8SosForm, 2),
    l5_sos_form: roundTo(l5SosForm, 2),
    shooting_luck_adj: roundTo(shootingLuckAdj, 2),
    opp_fg3_pct: roundTo(seasonOpp3p, 4),
    l5_net: l5.length > 0 ? roundTo(l5.reduce((a, g) => a + g.pm, 0) / l5.length, 1) : roundTo(seasonNet, 1),
    l5_record: l5.length > 0 ? `${l5W}-${l5.length - l5W}` : 'N/A',
    l10_net: l10.length > 0 ? roundTo(l10.reduce((a, g) => a + g.pm, 0) / l10.length, 1) : roundTo(seasonNet, 1),
    l10_record: l10.length > 0 ? `${l10W}-${l10.length - l10W}` : 'N/A',
    l10_ppg: l10.length > 0 ? roundTo(l10.reduce((a, g) => a + g.pts, 0) / l10.length, 1) : roundTo(fallbackPpg, 1),
    home_net: roundTo(homePm, 1),
    road_net: roundTo(roadPm, 1),
    clutch_win_pct: roundTo(clutchWinPct, 2),
    h2h_by_opp: h2hByOpp,
    recent_logs: tlogs
      .filter((g) => Boolean(g.date))
      .slice(0, 20)
      .map((g) => ({ date: g.date!, is_home: g.is_home, opp_abbr: g.opp_abbr })),
  };
}

function buildPitTeamStats(
  teamId: number,
  teamStatsMap: Map<number, TeamStatsEntry>,
  cutoffUsDate: string,
  pitNetLookup: Map<number, number>
): TeamStatsEntry {
  const base = teamStatsMap.get(teamId);
  if (!base) {
    throw new Error(`Missing team ${teamId}`);
  }
  const rawLogs = base.raw_logs.filter((g) => g.date && g.date < cutoffUsDate);
  if (rawLogs.length === 0) {
    return {
      ...base,
      gp: 1,
      wins: 0,
      losses: 0,
      sos: 0.0,
      sos_adj_net: 0.0,
      l12_sos_form: 0.0,
      l8_sos_form: 0.0,
      l5_sos_form: 0.0,
      shooting_luck_adj: 0.0,
      l5_net: 0.0,
      l5_record: 'N/A',
      l10_net: 0.0,
      l10_record: 'N/A',
      home_net: 1.5,
      road_net: -1.5,
      clutch_win_pct: 0.5,
      h2h_by_opp: {},
      recent_logs: [],
    };
  }

  const pitNet = pitNetLookup.get(teamId) ?? 0.0;
  const tot3a = rawLogs.reduce((a, g) => a + g.fg3a, 0);
  const pitFg3Pct = tot3a > 0 ? rawLogs.reduce((a, g) => a + g.fg3m, 0) / tot3a : base.fg3_pct;
  const pitPpg = rawLogs.reduce((a, g) => a + g.pts, 0) / rawLogs.length;
  const pitOppPpg = rawLogs.reduce((a, g) => a + g.opp_pts, 0) / rawLogs.length;

  const derived = computeLogDerivedMetrics(rawLogs, pitNet, pitFg3Pct, pitNetLookup, pitPpg);
  return {
    ...base,
    ...derived,
    ppg: roundTo(pitPpg, 1),
    opp_ppg: roundTo(pitOppPpg, 1),
    net_rating: roundTo(pitNet, 1),
    fg3_pct: roundTo(pitFg3Pct, 4),
  };
}

export async function fetchEspnDate(yyyymmdd: string): Promise<any[]> {
  return singleFlight(`espn_date:${yyyymmdd}`, async () => {
    const nowTs = Date.now();
    const cached = CACHE.espn_by_date.get(yyyymmdd);
    if (cached && nowTs - cached.time < LIVE_TTL_MS) {
      return cached.events;
    }

    try {
      const data = await fetchJson(
        `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/scoreboard?dates=${yyyymmdd}`,
        ESPN_HEADERS,
        9000
      );
      const events: any[] = data?.events ?? [];
      CACHE.espn_by_date.set(yyyymmdd, { time: Date.now(), events });
      if (CACHE.espn_by_date.size > 45) {
        let oldestKey = '';
        let oldestTime = Infinity;
        for (const [k, v] of CACHE.espn_by_date.entries()) {
          if (v.time < oldestTime) {
            oldestTime = v.time;
            oldestKey = k;
          }
        }
        if (oldestKey) CACHE.espn_by_date.delete(oldestKey);
      }
      return events;
    } catch {
      return cached?.events ?? [];
    }
  });
}

async function fetchEspnFallbackTeamStats(): Promise<Map<number, TeamStatsEntry>> {
  const combined = new Map<number, TeamStatsEntry>();
  const standingsByAbbr = new Map<string, { wins: number; losses: number; ppg: number; oppPpg: number; diff: number }>();

  try {
    const data = await fetchJson(
      'https://site.api.espn.com/apis/v2/sports/basketball/nba/standings',
      ESPN_HEADERS,
      8000
    );
    for (const conf of data?.children ?? []) {
      for (const entry of conf?.standings?.entries ?? []) {
        const rawAbbr = String(entry?.team?.abbreviation ?? '').toUpperCase();
        const abbr = ESPN_TO_NBA_ABBR[rawAbbr] ?? rawAbbr;
        const statsMap = new Map<string, number>();
        for (const st of entry?.stats ?? []) {
          statsMap.set(String(st.name), Number(st.value ?? 0));
        }
        const wins = Math.round(statsMap.get('wins') ?? 0);
        const losses = Math.round(statsMap.get('losses') ?? 0);
        const ppg = statsMap.get('avgPointsFor') ?? 112.0;
        const oppPpg = statsMap.get('avgPointsAgainst') ?? 112.0;
        const diff = statsMap.get('differential') ?? ppg - oppPpg;
        if (abbr) {
          standingsByAbbr.set(abbr, { wins, losses, ppg, oppPpg, diff });
        }
      }
    }
  } catch {
    // Continue with empty standings if needed
  }

  // Pull 30-team season Four Factors & shooting stats from ESPN team statistics in parallel
  const espnTeamSeasonMap = new Map<
    string,
    {
      efg_pct: number;
      fg3_pct: number;
      fg3a_rate: number;
      ft_pct: number;
      fta_rate: number;
      avg_orb: number;
      avg_drb: number;
      avg_tov: number;
      avg_fga: number;
      avg_fta: number;
      tov_pct: number;
      pace: number;
    }
  >();

  await Promise.allSettled(
    NBA_TEAMS.map(async (t) => {
      const slug = NBA_TO_ESPN_ABBR[t.abbr] ?? t.abbr.toLowerCase();
      try {
        const d = await fetchJson(
          `https://site.api.espn.com/apis/site/v2/sports/basketball/nba/teams/${slug}/statistics`,
          ESPN_HEADERS,
          6500
        );
        const cats: any[] = d?.results?.stats?.categories ?? [];
        const statVal = (catName: string, key: string, def = 0): number => {
          const cat = cats.find((c) => c?.name === catName);
          const item = (cat?.stats ?? []).find((s: any) => s?.name === key);
          const num = Number(item?.value);
          return Number.isFinite(num) ? num : def;
        };
        const avgFga = statVal('offensive', 'avgFieldGoalsAttempted', 88.0);
        const avg3pa = statVal('offensive', 'avgThreePointFieldGoalsAttempted', 35.0);
        const avgFta = statVal('offensive', 'avgFreeThrowsAttempted', 22.0);
        const avgOrb = statVal('offensive', 'avgOffensiveRebounds', 11.0);
        const avgDrb = statVal('defensive', 'avgDefensiveRebounds', 32.5);
        const avgTov = statVal('offensive', 'avgTurnovers', 14.0);
        const efg = statVal('offensive', 'shootingEfficiency', 0.54);
        const fg3Pct = statVal('offensive', 'threePointPct', 36.2) / 100.0;
        const ftPct = statVal('offensive', 'freeThrowPct', 77.5) / 100.0;
        const poss = Math.max(avgFga + 0.44 * avgFta - avgOrb + avgTov, 90.0);

        espnTeamSeasonMap.set(t.abbr, {
          efg_pct: clamp(efg, 0.47, 0.62),
          fg3_pct: clamp(fg3Pct, 0.28, 0.44),
          fg3a_rate: clamp(avg3pa / Math.max(avgFga, 1), 0.28, 0.56),
          ft_pct: clamp(ftPct, 0.66, 0.88),
          fta_rate: clamp(avgFta / Math.max(avgFga, 1), 0.16, 0.36),
          avg_orb: avgOrb,
          avg_drb: avgDrb,
          avg_tov: avgTov,
          avg_fga: avgFga,
          avg_fta: avgFta,
          tov_pct: clamp(avgTov / Math.max(avgFga + 0.44 * avgFta + avgTov, 1), 0.09, 0.19),
          pace: clamp(poss, 92.0, 106.0),
        });
      } catch {
        // Fallback to standings estimates if single team stats call fails
      }
    })
  );

  // Pull recent 24 US dates from ESPN scoreboard in parallel to reconstruct game logs with real 3PT & opp boxscore splits
  const todayPht = getPhtDateStr();
  const datePromises: Promise<any[]>[] = [];
  for (let d = 1; d <= 24; d++) {
    datePromises.push(fetchEspnDate(shiftYmd(todayPht, -d).replace(/-/g, '')));
  }
  const dayBatches = await Promise.all(datePromises);
  const seenGameIds = new Set<string>();
  const logsByTeam = new Map<number, RawTeamLog[]>();
  const boxAccumByTeam = new Map<
    number,
    {
      games: number;
      oppFgm: number;
      oppFga: number;
      oppFg3m: number;
      oppFg3a: number;
      oppFta: number;
      oppReb: number;
      oppTovEst: number;
    }
  >();
  for (const t of NBA_TEAMS) {
    logsByTeam.set(t.id, []);
    boxAccumByTeam.set(t.id, {
      games: 0,
      oppFgm: 0,
      oppFga: 0,
      oppFg3m: 0,
      oppFg3a: 0,
      oppFta: 0,
      oppReb: 0,
      oppTovEst: 0,
    });
  }

  const readCompStat = (compObj: any, key: string, fallback = 0): number => {
    const arr: any[] = compObj?.statistics ?? [];
    const hit = arr.find((s) => s?.name === key);
    const val = Number(hit?.displayValue);
    return Number.isFinite(val) ? val : fallback;
  };

  for (const events of dayBatches) {
    for (const ev of events) {
      const eid = String(ev?.id ?? '');
      if (!eid || seenGameIds.has(eid)) continue;
      seenGameIds.add(eid);

      const comp = ev?.competitions?.[0];
      if (comp?.status?.type?.state !== 'post') continue;
      const comps = comp?.competitors ?? [];
      const homeC = comps.find((c: any) => c.homeAway === 'home');
      const awayC = comps.find((c: any) => c.homeAway === 'away');
      if (!homeC || !awayC) continue;

      const hAbbr = ESPN_TO_NBA_ABBR[String(homeC.team?.abbreviation ?? '').toUpperCase()] ?? String(homeC.team?.abbreviation ?? '').toUpperCase();
      const aAbbr = ESPN_TO_NBA_ABBR[String(awayC.team?.abbreviation ?? '').toUpperCase()] ?? String(awayC.team?.abbreviation ?? '').toUpperCase();
      const hTeam = TEAM_BY_ABBR.get(hAbbr);
      const aTeam = TEAM_BY_ABBR.get(aAbbr);
      if (!hTeam || !aTeam) continue;

      const hScore = Number(homeC.score ?? 0);
      const aScore = Number(awayC.score ?? 0);
      if (!hScore && !aScore) continue;

      const dtUtc = parseIsoUtc(ev.date);
      const usDate = dtUtc ? getDatePartsInTZ(dtUtc, 'America/New_York').ymd : null;

      const hNet = standingsByAbbr.get(hAbbr)?.diff ?? 0;
      const aNet = standingsByAbbr.get(aAbbr)?.diff ?? 0;

      const h3m = readCompStat(homeC, 'threePointFieldGoalsMade', 12.5);
      const h3a = readCompStat(homeC, 'threePointFieldGoalsAttempted', 35.0);
      const a3m = readCompStat(awayC, 'threePointFieldGoalsMade', 12.5);
      const a3a = readCompStat(awayC, 'threePointFieldGoalsAttempted', 35.0);

      const hFgm = readCompStat(homeC, 'fieldGoalsMade', 40);
      const hFga = readCompStat(homeC, 'fieldGoalsAttempted', 88);
      const hFta = readCompStat(homeC, 'freeThrowsAttempted', 22);
      const hReb = readCompStat(homeC, 'rebounds', 44);

      const aFgm = readCompStat(awayC, 'fieldGoalsMade', 40);
      const aFga = readCompStat(awayC, 'fieldGoalsAttempted', 88);
      const aFta = readCompStat(awayC, 'freeThrowsAttempted', 22);
      const aReb = readCompStat(awayC, 'rebounds', 44);

      const hAcc = boxAccumByTeam.get(hTeam.id)!;
      hAcc.games++;
      hAcc.oppFgm += aFgm;
      hAcc.oppFga += aFga;
      hAcc.oppFg3m += a3m;
      hAcc.oppFg3a += a3a;
      hAcc.oppFta += aFta;
      hAcc.oppReb += aReb;
      hAcc.oppTovEst += espnTeamSeasonMap.get(aTeam.abbr)?.avg_tov ?? 14.0;

      const aAcc = boxAccumByTeam.get(aTeam.id)!;
      aAcc.games++;
      aAcc.oppFgm += hFgm;
      aAcc.oppFga += hFga;
      aAcc.oppFg3m += h3m;
      aAcc.oppFg3a += h3a;
      aAcc.oppFta += hFta;
      aAcc.oppReb += hReb;
      aAcc.oppTovEst += espnTeamSeasonMap.get(hTeam.abbr)?.avg_tov ?? 14.0;

      logsByTeam.get(hTeam.id)!.push({
        date: usDate,
        wl: hScore > aScore ? 'W' : 'L',
        pm: hScore - aScore,
        pts: hScore,
        fg3m: h3m,
        fg3a: h3a,
        opp_abbr: aTeam.abbr,
        opp_id: aTeam.id,
        opp_pts: aScore,
        opp_net: aNet,
        opp_fg3m: a3m,
        opp_fg3a: a3a,
        is_home: true,
      });

      logsByTeam.get(aTeam.id)!.push({
        date: usDate,
        wl: aScore > hScore ? 'W' : 'L',
        pm: aScore - hScore,
        pts: aScore,
        fg3m: a3m,
        fg3a: a3a,
        opp_abbr: hTeam.abbr,
        opp_id: hTeam.id,
        opp_pts: hScore,
        opp_net: hNet,
        opp_fg3m: h3m,
        opp_fg3a: h3a,
        is_home: false,
      });
    }
  }

  for (const t of NBA_TEAMS) {
    const st = standingsByAbbr.get(t.abbr);
    const tlogs = logsByTeam.get(t.id) ?? [];
    const espnSea = espnTeamSeasonMap.get(t.abbr);
    const acc = boxAccumByTeam.get(t.id)!;

    const seasonPpg = st?.ppg ?? 112.0;
    const seasonOppPpg = st?.oppPpg ?? 112.0;
    const seasonNet = st?.diff ?? 0.0;
    const seasonFg3Pct = espnSea?.fg3_pct ?? 0.362;
    const derived = computeLogDerivedMetrics(tlogs, seasonNet, seasonFg3Pct, undefined, seasonPpg);

    const wins = st ? st.wins : derived.wins;
    const losses = st ? st.losses : derived.losses;
    const gp = Math.max(wins + losses, derived.gp, 1);

    const oppEfg =
      acc.oppFga > 0
        ? clamp((acc.oppFgm + 0.5 * acc.oppFg3m) / acc.oppFga, 0.48, 0.61)
        : clamp(0.54 - seasonNet * 0.0015, 0.49, 0.59);
    const oppFtaRate = acc.oppFga > 0 ? clamp(acc.oppFta / acc.oppFga, 0.16, 0.35) : 0.24;
    const avgOppReb = acc.games > 0 ? acc.oppReb / acc.games : 43.5;
    const avgOrb = espnSea?.avg_orb ?? 11.2;
    const avgDrb = espnSea?.avg_drb ?? 32.5;
    const estOppDrb = Math.max(avgOppReb * 0.74, 24.0);
    const estOppOrb = Math.max(avgOppReb * 0.26, 8.0);
    const orebPct = clamp(avgOrb / Math.max(avgOrb + estOppDrb, 1.0), 0.18, 0.34);
    const oppOrebPct = clamp(estOppOrb / Math.max(estOppOrb + avgDrb, 1.0), 0.18, 0.34);
    const oppTovEst = acc.games > 0 ? acc.oppTovEst / acc.games : 14.0;
    const oppPossEst = acc.games > 0 ? acc.oppFga / acc.games + 0.44 * (acc.oppFta / acc.games) - estOppOrb + oppTovEst : 99.0;
    const oppTovPct = clamp(oppTovEst / Math.max(oppPossEst, 80.0), 0.10, 0.18);
    const pace = espnSea?.pace ?? 99.0;

    combined.set(t.id, {
      team_id: t.id,
      name: t.full_name,
      nickname: t.nickname,
      abbr: t.abbr,
      ppg: roundTo(seasonPpg, 1),
      opp_ppg: roundTo(seasonOppPpg, 1),
      off_rating: roundTo((seasonPpg / Math.max(pace, 90.0)) * 100.0, 1),
      def_rating: roundTo((seasonOppPpg / Math.max(pace, 90.0)) * 100.0, 1),
      net_rating: roundTo(seasonNet, 1),
      fg3_pct: roundTo(seasonFg3Pct, 4),
      fg3a_rate: roundTo(espnSea?.fg3a_rate ?? 0.4, 3),
      ft_pct: roundTo(espnSea?.ft_pct ?? 0.775, 4),
      pace: roundTo(pace, 1),
      efg_pct: espnSea?.efg_pct ?? clamp(0.54 + seasonNet * 0.002, 0.49, 0.59),
      opp_efg_pct: roundTo(oppEfg, 4),
      tov_pct: roundTo(espnSea?.tov_pct ?? 0.135, 4),
      opp_tov_pct: roundTo(oppTovPct, 4),
      oreb_pct: roundTo(orebPct, 4),
      opp_oreb_pct: roundTo(oppOrebPct, 4),
      fta_rate: roundTo(espnSea?.fta_rate ?? 0.24, 4),
      opp_fta_rate: roundTo(oppFtaRate, 4),
      hustle_edge: roundTo((orebPct - 0.25) * 12.0 + (oppTovPct - (espnSea?.tov_pct ?? 0.135)) * 18.0, 2),
      raw_logs: tlogs,
      ...derived,
      gp,
      wins,
      losses,
      data_source: 'espn_fallback',
    });
  }

  return combined;
}

export async function fetchTeamStats(): Promise<Map<number, TeamStatsEntry>> {
  return singleFlight('team_stats', async () => {
    const nowTs = Date.now();
    const cached = CACHE.team_stats.data;
    if (cached && nowTs - CACHE.team_stats.time < CACHE.team_stats.ttl) {
      return cached;
    }

    const season = getCurrentNbaSeason();
    let base: any[] = [];
    let adv: any[] = [];
    let nbaOk = false;

    try {
      [base, adv] = await Promise.all([
        fetchNbaEndpoint('leaguedashteamstats', { Season: season, MeasureType: 'Base', PerMode: 'PerGame', SeasonType: 'Regular Season' }, 8000),
        fetchNbaEndpoint('leaguedashteamstats', { Season: season, MeasureType: 'Advanced', SeasonType: 'Regular Season' }, 8000),
      ]);
      if (base.length > 0 && adv.length > 0) nbaOk = true;
    } catch {
      nbaOk = false;
    }

    if (!nbaOk) {
      const fallback = await fetchEspnFallbackTeamStats();
      CACHE.team_stats = { time: nowTs, ttl: CACHE_TTL_MS, data: fallback };
      return fallback;
    }

    let degraded = false;
    const optFetch = async (fn: () => Promise<any[]>) => {
      try {
        return await fn();
      } catch {
        degraded = true;
        return [];
      }
    };

    const [ffRows, hustleRows, gamelogs] = await Promise.all([
      optFetch(() => fetchNbaEndpoint('leaguedashteamstats', { Season: season, MeasureType: 'Four Factors', SeasonType: 'Regular Season' }, 7000)),
      optFetch(() => fetchNbaEndpoint('leaguehustlestatsteam', { Season: season, PerMode: 'PerGame', SeasonType: 'Regular Season' }, 7000)),
      optFetch(() => fetchNbaEndpoint('leaguegamelog', { Season: season, PlayerOrTeam: 'T', SeasonType: 'Regular Season' }, 8500)),
    ]);

    if (gamelogs.length === 0 && cached && base.some((r) => (Number(r.GP ?? 0) || 0) > 0)) {
      return cached;
    }

    const advMap = new Map(adv.map((r) => [Number(r.TEAM_ID), r]));
    const baseMap = new Map(base.map((r) => [Number(r.TEAM_ID), r]));
    const ffMap = new Map(ffRows.map((r) => [Number(r.TEAM_ID), r]));
    const teamHustleMap = new Map(hustleRows.map((r) => [Number(r.TEAM_ID), r]));

    const rawSeasonNet = new Map<number, number>();
    for (const tid of baseMap.keys()) {
      rawSeasonNet.set(tid, Number(advMap.get(tid)?.NET_RATING ?? 0));
    }

    const gamesById = new Map<string, any[]>();
    for (const g of gamelogs) {
      const gid = String(g.GAME_ID);
      const arr = gamesById.get(gid) ?? [];
      arr.push(g);
      gamesById.set(gid, arr);
    }

    const logsByTeam = new Map<number, RawTeamLog[]>();
    for (const tid of baseMap.keys()) logsByTeam.set(tid, []);

    for (const pair of gamesById.values()) {
      if (pair.length !== 2) continue;
      if (!['W', 'L'].includes(pair[0].WL) || !['W', 'L'].includes(pair[1].WL)) continue;
      for (const idx of [0, 1]) {
        const me = pair[idx];
        const opp = pair[1 - idx];
        const tid = Number(me.TEAM_ID);
        const list = logsByTeam.get(tid);
        if (!list) continue;
        const oppId = Number(opp.TEAM_ID);
        list.push({
          date: parseGameDateYmd(me.GAME_DATE),
          wl: String(me.WL),
          pm: Number(me.PLUS_MINUS ?? 0) || 0,
          pts: Number(me.PTS ?? 0) || 0,
          fg3m: Number(me.FG3M ?? 0) || 0,
          fg3a: Number(me.FG3A ?? 0) || 0,
          opp_abbr: TEAM_BY_ID.get(oppId)?.abbr ?? '',
          opp_id: oppId,
          opp_pts: Number(opp.PTS ?? 0) || 0,
          opp_net: rawSeasonNet.get(oppId) ?? 0.0,
          opp_fg3m: Number(opp.FG3M ?? 0) || 0,
          opp_fg3a: Number(opp.FG3A ?? 0) || 0,
          is_home: String(me.MATCHUP ?? '').includes('vs.'),
        });
      }
    }

    const hustleScores = new Map<number, number>();
    for (const [tid, th] of teamHustleMap.entries()) {
      const score =
        (Number(th.DEFLECTIONS ?? 14.0) || 14.0) * 0.45 +
        (Number(th.CONTESTED_SHOTS ?? 42.0) || 42.0) * 0.14 +
        (Number(th.LOOSE_BALLS_RECOVERED ?? 5.0) || 5.0) * 0.35;
      hustleScores.set(tid, score);
    }
    const avgTeamHustle =
      hustleScores.size > 0
        ? Array.from(hustleScores.values()).reduce((a, b) => a + b, 0) / hustleScores.size
        : 14.0;

    const combined = new Map<number, TeamStatsEntry>();
    for (const [tid, row] of baseMap.entries()) {
      const a = advMap.get(tid) ?? {};
      const ff = ffMap.get(tid) ?? {};
      const meta = TEAM_BY_ID.get(tid);
      const seasonNet = Number(a.NET_RATING ?? 0.0);
      const seasonFg3Pct = Number(row.FG3_PCT ?? 0.36) || 0.36;
      const fg3aRate = (Number(row.FG3A ?? 35.0) || 35.0) / Math.max(Number(row.FGA ?? 88.0) || 88.0, 1.0);
      const seasonPpg = Number(row.PTS ?? 112.0);
      const tlogs = logsByTeam.get(tid) ?? [];
      const derived = computeLogDerivedMetrics(tlogs, seasonNet, seasonFg3Pct, undefined, seasonPpg);

      combined.set(tid, {
        team_id: tid,
        name: String(row.TEAM_NAME),
        nickname: meta?.nickname ?? String(row.TEAM_NAME).split(' ').pop() ?? '',
        abbr: meta?.abbr ?? '',
        ppg: roundTo(seasonPpg, 1),
        opp_ppg: roundTo(seasonPpg - Number(row.PLUS_MINUS ?? 0.0), 1),
        off_rating: roundTo(Number(a.OFF_RATING ?? 112.0), 1),
        def_rating: roundTo(Number(a.DEF_RATING ?? 112.0), 1),
        net_rating: roundTo(seasonNet, 1),
        fg3_pct: roundTo(seasonFg3Pct, 4),
        fg3a_rate: roundTo(fg3aRate, 3),
        ft_pct: roundTo(Number(row.FT_PCT ?? 0.775) || 0.775, 4),
        pace: roundTo(Number(a.PACE ?? 99.0), 1),
        efg_pct: Number(ff.EFG_PCT ?? 0.54),
        opp_efg_pct: Number(ff.OPP_EFG_PCT ?? 0.54),
        tov_pct: Number(ff.TM_TOV_PCT ?? 0.135),
        opp_tov_pct: Number(ff.OPP_TOV_PCT ?? 0.135),
        oreb_pct: Number(ff.OREB_PCT ?? 0.25),
        opp_oreb_pct: Number(ff.OPP_OREB_PCT ?? 0.25),
        fta_rate: Number(ff.FTA_RATE ?? 0.24),
        opp_fta_rate: Number(ff.OPP_FTA_RATE ?? 0.24),
        hustle_edge: roundTo(((hustleScores.get(tid) ?? avgTeamHustle) - avgTeamHustle) * 0.45, 2),
        raw_logs: tlogs,
        ...derived,
        gp: Math.max(Number(row.GP ?? 0) || derived.gp, 1),
        wins: Number(row.W ?? derived.wins),
        losses: Number(row.L ?? derived.losses),
        data_source: 'nba_api',
      });
    }

    CACHE.team_stats = {
      time: nowTs,
      ttl: degraded ? DEGRADED_TTL_MS : CACHE_TTL_MS,
      data: combined,
    };
    return combined;
  });
}

async function fetchEspnGamesForPhtDate(targetPhtDate: string) {
  const datesToPull = [2, 1, 0].map((d) => shiftYmd(targetPhtDate, -d).replace(/-/g, ''));
  const batches = await Promise.all(datesToPull.map((d) => fetchEspnDate(d)));

  const seenIds = new Set<string>();
  const allEvents: any[] = [];
  for (const evs of batches) {
    for (const ev of evs) {
      const eid = String(ev?.id ?? '');
      if (eid && !seenIds.has(eid)) {
        seenIds.add(eid);
        allEvents.push(ev);
      }
    }
  }

  const targetEvents: any[] = [];
  const teamSchedule = new Map<string, ScheduleEntry[]>();

  for (const ev of allEvents) {
    const dtUtc = parseIsoUtc(ev?.date);
    if (!dtUtc) continue;
    const comps: any[] = ev?.competitions?.[0]?.competitors ?? [];
    const homeC = comps.find((c) => c.homeAway === 'home') ?? {};
    const awayC = comps.find((c) => c.homeAway === 'away') ?? {};
    const rawH = String(homeC?.team?.abbreviation ?? '').toUpperCase();
    const rawA = String(awayC?.team?.abbreviation ?? '').toUpperCase();
    const hAbbr = ESPN_TO_NBA_ABBR[rawH] ?? rawH;
    const aAbbr = ESPN_TO_NBA_ABBR[rawA] ?? rawA;
    const usDate = getDatePartsInTZ(dtUtc, 'America/New_York').ymd;

    for (const c of comps) {
      const key = String(c?.team?.shortDisplayName ?? '').toLowerCase();
      const isH = c.homeAway === 'home';
      if (key) {
        const arr = teamSchedule.get(key) ?? [];
        arr.push({
          dt_utc: dtUtc,
          us_date: usDate,
          is_home: isH,
          opp_abbr: isH ? aAbbr : hAbbr,
        });
        teamSchedule.set(key, arr);
      }
    }

    if (getPhtDateStr(dtUtc) === targetPhtDate) {
      targetEvents.push(ev);
    }
  }

  targetEvents.sort((a, b) => String(a?.date ?? '').localeCompare(String(b?.date ?? '')));
  return { targetEvents, teamSchedule };
}

async function fetchUpcomingEspnEvents(daysAhead = 3): Promise<any[]> {
  const todayPht = getPhtDateStr();
  const seen = new Set<string>();
  const combined: any[] = [];

  const offsets = Array.from({ length: daysAhead + 1 }, (_, i) => i);
  const results = await Promise.all(offsets.map((o) => fetchEspnGamesForPhtDate(shiftYmd(todayPht, o))));
  for (const { targetEvents } of results) {
    for (const ev of targetEvents) {
      const eid = String(ev?.id ?? '');
      if (eid && !seen.has(eid)) {
        seen.add(eid);
        combined.push(ev);
      }
    }
  }
  return combined;
}

function matchNbaTeam(espnTeamObj: any, teamStatsMap: Map<number, TeamStatsEntry>): { id: number | null; stats: TeamStatsEntry | null } {
  if (!espnTeamObj) return { id: null, stats: null };
  const short = String(espnTeamObj.shortDisplayName ?? '').toLowerCase();
  const disp = String(espnTeamObj.displayName ?? '').toLowerCase();
  const rawAbbr = String(espnTeamObj.abbreviation ?? '').toUpperCase();
  const abbr = (ESPN_TO_NBA_ABBR[rawAbbr] ?? rawAbbr).toLowerCase();
  for (const [tid, ts] of teamStatsMap.entries()) {
    if (ts.nickname.toLowerCase() === short || ts.name.toLowerCase() === disp || ts.abbr.toLowerCase() === abbr) {
      return { id: tid, stats: ts };
    }
  }
  return { id: null, stats: null };
}

function extractEspnOdds(comp: any): GameOddsInfo {
  const oddsList = comp?.odds ?? [];
  if (!Array.isArray(oddsList) || !oddsList[0] || typeof oddsList[0] !== 'object') {
    return { spread: null, over_under: null, home_ml: null, away_ml: null, home_spread_line: null };
  }
  const o = oddsList[0];
  const ml = o.moneyline ?? {};
  const hMl =
    parseAmericanOdds(o?.homeTeamOdds?.moneyLine) ??
    parseAmericanOdds(ml?.home?.close?.odds ?? ml?.home?.open?.odds);
  const aMl =
    parseAmericanOdds(o?.awayTeamOdds?.moneyLine) ??
    parseAmericanOdds(ml?.away?.close?.odds ?? ml?.away?.open?.odds);
  const homeSpreadRaw = o?.pointSpread?.home?.close?.line ?? o?.pointSpread?.home?.open?.line ?? null;

  return {
    spread: o.details ? String(o.details) : null,
    over_under: typeof o.overUnder === 'number' ? o.overUnder : null,
    home_ml: hMl,
    away_ml: aMl,
    home_spread_line: homeSpreadRaw !== null && homeSpreadRaw !== undefined ? String(homeSpreadRaw) : null,
  };
}

/**
 * Returns Vegas expected HOME winning margin (e.g. +3.5 if home is -3.5 fav, -3.5 if home is +3.5 dog).
 */
function parseVegasHomeMargin(oddsInfo: GameOddsInfo | null | undefined, hAbbr: string, aAbbr: string): number | null {
  if (!oddsInfo) return null;
  if (oddsInfo.home_spread_line) {
    const lineStr = String(oddsInfo.home_spread_line).trim().toUpperCase();
    if (lineStr === 'PK' || lineStr === 'EVEN') return 0;
    const v = Number(lineStr.replace(/[^\d.+-]/g, ''));
    if (Number.isFinite(v)) return -v;
  }
  if (oddsInfo.spread) {
    const sp = String(oddsInfo.spread).trim().toUpperCase();
    if (sp === 'PK' || sp === 'EVEN') return 0;
    const m = sp.match(/^([A-Z]{2,5})\s+([+-]?\d+(?:\.\d+)?)$/);
    if (m) {
      const mapped = ESPN_TO_NBA_ABBR[m[1]] ?? m[1];
      const val = Number(m[2]);
      if (Number.isFinite(val)) {
        if (mapped === hAbbr) return -val;
        if (mapped === aAbbr) return val;
      }
    }
  }
  return null;
}

function isNbaCupEvent(ev: any, comp: any): boolean {
  const notes = (comp?.notes ?? []).map((n: any) => String(n?.headline ?? '')).join(' ');
  const slug = String(ev?.season?.slug ?? '');
  const blob = `${notes} ${slug}`.toLowerCase();
  return blob.includes('nba cup') || blob.includes('in-season') || notes.toLowerCase().includes('cup');
}

function calcTeamInjuryPenalty(
  teamId: number | null,
  teamNickname: string,
  teamGp: number,
  injuriesList: InjuryItem[],
  isSlumping = false,
  returningPlayers?: Set<string>,
  appearances?: PlayerAppearances | null,
  teamL5Dates?: string[],
  cutoffUsDate?: string
): { penalty: number; notes: string[] } {
  const byPidTid = appearances?.by_pid_tid;
  const freshItems: Array<[number, string]> = [];
  const bakedItems: Array<[number, string]> = [];

  for (const inj of injuriesList) {
    if (teamId !== null && inj.team_id !== null) {
      if (inj.team_id !== teamId) continue;
    } else if (!(Boolean(teamNickname) && inj.team_nickname === teamNickname.toLowerCase())) {
      continue;
    }

    const st = (inj.status || '').toLowerCase();
    const np = canonicalNorm(inj.norm_player || inj.player);
    const isRet = Boolean(returningPlayers && (returningPlayers.has(np) || returningPlayers.has(stripSuffix(np))));

    let w = 0.0;
    let dispSt = inj.status;
    if (isRet && (st.includes('out') || st.includes('doubtful'))) {
      w = 0.25;
      dispSt = 'Expected Back [news]';
    } else if (st.includes('out')) w = 1.0;
    else if (st.includes('doubtful')) w = 0.7;
    else if (st.includes('questionable') || st.includes('day-to-day')) w = 0.35;
    else if (st.includes('probable')) w = 0.08;

    if (w <= 0) continue;

    const baseImp = inj.impact_pts ?? 0.4;
    const pid = inj.player_id;
    let injGp = inj.gp ?? 0;
    const pidTidKey = pid && teamId ? `${pid}:${teamId}` : '';

    if (cutoffUsDate && pidTidKey && byPidTid?.has(pidTidKey)) {
      const pDates = byPidTid.get(pidTidKey)!;
      injGp = Array.from(pDates).filter((d) => d < cutoffUsDate).length;
    }

    const playedRatio = Math.min(injGp / Math.max(teamGp, 1), 1.0);
    const missedRatio = Math.max(0.0, 1.0 - playedRatio);

    let recentMissedL5 = inj.recent_missed_l5 ?? null;
    if (recentMissedL5 === null && teamL5Dates && pidTidKey && byPidTid?.has(pidTidKey)) {
      const pDates = byPidTid.get(pidTidKey)!;
      recentMissedL5 = teamL5Dates.filter((d) => !pDates.has(d)).length;
    }

    let impact = 0;
    let tag = 'fresh';
    let target = freshItems;

    if (missedRatio >= 0.2 || (recentMissedL5 !== null && recentMissedL5 >= 4 && (teamL5Dates?.length ?? 0) >= 4)) {
      const effRatio = missedRatio >= 0.2 ? playedRatio : Math.min(playedRatio, 0.75);
      impact = baseImp * w * (0.38 * effRatio);
      tag = 'baked-in';
      target = bakedItems;
    } else if (missedRatio >= 0.1 || (recentMissedL5 !== null && recentMissedL5 === 3)) {
      impact = baseImp * w * (0.48 * playedRatio + 0.16);
      tag = 'semi-baked';
      target = freshItems;
    } else {
      impact = baseImp * w;
      tag = 'fresh';
      target = freshItems;
    }

    if (impact >= 0.25) {
      target.push([impact, `${inj.player} (${dispSt}, -${impact.toFixed(1)} [${tag}])`]);
    }
  }

  const dimW = [1.0, 0.72, 0.48, 0.3, 0.2];
  freshItems.sort((a, b) => b[0] - a[0]);
  bakedItems.sort((a, b) => b[0] - a[0]);

  const freshPen = freshItems.reduce((acc, [imp], i) => acc + imp * (dimW[i] ?? 0.15), 0);
  const bakedRaw = bakedItems.reduce((acc, [imp], i) => acc + imp * (dimW[i] ?? 0.15), 0);
  const bakedPen = Math.min(bakedRaw, isSlumping ? 5.0 : 2.2);

  const staleShockPen = roundTo(Math.min((freshPen + bakedPen) * 0.45, 4.5), 2);
  return {
    penalty: staleShockPen,
    notes: [...freshItems, ...bakedItems].map(([, n]) => n),
  };
}

function calcFourFactorsEdge(h: Partial<TeamStatsEntry>, a: Partial<TeamStatsEntry>): number {
  const efg = (((h.efg_pct ?? 0.54) - (a.opp_efg_pct ?? 0.54)) - ((a.efg_pct ?? 0.54) - (h.opp_efg_pct ?? 0.54))) * 44.0;
  const tov = ((a.tov_pct ?? 0.135) - (h.tov_pct ?? 0.135)) * 34.0 + ((h.opp_tov_pct ?? 0.135) - (a.opp_tov_pct ?? 0.135)) * 16.0;
  const reb = (((h.oreb_pct ?? 0.25) - (a.opp_oreb_pct ?? 0.25)) - ((a.oreb_pct ?? 0.25) - (h.opp_oreb_pct ?? 0.25))) * 36.0;
  const fta = (((h.fta_rate ?? 0.24) + (a.opp_fta_rate ?? 0.24)) - ((a.fta_rate ?? 0.24) + (h.opp_fta_rate ?? 0.24))) * 14.0;
  const ftPctEdge = ((h.ft_pct ?? 0.775) - (a.ft_pct ?? 0.775)) * 12.0;
  const h3 = ((h.fg3_pct ?? 0.36) - (a.opp_fg3_pct ?? 0.36)) * ((h.fg3a_rate ?? 0.4) * 22.0);
  const a3 = ((a.fg3_pct ?? 0.36) - (h.opp_fg3_pct ?? 0.36)) * ((a.fg3a_rate ?? 0.4) * 22.0);
  return roundTo(clamp(efg + tov + reb + fta + ftPctEdge + (h3 - a3), -6.5, 6.5), 2);
}

function calcScheduleFatigue(
  teamStats: Partial<TeamStatsEntry>,
  teamAbbr: string,
  venueAbbr: string,
  shortName: string,
  isHomeTonight: boolean,
  evDt: Date | null,
  teamSchedule: Map<string, ScheduleEntry[]>
) {
  const def = {
    is_b2b: false,
    b2b_type: null as string | null,
    three_in_four: false,
    rest_days: 2,
    road_trip_len: 0,
    east_travel: false,
    fatigue_pts: 0.0,
  };
  if (!evDt) return def;

  const evUsDate = getDatePartsInTZ(evDt, 'America/New_York').ymd;
  const history = new Map<string, { us_date: string; is_home: boolean; opp_abbr: string; dt_utc: Date | null }>();

  for (const g of teamStats.recent_logs ?? []) {
    if (g.date && g.date < evUsDate) {
      history.set(g.date, { us_date: g.date, is_home: g.is_home, opp_abbr: g.opp_abbr ?? '', dt_utc: null });
    }
  }
  for (const item of teamSchedule.get(shortName.toLowerCase()) ?? []) {
    if ((evDt.getTime() - item.dt_utc.getTime()) / 1000 >= 28800 && item.us_date < evUsDate) {
      history.set(item.us_date, item);
    }
  }

  const prior = Array.from(history.values()).sort((a, b) => b.us_date.localeCompare(a.us_date));
  const prev = prior[0] ?? null;

  let isB2b = false;
  let b2bType: string | null = null;
  if (prev) {
    const calDiff = daysBetweenYmd(evUsDate, prev.us_date);
    const hrsDiff = prev.dt_utc ? (evDt.getTime() - prev.dt_utc.getTime()) / 3_600_000 : null;
    if (calDiff === 1 || (hrsDiff !== null && hrsDiff >= 10.0 && hrsDiff <= 38.0 && calDiff <= 1)) {
      isB2b = true;
      b2bType = `${prev.is_home ? 'Home' : 'Away'}-${isHomeTonight ? 'Home' : 'Away'}`;
    }
  }

  const recent3d = prior.filter((g) => {
    const d = daysBetweenYmd(evUsDate, g.us_date);
    return d >= 1 && d <= 3;
  }).length;
  const threeInFour = recent3d >= 2 && isB2b;
  const restDays = isB2b ? 0 : Math.max(prev ? Math.min(daysBetweenYmd(evUsDate, prev.us_date) - 1, 4) : 2, 0);

  let roadTripLen = 0;
  if (!isHomeTonight) {
    roadTripLen = 1;
    for (const g of prior) {
      if (!g.is_home) roadTripLen++;
      else break;
    }
  }

  let eastTravel = false;
  if (prev && restDays <= 1) {
    const prevHost = prev.is_home ? teamAbbr : prev.opp_abbr;
    const prevTz = (TEAM_GEO[prevHost] ?? [-6, 0])[0];
    const destTz = (TEAM_GEO[venueAbbr] ?? [prevTz, 0])[0];
    if (destTz - prevTz >= 2) eastTravel = true;
  }

  let pts = 0.0;
  if (isB2b) {
    const mapPen: Record<string, number> = { 'Away-Away': 3.1, 'Home-Away': 2.9, 'Away-Home': 1.6 };
    pts -= mapPen[b2bType ?? ''] ?? 1.5;
  }
  if (threeInFour) pts -= 1.1;
  if (roadTripLen >= 4) pts -= 1.1;
  else if (roadTripLen === 3) pts -= 0.6;
  if (eastTravel) pts -= 0.7;

  return {
    is_b2b: isB2b,
    b2b_type: b2bType,
    three_in_four: threeInFour,
    rest_days: restDays,
    road_trip_len: roadTripLen,
    east_travel: eastTravel,
    fatigue_pts: roundTo(pts, 2),
  };
}

async function buildHistoricalInjuriesForGame(
  evId: string,
  hId: number | null,
  aId: number | null,
  hAbbr: string,
  aAbbr: string,
  hNick: string,
  aNick: string,
  cutoffUsDate: string,
  playerBundle: PlayerBundle | null,
  appearances: PlayerAppearances | null,
  teamStatsMap: Map<number, TeamStatsEntry>
): Promise<{ histInjuries: InjuryItem[]; excludedPidsByTid: Map<number, Set<number>>; closingOdds: GameOddsInfo | null }> {
  const { dnps: espnDnp, closingOdds } = await fetchEspnGameSummaryData(evId);
  const byPidTid = appearances?.by_pid_tid ?? new Map<string, Set<string>>();
  const firstByPidTid = appearances?.first_by_pid_tid ?? new Map<string, string>();

  const histInjuries: InjuryItem[] = [];
  const excludedPidsByTid = new Map<number, Set<number>>();

  const pairs: Array<[number | null, string, string]> = [
    [hId, hAbbr, hNick],
    [aId, aAbbr, aNick],
  ];

  for (const [tid, abbr, nick] of pairs) {
    if (!tid) continue;
    const ts = teamStatsMap.get(tid);
    const teamDates = Array.from(
      new Set((ts?.raw_logs ?? []).filter((g) => g.date && g.date < cutoffUsDate).map((g) => g.date!))
    ).sort((a, b) => b.localeCompare(a));
    const l5Dates = new Set(teamDates.slice(0, 5));
    const espnTeamDnp = espnDnp[abbr] ?? {};
    const exclSet = new Set<number>();
    excludedPidsByTid.set(tid, exclSet);
    const tmeta = TEAM_BY_ID.get(tid);
    const teamFull = tmeta?.full_name ?? abbr;

    if (!playerBundle) continue;

    for (const [pid, p] of playerBundle.by_id.entries()) {
      if (p.team_id !== tid) continue;
      const key = `${pid}:${tid}`;
      const firstD = firstByPidTid.get(key);
      if (firstD && firstD > cutoffUsDate) {
        exclSet.add(pid);
        continue;
      }

      const canonP = canonicalNorm(p.name);
      const nosufP = stripSuffix(canonP);
      const espnReason = espnTeamDnp[canonP] ?? espnTeamDnp[nosufP];
      if (!espnReason) continue;

      const playedDates = byPidTid.get(key) ?? new Set<string>();
      const histGp = Array.from(playedDates).filter((d) => d < cutoffUsDate).length;
      const recentMissedL5 = l5Dates.size > 0 ? Array.from(l5Dates).filter((d) => !playedDates.has(d)).length : null;

      histInjuries.push({
        player_id: pid,
        team: teamFull,
        team_nickname: nick ? nick.toLowerCase() : (tmeta?.nickname ?? '').toLowerCase(),
        player: p.name,
        norm_player: canonP,
        position: '',
        status: 'Out',
        source: 'ESPN Boxscore DNP',
        ppg: p.ppg,
        rpg: p.rpg,
        apg: p.apg,
        fg3m: p.fg3m,
        gp: histGp,
        recent_missed_l5: recentMissedL5,
        impact_pts: p.impact_pts,
        def_score: p.def_score,
        team_id: tid,
        details: espnReason,
      });
    }
  }

  return { histInjuries, excludedPidsByTid, closingOdds };
}

async function evaluateEventPrediction(
  ev: any,
  teamStats: Map<number, TeamStatsEntry>,
  rosterProfiles: { profiles: Map<number, RosterProfile>; leagueAvgs: [number, number, number] },
  injData: InjuryItem[],
  notSubmittedIds: Set<number>,
  newsArticles: NewsArticle[],
  teamSchedule: Map<string, ScheduleEntry[]>,
  returningPlayers?: Set<string>,
  pitNetCache?: Map<string, Map<number, number>>,
  playerBundle?: PlayerBundle | null,
  appearances?: PlayerAppearances | null
): Promise<GamePrediction> {
  const comp = ev?.competitions?.[0] ?? {};
  const statusObj = comp?.status?.type ?? {};
  const rawState = String(statusObj.state ?? 'pre');
  const state = rawState === 'in' ? 'live' : rawState === 'post' ? 'ended' : 'upcoming';

  const evDt = parseIsoUtc(ev?.date);
  const phtTime = formatPhtTime(ev?.date);
  const liveDetail = String(statusObj.shortDetail ?? '');
  const statusText =
    state === 'upcoming'
      ? phtTime || liveDetail || 'Scheduled'
      : state === 'ended'
      ? phtTime
        ? `Final · ${phtTime}`
        : 'Final'
      : liveDetail || 'In Progress';

  const competitors: any[] = comp?.competitors ?? [];
  const homeC = competitors.find((c) => c.homeAway === 'home') ?? {};
  const awayC = competitors.find((c) => c.homeAway === 'away') ?? {};
  const hTeam = homeC.team ?? {};
  const aTeam = awayC.team ?? {};

  const { id: hId, stats: hMatched } = matchNbaTeam(hTeam, teamStats);
  const { id: aId, stats: aMatched } = matchNbaTeam(aTeam, teamStats);

  let hBase = hMatched ?? ({} as Partial<TeamStatsEntry>);
  let aBase = aMatched ?? ({} as Partial<TeamStatsEntry>);

  const rawHAbbr = String(hTeam.abbreviation ?? 'HOME').toUpperCase();
  const rawAAbbr = String(aTeam.abbreviation ?? 'AWAY').toUpperCase();
  const hAbbr = hBase.abbr || ESPN_TO_NBA_ABBR[rawHAbbr] || rawHAbbr;
  const aAbbr = aBase.abbr || ESPN_TO_NBA_ABBR[rawAAbbr] || rawAAbbr;
  const hNick = hBase.nickname || String(hTeam.shortDisplayName ?? '');
  const aNick = aBase.nickname || String(aTeam.shortDisplayName ?? '');

  const defProf: RosterProfile = {
    star_name: '',
    star_share: 0.22,
    active_talent: 80.0,
    support_talent: 50.0,
    active_def_sum: 20.0,
    retention: 1.0,
    supporting_net: 0.0,
    best_defender: '',
    best_def_score: 0.0,
    talent_vs_avg: 0.0,
    support_vs_avg: 0.0,
    def_vs_avg: 0.0,
    fragility_pen: 0.0,
  };

  let hProf = (hId ? rosterProfiles.profiles.get(hId) : undefined) ?? defProf;
  let aProf = (aId ? rosterProfiles.profiles.get(aId) : undefined) ?? defProf;
  let activeInjData = injData;
  let activeNotSubmitted = notSubmittedIds;
  let activeReturning = returningPlayers;
  const nowMs = Date.now();
  const cutoffUsDate = evDt
    ? getDatePartsInTZ(evDt, 'America/New_York').ymd
    : getDatePartsInTZ(new Date(), 'America/New_York').ymd;

  let histClosingOdds: GameOddsInfo | null = null;
  if (state === 'ended' && evDt && teamStats.size > 0) {
    let pitNetLookup = pitNetCache?.get(cutoffUsDate);
    if (!pitNetLookup) {
      pitNetLookup = new Map<number, number>();
      for (const [tid, ts] of teamStats.entries()) {
        const sub = ts.raw_logs.filter((g) => g.date && g.date < cutoffUsDate);
        pitNetLookup.set(
          tid,
          sub.length > 0
            ? (sub.reduce((acc, g) => acc + g.pm, 0) / sub.length) * (100.0 / Math.max(ts.pace || 99.0, 90.0))
            : 0.0
        );
      }
      pitNetCache?.set(cutoffUsDate, pitNetLookup);
    }

    if (hId && teamStats.has(hId)) hBase = buildPitTeamStats(hId, teamStats, cutoffUsDate, pitNetLookup);
    if (aId && teamStats.has(aId)) aBase = buildPitTeamStats(aId, teamStats, cutoffUsDate, pitNetLookup);

    const isStalePast = (nowMs - evDt.getTime()) / 1000 > 86400;
    if (isStalePast || (playerBundle && appearances)) {
      const { histInjuries, excludedPidsByTid, closingOdds } = await buildHistoricalInjuriesForGame(
        String(ev.id),
        hId,
        aId,
        hAbbr,
        aAbbr,
        hNick,
        aNick,
        cutoffUsDate,
        playerBundle ?? null,
        appearances ?? null,
        teamStats
      );
      histClosingOdds = closingOdds;
      activeInjData = histInjuries;
      activeNotSubmitted = new Set();
      activeReturning = new Set();

      if (playerBundle) {
        const [avgAct, avgSup, avgDef] = rosterProfiles.leagueAvgs;
        const histAvail = buildStatusAvailMap(histInjuries);
        const allPVals = Array.from(playerBundle.by_id.values());
        if (hId) {
          const hPlayers = allPVals.filter((p) => p.team_id === hId);
          hProf = finalizeTeamProfileVsAvg(
            computeSingleTeamRawProfile(hPlayers, hBase.gp ?? 10, histAvail, excludedPidsByTid.get(hId)),
            avgAct,
            avgSup,
            avgDef
          );
        }
        if (aId) {
          const aPlayers = allPVals.filter((p) => p.team_id === aId);
          aProf = finalizeTeamProfileVsAvg(
            computeSingleTeamRawProfile(aPlayers, aBase.gp ?? 10, histAvail, excludedPidsByTid.get(aId)),
            avgAct,
            avgSup,
            avgDef
          );
        }
      }
    }
  }

  const hStats = { ...hBase, ...hProf };
  const aStats = { ...aBase, ...aProf };

  const parseL5 = (rec?: string): [number, number] => {
    try {
      const parts = (rec ?? '2-3').split('-').map(Number);
      if (parts.length === 2 && Number.isFinite(parts[0]) && Number.isFinite(parts[1])) {
        return [parts[0], parts[0] + parts[1]];
      }
    } catch {
      // ignore
    }
    return [2, 5];
  };

  const [hL5W, hL5N] = parseL5(hStats.l5_record);
  const [aL5W, aL5N] = parseL5(aStats.l5_record);
  const hSlumping = hL5N >= 4 && hL5W <= 1;
  const aSlumping = aL5N >= 4 && aL5W <= 1;

  const hL5Dates = (hStats.recent_logs ?? []).slice(0, 5).map((g) => g.date);
  const aL5Dates = (aStats.recent_logs ?? []).slice(0, 5).map((g) => g.date);

  const { penalty: hInjPen, notes: hInjNotes } = calcTeamInjuryPenalty(
    hId,
    hNick,
    hStats.gp ?? 10,
    activeInjData,
    hSlumping,
    activeReturning,
    appearances,
    hL5Dates,
    cutoffUsDate
  );
  const { penalty: aInjPen, notes: aInjNotes } = calcTeamInjuryPenalty(
    aId,
    aNick,
    aStats.gp ?? 10,
    activeInjData,
    aSlumping,
    activeReturning,
    appearances,
    aL5Dates,
    cutoffUsDate
  );

  const hFat = calcScheduleFatigue(hStats, hAbbr, hAbbr, String(hTeam.shortDisplayName ?? ''), true, evDt, teamSchedule);
  const aFat = calcScheduleFatigue(aStats, aAbbr, hAbbr, String(aTeam.shortDisplayName ?? ''), false, evDt, teamSchedule);

  const hAlt = (TEAM_GEO[hAbbr] ?? [-6, 0])[1];
  const aAlt = (TEAM_GEO[aAbbr] ?? [-6, 0])[1];
  let altEdge = Math.max(0.0, hAlt - aAlt);
  if (altEdge > 0 && (aFat.is_b2b || aFat.rest_days <= 1)) {
    altEdge += 0.55;
  }

  const dynPower = (st: typeof hStats, locKey: 'home_net' | 'road_net', injN: number, slumping: boolean): [number, boolean] => {
    const ret = st.retention ?? 1.0;
    const wp = (st.wins ?? 0) / Math.max(st.gp ?? 1, 1);
    const l12Form = st.l12_sos_form ?? st.l8_sos_form ?? 0;
    const retScale = ret < 0.9 ? (wp >= 0.56 && l12Form > 0 ? Math.max(ret, 0.88) : Math.max(ret, 0.78)) : 1.0;
    const stale = ((ret <= 0.78 || injN >= 2) && slumping) || (ret <= 0.84 && wp < 0.55);
    if (stale) {
      return [
        0.26 * (st.sos_adj_net ?? 0) * retScale +
          0.44 * l12Form +
          0.18 * (st.l8_sos_form ?? 0) +
          0.12 * (st[locKey] ?? 0),
        true,
      ];
    }
    return [
      0.56 * (st.sos_adj_net ?? 0) * retScale +
        0.28 * l12Form +
        0.16 * (st[locKey] ?? 0),
      false,
    ];
  };

  const [hPower, hStale] = dynPower(hStats, 'home_net', hInjNotes.length, hSlumping);
  const [aPower, aStale] = dynPower(aStats, 'road_net', aInjNotes.length, aSlumping);

  const hRet = hStats.retention ?? 1.0;
  const aRet = aStats.retention ?? 1.0;
  const hWp = (hStats.wins ?? 0) / Math.max(hStats.gp ?? 1, 1);
  const aWp = (aStats.wins ?? 0) / Math.max(aStats.gp ?? 1, 1);
  const hWpEff = (hStale ? Math.min(hWp, 0.44) : hWp) * clamp(hRet, 0.75, 1.0);
  const aWpEff = (aStale ? Math.min(aWp, 0.44) : aWp) * clamp(aRet, 0.75, 1.0);
  let winPctEdge = (hWpEff - aWpEff) * 1.4;

  // Anchor active lineup rating to proven SOS efficiency + availability drop-off from full strength
  const hDrop = Math.max(0.0, 0.95 - hRet) * 18.0;
  const aDrop = Math.max(0.0, 0.95 - aRet) * 18.0;
  const hTal = roundTo(
    clamp((hStats.sos_adj_net ?? 0.0) * 0.78 + clamp((hStats.talent_vs_avg ?? 0.0) * 0.25, -3.0, 3.0) - hDrop, -12.0, 12.0),
    1
  );
  const aTal = roundTo(
    clamp((aStats.sos_adj_net ?? 0.0) * 0.78 + clamp((aStats.talent_vs_avg ?? 0.0) * 0.25, -3.0, 3.0) - aDrop, -12.0, 12.0),
    1
  );
  const hSup = roundTo(
    clamp((hStats.sos_adj_net ?? 0.0) * 0.65 + clamp((hStats.support_vs_avg ?? 0.0) * 0.22, -2.5, 2.5) - hDrop * 0.75, -10.0, 10.0),
    1
  );
  const aSup = roundTo(
    clamp((aStats.sos_adj_net ?? 0.0) * 0.65 + clamp((aStats.support_vs_avg ?? 0.0) * 0.22, -2.5, 2.5) - aDrop * 0.75, -10.0, 10.0),
    1
  );
  const talentDiff = hTal - aTal;
  const supportDiff = hSup - aSup;
  // De-stack correlated roster / net rating signals so edges don't double-count sos_adj_net
  const rawTalTiebreak = clamp(((hStats.talent_vs_avg ?? 0.0) - (aStats.talent_vs_avg ?? 0.0)) * 0.03, -0.6, 0.6);
  const talentEdge = clamp((aDrop - hDrop) * 0.16 + rawTalTiebreak, -1.6, 1.6);

  // Anchor team defense to actual defensive rating (points allowed / 100 poss) rather than proxy hustle counts
  const hDefV = roundTo(
    clamp((113.5 - (hStats.def_rating ?? 113.5)) * 0.75 + clamp(hStats.def_vs_avg ?? 0.0, -8.0, 8.0) * 0.15 - hDrop * 0.25, -7.0, 7.0),
    1
  );
  const aDefV = roundTo(
    clamp((113.5 - (aStats.def_rating ?? 113.5)) * 0.75 + clamp(aStats.def_vs_avg ?? 0.0, -8.0, 8.0) * 0.15 - aDrop * 0.25, -7.0, 7.0),
    1
  );
  const defBlendEdge = clamp((hDefV - aDefV) * 0.16, -1.6, 1.6);

  let defMismatchAdj = 0.0;
  let defMismatchNote: string | null = null;
  if (hDefV <= -1.5 && aDefV >= 2.2) {
    defMismatchAdj = -Math.min((aDefV - hDefV) * 0.10, 0.8);
    defMismatchNote = `Defensive Mismatch Warning: ${aAbbr} (${aDefV >= 0 ? '+' : ''}${aDefV.toFixed(1)} Def) vs ${hAbbr} (${hDefV >= 0 ? '+' : ''}${hDefV.toFixed(1)} Def)`;
  } else if (aDefV <= -1.5 && hDefV >= 2.2) {
    defMismatchAdj = Math.min((hDefV - aDefV) * 0.10, 0.8);
    defMismatchNote = `Defensive Mismatch Warning: ${hAbbr} (${hDefV >= 0 ? '+' : ''}${hDefV.toFixed(1)} Def) vs ${aAbbr} (${aDefV >= 0 ? '+' : ''}${aDefV.toFixed(1)} Def)`;
  }

  const hustleEdge = clamp(((hStats.hustle_edge ?? 0.0) - (aStats.hustle_edge ?? 0.0)) * 0.18, -0.7, 0.7);

  const hL12Sos = hStats.l12_sos_form ?? hStats.l8_sos_form ?? 0;
  const aL12Sos = aStats.l12_sos_form ?? aStats.l8_sos_form ?? 0;

  let activeOverride = 0.0;
  let overrideNote: string | null = null;
  if (
    aRet <= 0.85 &&
    hRet >= 0.90 &&
    hRet - aRet >= 0.10 &&
    talentDiff >= 2.5 &&
    hPower < aPower
  ) {
    activeOverride = Math.min((hRet - aRet) * 6.5 + talentDiff * 0.12, 1.6);
    winPctEdge *= 0.6;
    overrideNote = `Active-Lineup Override: ${hAbbr} significantly healthier tonight (+${activeOverride.toFixed(1)} pts)`;
  } else if (
    hRet <= 0.85 &&
    aRet >= 0.90 &&
    aRet - hRet >= 0.10 &&
    talentDiff <= -2.5 &&
    aPower < hPower
  ) {
    activeOverride = -Math.min((aRet - hRet) * 6.5 + Math.abs(talentDiff) * 0.12, 1.6);
    winPctEdge *= 0.6;
    overrideNote = `Active-Lineup Override: ${aAbbr} significantly healthier tonight (${activeOverride.toFixed(1)} pts)`;
  }

  const hFraud = hPower >= 2.0 && hTal <= -2.5 ? Math.min(Math.abs(hTal) * 0.1, 1.0) : 0.0;
  const aFraud = aPower >= 2.0 && aTal <= -2.5 ? Math.min(Math.abs(aTal) * 0.1, 1.0) : 0.0;
  const fraudAdj = aFraud - hFraud;

  const ffEdge = calcFourFactorsEdge(hStats, aStats);
  const hLuck = hStale && (hStats.shooting_luck_adj ?? 0.0) > 0 ? 0.0 : hStats.shooting_luck_adj ?? 0.0;
  const aLuck = aStale && (aStats.shooting_luck_adj ?? 0.0) > 0 ? 0.0 : aStats.shooting_luck_adj ?? 0.0;
  const luckEdge = hLuck - aLuck;

  const effFrag = (st: typeof hStats, oppSt: typeof aStats) => {
    const fp = st.fragility_pen ?? 0.0;
    if (fp <= 0) return 0.0;
    const hiding = clamp(((st.sos_adj_net ?? 0.0) + 3.0) / 4.0, 0.0, 1.0);
    const oppMult = (oppSt.def_rating ?? 113.5) <= 112.0 || (oppSt.def_vs_avg ?? 0.0) >= 2.5 ? 1.2 : 0.9;
    return fp * hiding * oppMult * 0.7;
  };

  const depthEdge = effFrag(aStats, hStats) - effFrag(hStats, aStats);
  const clutchEdge = ((hStats.clutch_win_pct ?? 0.5) - 0.5 - ((aStats.clutch_win_pct ?? 0.5) - 0.5)) * 1.4;
  const restDiff = hFat.rest_days - aFat.rest_days;
  const fatigueEdge =
    hFat.fatigue_pts -
    aFat.fatigue_pts +
    altEdge +
    (Math.abs(restDiff) >= 2 ? clamp(restDiff * 0.4, -1.2, 1.2) : 0.0);

  // L10-L15 SOS-adjusted form instead of noisy raw L5 W-L counts
  const formEdge = clamp((hL12Sos - aL12Sos) * 0.08, -1.0, 1.0);
  const ffMult = 0.34 * Math.max(Math.min(hRet, aRet), 0.75);

  const hH2h = (aId && hStats.h2h_by_opp?.[aId]) || [];
  const hH2hW = hH2h.filter((g) => g.wl === 'W').length;
  const aH2hW = hH2h.length - hH2hW;
  let h2hEdge = 0.0;
  if (hH2h.length > 0) {
    const avgH2hPm =
      hH2h.reduce((acc, g) => acc + clamp(g.pm ?? g.my_pts - g.opp_pts, -16.0, 16.0), 0) / hH2h.length;
    const h2hWinTerm = (hH2hW - aH2hW) * 0.65;
    const h2hMarginTerm = avgH2hPm * 0.14 * Math.min(hH2h.length / 2.0, 1.0);
    const h2hScale = Math.max(0.6, Math.min(hRet, aRet));
    h2hEdge = roundTo(clamp((h2hWinTerm + h2hMarginTerm) * h2hScale, -2.5, 2.5), 2);
  }

  const rawPureMargin =
    hPower -
    aPower +
    1.5 +
    winPctEdge +
    talentEdge +
    defBlendEdge +
    defMismatchAdj +
    hustleEdge +
    activeOverride +
    fraudAdj +
    ffMult * ffEdge +
    luckEdge +
    depthEdge +
    clutchEdge +
    fatigueEdge +
    formEdge +
    h2hEdge +
    (aInjPen - hInjPen);

  // Compress inflated pure stat margins toward realistic NBA single-game spread distribution
  const absRaw = Math.abs(rawPureMargin);
  const pureHomeMargin =
    Math.sign(rawPureMargin) *
    (absRaw <= 8.0 ? absRaw * 0.70 : 8.0 * 0.70 + Math.tanh((absRaw - 8.0) / 7.5) * 6.0);

  let oddsInfo = extractEspnOdds(comp);
  if (state === 'ended' && !oddsInfo.spread && !oddsInfo.home_spread_line) {
    if (!histClosingOdds) {
      const summaryData = await fetchEspnGameSummaryData(String(ev.id));
      histClosingOdds = summaryData.closingOdds;
    }
    if (histClosingOdds) {
      oddsInfo = {
        spread: histClosingOdds.spread ?? oddsInfo.spread,
        over_under: histClosingOdds.over_under ?? oddsInfo.over_under,
        home_ml: histClosingOdds.home_ml ?? oddsInfo.home_ml,
        away_ml: histClosingOdds.away_ml ?? oddsInfo.away_ml,
        home_spread_line: histClosingOdds.home_spread_line ?? oddsInfo.home_spread_line,
      };
    }
  }

  const vegasHomeMargin = parseVegasHomeMargin(oddsInfo, hAbbr, aAbbr);
  const projMargin =
    vegasHomeMargin !== null ? 0.65 * pureHomeMargin + 0.35 * vegasHomeMargin : pureHomeMargin;

  // Shooting-variance & late-game collapse sensitivity for the projected favorite
  const favIsHome = projMargin >= 0;
  const favStats = favIsHome ? hStats : aStats;
  const favAbbrVar = favIsHome ? hAbbr : aAbbr;
  const fav3Par = favStats.fg3a_rate ?? 0.4;
  const favFtPct = favStats.ft_pct ?? 0.775;

  let sigmaExpand = 0.0;
  const varReasons: string[] = [];
  if (fav3Par >= 0.425) {
    sigmaExpand += clamp((fav3Par - 0.42) * 16.0, 0.4, 1.3);
    varReasons.push(`high 3PT rate (${Math.round(fav3Par * 100)}%)`);
  }
  if (favFtPct < 0.76) {
    sigmaExpand += clamp((0.765 - favFtPct) * 26.0, 0.4, 1.2);
    varReasons.push(`volatile FT% (${(favFtPct * 100).toFixed(1)}%)`);
  }
  const varianceWarning =
    varReasons.length > 0 && Math.abs(projMargin) >= 2.5
      ? `Variance Risk (${favAbbrVar}): ${varReasons.join(' + ')} widens late-game swing range`
      : null;

  // Calibrated NBA single-game margin std dev (~12.6 pts baseline + variance expansion -> realistic 12–88%)
  const effectiveSigma = 12.6 + sigmaExpand;
  const homeWinProb = Math.max(12, Math.min(88, Math.round(normalCdf(projMargin, 0, effectiveSigma) * 100.0)));
  const awayWinProb = 100 - homeWinProb;
  const homeFairOdds = probToFairOdds(homeWinProb);
  const awayFairOdds = probToFairOdds(awayWinProb);

  const avgPace = ((hStats.pace ?? 99.0) + (aStats.pace ?? 99.0)) / 2.0;
  const rtgTotal =
    (((hStats.off_rating ?? 112.0) +
      (aStats.def_rating ?? 112.0) +
      (aStats.off_rating ?? 112.0) +
      (hStats.def_rating ?? 112.0)) /
      2.0) *
    (avgPace / 100.0);
  const ppgTotal =
    ((hStats.l10_ppg ?? 112.0) +
      (hStats.opp_ppg ?? 112.0) +
      (aStats.l10_ppg ?? 112.0) +
      (aStats.opp_ppg ?? 112.0)) /
    2.0;
  const baseTotal =
    0.6 * rtgTotal +
    0.4 * ppgTotal -
    (hInjPen + aInjPen) * 0.45 -
    (hFat.is_b2b ? 1.2 : 0.0) -
    (aFat.is_b2b ? 1.2 : 0.0);

  let projHomeScore = Math.round((baseTotal + projMargin) / 2.0);
  let projAwayScore = Math.round((baseTotal - projMargin) / 2.0);
  if (projHomeScore === projAwayScore) {
    if (projMargin >= 0) projHomeScore += 1;
    else projAwayScore += 1;
  }
  const projTotal = projHomeScore + projAwayScore;

  const seasonGap =
    hWp * 12.0 + (hStats.sos_adj_net ?? 0.0) * 0.65 - (aWp * 12.0 + (aStats.sos_adj_net ?? 0.0) * 0.65);
  let upsetTag: string | null = null;
  let upsetNote: string | null = null;
  let isUpsetPick = false;

  if (Math.abs(seasonGap) >= 0.75) {
    const dogIsHome = seasonGap < 0;
    const dogAbbr = dogIsHome ? hAbbr : aAbbr;
    const favAbbr = dogIsHome ? aAbbr : hAbbr;
    const dogProb = dogIsHome ? homeWinProb : awayWinProb;
    const dogMargin = dogIsHome ? projMargin : -projMargin;
    const dogWp = dogIsHome ? hWp : aWp;
    const dogTal = dogIsHome ? hTal : aTal;
    const favTal = dogIsHome ? aTal : hTal;
    const dogDef = dogIsHome ? hDefV : aDefV;
    const favDef = dogIsHome ? aDefV : hDefV;
    const dogL12Sos = dogIsHome ? hL12Sos : aL12Sos;
    const favL12Sos = dogIsHome ? aL12Sos : hL12Sos;
    const dogFat = dogIsHome ? hFat.fatigue_pts : aFat.fatigue_pts;
    const favFat = dogIsHome ? aFat.fatigue_pts : hFat.fatigue_pts;
    const dogH2hW = dogIsHome ? hH2hW : aH2hW;
    const favH2hW = dogIsHome ? aH2hW : hH2hW;
    const favFrag = dogIsHome ? aStats.fragility_pen ?? 0 : hStats.fragility_pen ?? 0;

    const dogEdges: string[] = [];
    if (dogTal - favTal > 1.5) dogEdges.push('stronger shrunk active lineup');
    if (dogDef - favDef > 1.5) dogEdges.push('stronger defense');
    if (dogL12Sos - favL12Sos > 1.2) dogEdges.push('better L12 SOS form');
    if (hH2h.length > 0 && dogH2hW > favH2hW) dogEdges.push('season H2H series lead');
    if (dogFat - favFat > 0.8) dogEdges.push('rest/travel edge');
    if (favFrag >= 1.2) dogEdges.push('opponent no-help star fragility');

    // Guard against sub-.400 teams flipping into favored upset picks off short hot streaks without lineup superiority
    const weakDogBlocked = dogWp < 0.40 && dogTal <= favTal + 1.0 && dogFat <= favFat + 1.5;

    if (!weakDogBlocked && dogMargin >= 0.8 && dogProb >= 53 && dogEdges.length >= 1) {
      isUpsetPick = true;
      upsetTag = `UPSET PICK · ${dogAbbr} (${dogProb}%)`;
      upsetNote = `Model Upset Pick: ${dogAbbr} (worse season profile than ${favAbbr}) projected to win by ${dogMargin.toFixed(1)} (${dogEdges.join(', ')})`;
    } else if (dogProb >= 43 && dogEdges.length >= 2) {
      upsetTag = `UPSET WATCH · ${dogAbbr} (${dogProb}%)`;
      upsetNote = `Model Upset Watch: ${dogAbbr} carries upset risk (${dogProb}%) via ${dogEdges.join(', ')}`;
    }
  }

  const refMs = state === 'ended' && evDt ? evDt.getTime() : nowMs;
  const gameNews: GameNewsAlert[] = [];
  for (const a of newsArticles) {
    if (!a.is_alert) continue;
    const pubDt = parseIsoUtc(a.published);
    if (pubDt && (pubDt.getTime() > refMs || (refMs - pubDt.getTime()) / 1000 > 172800)) continue;
    if ((hId && a.team_ids.includes(hId)) || (aId && a.team_ids.includes(aId))) {
      gameNews.push({ title: a.title, source: a.source, tags: a.tags, url: a.url });
    }
    if (gameNews.length >= 3) break;
  }

  let h2hLine = 'Season H2H Series: First meeting this season (0.0 pts)';
  if (hH2h.length > 0) {
    const lg = hH2h[0];
    const h2hImpactLbl =
      h2hEdge >= 0 ? `${hAbbr} +${h2hEdge.toFixed(1)} pts` : `${aAbbr} +${Math.abs(h2hEdge).toFixed(1)} pts`;
    h2hLine = `Season H2H Series (${hH2h.length}g): ${hAbbr} ${hH2hW}-${aH2hW} ${aAbbr} (${h2hImpactLbl} · Last ${lg.date}: ${aAbbr} ${lg.opp_pts} - ${hAbbr} ${lg.my_pts})`;
  }

  const pureWinner = pureHomeMargin >= 0 ? hAbbr : aAbbr;
  const marketDisagreement =
    vegasHomeMargin !== null ? roundTo(pureHomeMargin - vegasHomeMargin, 1) : null;
  const marketSpreadText =
    vegasHomeMargin !== null
      ? oddsInfo.spread ||
        (Math.abs(vegasHomeMargin) < 0.05
          ? 'PK'
          : `${vegasHomeMargin > 0 ? hAbbr : aAbbr} -${Math.abs(vegasHomeMargin).toFixed(1)}`)
      : null;

  const fmtSigned = (v: number) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}`;
  const reasons: string[] = [
    `SOS-Adjusted Power: ${hAbbr} (${fmtSigned(hPower)}, SOS ${fmtSigned(hStats.sos ?? 0)}) vs ${aAbbr} (${fmtSigned(aPower)}, SOS ${fmtSigned(aStats.sos ?? 0)})`,
    `Shrunk Active Talent (vs Avg): ${hAbbr} (${fmtSigned(hTal)}, ${Math.round(hRet * 100)}% healthy) vs ${aAbbr} (${fmtSigned(aTal)}, ${Math.round(aRet * 100)}% healthy)`,
    `Active Support Cast (#2–#8): ${hAbbr} (${fmtSigned(hSup)}) vs ${aAbbr} (${fmtSigned(aSup)})`,
    `Defense & Hustle: ${hAbbr} (Def ${fmtSigned(hDefV)}, Anchor: ${hStats.best_defender || 'N/A'}) vs ${aAbbr} (Def ${fmtSigned(aDefV)}, Anchor: ${aStats.best_defender || 'N/A'})`,
    `Four Factors & 3PT Clash: ${ffEdge >= 0 ? hAbbr : aAbbr} edge (${Math.abs(ffEdge).toFixed(1)} raw pts, ORB ${(hStats.oreb_pct ?? 0.25) > (aStats.oreb_pct ?? 0.25) ? hAbbr : aAbbr}) · 3PT Luck Swing: ${fmtSigned(luckEdge)} pts`,
    `Rest & L12 SOS Form: ${hAbbr} (L12 ${fmtSigned(hL12Sos)}, L10 ${hStats.l10_record ?? 'N/A'}, ${hFat.rest_days}d rest) vs ${aAbbr} (L12 ${fmtSigned(aL12Sos)}, L10 ${aStats.l10_record ?? 'N/A'}, ${aFat.rest_days}d rest)`,
    h2hLine,
    `Pure Quant Margin: ${pureWinner} by ${Math.abs(pureHomeMargin).toFixed(1)} pts`,
    `Market Spread Anchor: ${
      marketSpreadText !== null && vegasHomeMargin !== null
        ? `${marketSpreadText} (65/35 blend, Δ ${Math.abs(pureHomeMargin - vegasHomeMargin).toFixed(1)} pts)`
        : 'Odds pending (100% pure quant model)'
    }`,
    `Projected Score: ${aAbbr} ${projAwayScore} – ${hAbbr} ${projHomeScore} (Total: ${projTotal}, σ=${effectiveSigma.toFixed(1)})`,
  ];

  if (varianceWarning) reasons.push(varianceWarning);
  if (altEdge > 0) reasons.push(`${hAbbr} Home Altitude Edge (+${altEdge.toFixed(1)} pts)`);
  if (defMismatchNote) reasons.push(defMismatchNote);
  if (hFraud > 0) reasons.push(`${hAbbr} Weak Active Lineup Warning (record outpaces active talent, -${hFraud.toFixed(1)} pts)`);
  if (aFraud > 0) reasons.push(`${aAbbr} Weak Active Lineup Warning (record outpaces active talent, -${aFraud.toFixed(1)} pts)`);
  if ((hStats.fragility_pen ?? 0) >= 1.2) reasons.push(`${hAbbr} No-Help Star Warning (${hStats.star_name || 'Star'} carrying weak active cast)`);
  if ((aStats.fragility_pen ?? 0) >= 1.2) reasons.push(`${aAbbr} No-Help Star Warning (${aStats.star_name || 'Star'} carrying weak active cast)`);
  if (upsetNote) reasons.unshift(upsetNote);
  if (overrideNote) reasons.unshift(overrideNote);

  for (const [ab, fat] of [[hAbbr, hFat], [aAbbr, aFat]] as const) {
    const fNotes: string[] = [];
    if (fat.is_b2b) fNotes.push(`${fat.three_in_four ? '3-in-4 ' : ''}${fat.b2b_type ?? ''} B2B`.trim());
    if (fat.road_trip_len >= 3) fNotes.push(`Road Game #${fat.road_trip_len}`);
    if (fat.east_travel) fNotes.push('Eastward Travel');
    if (fNotes.length > 0) reasons.push(`${ab} Schedule Fatigue (${fmtSigned(fat.fatigue_pts)} pts): ${fNotes.join(', ')}`);
  }

  if (hId && activeNotSubmitted.has(hId)) reasons.push(`Official NBA Injury Report: ${hAbbr} NOT YET SUBMITTED`);
  if (aId && activeNotSubmitted.has(aId)) reasons.push(`Official NBA Injury Report: ${aAbbr} NOT YET SUBMITTED`);
  if (hInjNotes.length > 0) reasons.push(`${hAbbr} unbaked injury shock (-${hInjPen.toFixed(1)} pts): ${hInjNotes.slice(0, 5).join(', ')}`);
  if (aInjNotes.length > 0) reasons.push(`${aAbbr} unbaked injury shock (-${aInjPen.toFixed(1)} pts): ${aInjNotes.slice(0, 5).join(', ')}`);

  const hRec = homeC?.records?.[0]?.summary ?? `${hStats.wins ?? 0}-${hStats.losses ?? 0}`;
  const aRec = awayC?.records?.[0]?.summary ?? `${aStats.wins ?? 0}-${aStats.losses ?? 0}`;

  const projWinner = projMargin >= 0 ? hAbbr : aAbbr;
  let actualWinner: string | null = null;
  let modelCorrect: boolean | null = null;
  const hSc = Number(homeC?.score ?? 0);
  const aSc = Number(awayC?.score ?? 0);
  if (state === 'ended' && hSc !== aSc && (hSc > 0 || aSc > 0)) {
    actualWinner = hSc > aSc ? hAbbr : aAbbr;
    modelCorrect = projWinner === actualWinner;
  }

  return {
    game_id: String(ev.id),
    date_iso: String(ev.date ?? ''),
    state,
    status_text: statusText,
    live_detail: liveDetail,
    is_nba_cup: isNbaCupEvent(ev, comp),
    odds: oddsInfo,
    upset_tag: upsetTag,
    is_upset_pick: isUpsetPick,
    h2h_edge: h2hEdge,
    proj_total: projTotal,
    proj_home_score: projHomeScore,
    proj_away_score: projAwayScore,
    actual_winner: actualWinner,
    model_correct: modelCorrect,
    news_alerts: gameNews,
    home: {
      id: hId,
      tricode: hAbbr,
      name: String(hTeam.displayName ?? hStats.name ?? hAbbr),
      record: String(hRec),
      l5: String(hStats.l5_record ?? 'N/A'),
      score: String(homeC?.score ?? '0'),
      win_prob: homeWinProb,
      fair_odds: homeFairOdds,
      b2b: hFat.is_b2b,
      b2b_type: hFat.b2b_type,
      ml_odds: oddsInfo.home_ml,
      not_submitted: Boolean(hId && activeNotSubmitted.has(hId)),
    },
    away: {
      id: aId,
      tricode: aAbbr,
      name: String(aTeam.displayName ?? aStats.name ?? aAbbr),
      record: String(aRec),
      l5: String(aStats.l5_record ?? 'N/A'),
      score: String(awayC?.score ?? '0'),
      win_prob: awayWinProb,
      fair_odds: awayFairOdds,
      b2b: aFat.is_b2b,
      b2b_type: aFat.b2b_type,
      ml_odds: oddsInfo.away_ml,
      not_submitted: Boolean(aId && activeNotSubmitted.has(aId)),
    },
    proj_winner: projWinner,
    proj_margin: roundTo(Math.abs(projMargin), 1),
    pure_proj_winner: pureWinner,
    pure_proj_margin: roundTo(Math.abs(pureHomeMargin), 1),
    market_home_spread: vegasHomeMargin !== null ? roundTo(-vegasHomeMargin, 1) : null,
    market_disagreement: marketDisagreement,
    winner_prob: Math.max(homeWinProb, awayWinProb),
    winner_fair_odds: projMargin >= 0 ? homeFairOdds : awayFairOdds,
    summary_line: `Pick: ${projWinner} (${Math.max(homeWinProb, awayWinProb)}%, by ${roundTo(Math.abs(projMargin), 1)}) · Score: ${aAbbr} ${projAwayScore} - ${hAbbr} ${projHomeScore} (Total: ${projTotal})`,
    reasons,
    variance_warning: varianceWarning,
  };
}

async function buildDynamicContext(includeHistory = false) {
  const [teamStats, injResp, newsData, appearances] = await Promise.all([
    fetchTeamStats(),
    fetchInjuries(),
    fetchNbaNews(),
    fetchPlayerGameAppearances(),
  ]);
  const injData = injResp.injuries ?? [];
  const notSubmitted = new Set<number>(injResp.official_meta?.not_submitted_team_ids ?? []);
  const { minLimit, returning } = extractNewsSignals(newsData);
  const teamGpMap = new Map<number, number>();
  for (const [tid, ts] of teamStats.entries()) teamGpMap.set(tid, ts.gp);
  const rosterProfiles = await computeTeamRosterProfiles(teamGpMap, injData, minLimit, returning);
  const playerBundle = includeHistory ? await fetchAllPlayerStats() : null;

  return {
    teamStats,
    rosterProfiles,
    injData,
    notSubmitted,
    newsArticles: newsData.articles ?? [],
    returningPlayers: returning,
    playerBundle,
    appearances,
  };
}

export async function getTodayGames(dateParam?: string): Promise<TodayGamesResponse> {
  const targetPhtDate = dateParam && /^\d{4}-\d{2}-\d{2}$/.test(dateParam) ? dateParam : getPhtDateStr();
  const { targetEvents, teamSchedule } = await fetchEspnGamesForPhtDate(targetPhtDate);
  const hasEnded = targetEvents.some((ev) => ev?.competitions?.[0]?.status?.type?.state === 'post');
  const ctx = await buildDynamicContext(hasEnded);
  const pitNetCache = new Map<string, Map<number, number>>();

  const games = await Promise.all(
    targetEvents.map((ev) =>
      evaluateEventPrediction(
        ev,
        ctx.teamStats,
        ctx.rosterProfiles,
        ctx.injData,
        ctx.notSubmitted,
        ctx.newsArticles,
        teamSchedule,
        ctx.returningPlayers,
        pitNetCache,
        ctx.playerBundle,
        ctx.appearances
      )
    )
  );

  const ended = games.filter((g) => g.state === 'ended' && g.model_correct !== null);
  const endedCorrect = ended.filter((g) => g.model_correct).length;
  const order: Record<string, number> = { live: 0, upcoming: 1, ended: 2 };
  games.sort((a, b) => (order[a.state] ?? 1) - (order[b.state] ?? 1));

  const firstTeam = ctx.teamStats.values().next().value;
  return {
    games,
    date_pht: targetPhtDate,
    date_label: formatPhtDateLabel(targetPhtDate),
    slate_accuracy: {
      total: ended.length,
      correct: endedCorrect,
      win_pct: ended.length > 0 ? roundTo((endedCorrect / ended.length) * 100.0, 1) : null,
    },
    data_source: firstTeam?.data_source ?? 'espn_fallback',
  };
}

export async function getNewsWithSchedule(): Promise<NewsResponse> {
  const [teamStats, upcoming, newsData] = await Promise.all([
    fetchTeamStats(),
    fetchUpcomingEspnEvents(1),
    fetchNbaNews(),
  ]);
  const playingSoonIds = new Set<number>();
  for (const ev of upcoming) {
    const comp = ev?.competitions?.[0];
    if (comp?.status?.type?.state === 'post') continue;
    for (const c of comp?.competitors ?? []) {
      const { id: tid } = matchNbaTeam(c?.team, teamStats);
      if (tid) playingSoonIds.add(tid);
    }
  }
  const articles = newsData.articles.map((a) => ({
    ...a,
    playing_soon: a.team_ids.some((tid) => playingSoonIds.has(tid)),
  }));
  return {
    articles,
    transactions: newsData.transactions,
    error: null,
  };
}

export async function getAccuracyReport(days = 5): Promise<AccuracyResponse> {
  const clampedDays = clamp(Math.round(days), 1, 14);
  const ctx = await buildDynamicContext(true);
  const todayPht = getPhtDateStr();
  const pitNetCache = new Map<string, Map<number, number>>();

  let total = 0;
  let correct = 0;
  let upsetTotal = 0;
  let upsetCorrect = 0;
  let vegasTotal = 0;
  let vegasCorrect = 0;
  let atsTotal = 0;
  let atsCorrect = 0;
  let pureCorrect = 0;
  const marginErrors: number[] = [];
  const vegasMarginErrors: number[] = [];
  const pureMarginErrors: number[] = [];
  const gradedGames: GradedGame[] = [];

  for (let offset = 0; offset < clampedDays; offset++) {
    const dPht = shiftYmd(todayPht, -offset);
    const { targetEvents, teamSchedule } = await fetchEspnGamesForPhtDate(dPht);
    for (const ev of targetEvents) {
      if (ev?.competitions?.[0]?.status?.type?.state !== 'post') continue;
      const pred = await evaluateEventPrediction(
        ev,
        ctx.teamStats,
        ctx.rosterProfiles,
        ctx.injData,
        ctx.notSubmitted,
        ctx.newsArticles,
        teamSchedule,
        ctx.returningPlayers,
        pitNetCache,
        ctx.playerBundle,
        ctx.appearances
      );
      if (pred.actual_winner === null) continue;

      total++;
      if (pred.model_correct) correct++;
      if (pred.is_upset_pick) {
        upsetTotal++;
        if (pred.model_correct) upsetCorrect++;
      }

      const signedProj = pred.proj_winner === pred.home.tricode ? pred.proj_margin : -pred.proj_margin;
      const pureWinner = pred.pure_proj_winner ?? pred.proj_winner;
      const pureMarginMag = pred.pure_proj_margin ?? pred.proj_margin;
      const signedPure = pureWinner === pred.home.tricode ? pureMarginMag : -pureMarginMag;
      const signedAct = Number(pred.home.score) - Number(pred.away.score);

      if (Number.isFinite(signedAct)) {
        marginErrors.push(Math.abs(signedProj - signedAct));
        pureMarginErrors.push(Math.abs(signedPure - signedAct));
      }
      if (pureWinner === pred.actual_winner) pureCorrect++;

      const vegasHomeMargin =
        pred.market_home_spread !== null && pred.market_home_spread !== undefined
          ? -pred.market_home_spread
          : null;
      let vegasFav: string | null = null;
      let vegasSpreadLbl: string | null = pred.odds?.spread ?? null;
      let vegasGameCorrect: boolean | null = null;
      let atsResult: 'COVER' | 'LOSS' | 'PUSH' | 'NO_EDGE' | null = null;

      if (vegasHomeMargin !== null && Number.isFinite(signedAct)) {
        vegasMarginErrors.push(Math.abs(vegasHomeMargin - signedAct));
        if (!vegasSpreadLbl) {
          vegasSpreadLbl =
            Math.abs(vegasHomeMargin) < 0.05
              ? 'PK'
              : `${vegasHomeMargin > 0 ? pred.home.tricode : pred.away.tricode} -${Math.abs(vegasHomeMargin).toFixed(1)}`;
        }
        if (Math.abs(vegasHomeMargin) >= 0.05) {
          vegasFav = vegasHomeMargin > 0 ? pred.home.tricode : pred.away.tricode;
          vegasTotal++;
          vegasGameCorrect = vegasFav === pred.actual_winner;
          if (vegasGameCorrect) vegasCorrect++;
        }

        const edgeVsVegas = signedPure - vegasHomeMargin;
        const homeCoverMargin = signedAct - vegasHomeMargin;
        if (Math.abs(edgeVsVegas) < 0.5) {
          atsResult = 'NO_EDGE';
        } else if (Math.abs(homeCoverMargin) < 0.05) {
          atsResult = 'PUSH';
        } else if (edgeVsVegas * homeCoverMargin > 0) {
          atsResult = 'COVER';
          atsCorrect++;
          atsTotal++;
        } else {
          atsResult = 'LOSS';
          atsTotal++;
        }
      }

      gradedGames.push({
        game_id: pred.game_id,
        date_pht: dPht,
        matchup: `${pred.away.tricode} @ ${pred.home.tricode}`,
        score: `${pred.away.score} - ${pred.home.score}`,
        proj_winner: pred.proj_winner,
        winner_prob: pred.winner_prob,
        proj_away_score: pred.proj_away_score,
        proj_home_score: pred.proj_home_score,
        proj_margin: pred.proj_margin,
        pure_proj_winner: pureWinner,
        pure_proj_margin: roundTo(pureMarginMag, 1),
        vegas_fav: vegasFav,
        vegas_spread: vegasSpreadLbl,
        vegas_correct: vegasGameCorrect,
        ats_result: atsResult,
        actual_winner: pred.actual_winner,
        correct: pred.model_correct,
        upset_pick: pred.is_upset_pick,
        reasons: pred.reasons,
      });
    }
  }

  const brierErrors: number[] = [];
  const logLosses: number[] = [];
  const bucketDefs: Array<{ label: string; min: number; max: number }> = [
    { label: '50% – 59%', min: 50, max: 59 },
    { label: '60% – 69%', min: 60, max: 69 },
    { label: '70% – 79%', min: 70, max: 79 },
    { label: '80%+', min: 80, max: 100 },
  ];

  for (const g of gradedGames) {
    const p = clamp(g.winner_prob / 100.0, 0.01, 0.99);
    const y = g.correct ? 1 : 0;
    brierErrors.push((p - y) ** 2);
    logLosses.push(-(y * Math.log(p) + (1 - y) * Math.log(1 - p)));
  }

  const buckets = bucketDefs.map((b) => {
    const rows = gradedGames.filter((g) => g.winner_prob >= b.min && g.winner_prob <= b.max);
    const count = rows.length;
    const avgPred = count > 0 ? roundTo(rows.reduce((s, r) => s + r.winner_prob, 0) / count, 1) : 0;
    const actWin = count > 0 ? roundTo((rows.filter((r) => r.correct).length / count) * 100.0, 1) : 0;
    return {
      label: b.label,
      count,
      avg_pred_prob: avgPred,
      actual_win_pct: actWin,
      gap: count > 0 ? roundTo(actWin - avgPred, 1) : 0,
    };
  });

  return {
    days: clampedDays,
    total,
    correct,
    win_pct: total > 0 ? roundTo((correct / total) * 100.0, 1) : 0.0,
    upset_total: upsetTotal,
    upset_correct: upsetCorrect,
    upset_pct: upsetTotal > 0 ? roundTo((upsetCorrect / upsetTotal) * 100.0, 1) : 0.0,
    avg_margin_err:
      marginErrors.length > 0 ? roundTo(marginErrors.reduce((a, b) => a + b, 0) / marginErrors.length, 1) : null,
    note: 'Evaluated using point-in-time team logs, 65% compressed pure quant + 35% closing Vegas spread blend, variance-calibrated σ, and boxscore DNP records.',
    games: gradedGames.slice(0, 40),
    calibration: {
      brier_score: brierErrors.length > 0 ? roundTo(brierErrors.reduce((a, b) => a + b, 0) / brierErrors.length, 3) : null,
      log_loss: logLosses.length > 0 ? roundTo(logLosses.reduce((a, b) => a + b, 0) / logLosses.length, 3) : null,
      buckets,
    },
    market_benchmark: {
      vegas_total: vegasTotal,
      vegas_correct: vegasCorrect,
      vegas_win_pct: vegasTotal > 0 ? roundTo((vegasCorrect / vegasTotal) * 100.0, 1) : null,
      vegas_avg_margin_err:
        vegasMarginErrors.length > 0
          ? roundTo(vegasMarginErrors.reduce((a, b) => a + b, 0) / vegasMarginErrors.length, 1)
          : null,
      ats_correct: atsCorrect,
      ats_total: atsTotal,
      ats_pct: atsTotal > 0 ? roundTo((atsCorrect / atsTotal) * 100.0, 1) : null,
      pure_win_pct: total > 0 ? roundTo((pureCorrect / total) * 100.0, 1) : null,
      pure_avg_margin_err:
        pureMarginErrors.length > 0
          ? roundTo(pureMarginErrors.reduce((a, b) => a + b, 0) / pureMarginErrors.length, 1)
          : null,
    },
  };
}

export async function getRecentMissedGamesContext(
  days = 5,
  limit = 6
): Promise<Array<{ graded: GradedGame; evidence: GameBoxscoreEvidence | null }>> {
  const cached = CACHE.recent_misses.get(days);
  if (cached && Date.now() - cached.time < 5 * 60_000) {
    return cached.data.slice(0, limit);
  }

  return singleFlight(`recent_misses:${days}`, async () => {
    const report = await getAccuracyReport(days);
    const misses = report.games.filter((g) => g.correct === false);
    const prioritized = [...misses].sort((a, b) => {
      const aHigh = a.winner_prob >= 60 ? 1 : 0;
      const bHigh = b.winner_prob >= 60 ? 1 : 0;
      if (aHigh !== bHigh) return bHigh - aHigh;
      return b.winner_prob - a.winner_prob;
    });
    const selected = prioritized.slice(0, Math.max(limit, 8));
    const enriched = await Promise.all(
      selected.map(async (g) => ({
        graded: g,
        evidence: await fetchGameBoxscoreEvidence(g.game_id, true),
      }))
    );

    CACHE.recent_misses.set(days, { time: Date.now(), data: enriched });
    return enriched.slice(0, limit);
  });
}

export async function getPlayersList(): Promise<{ players: PlayerListItem[]; teams: TeamListItem[] }> {
  const [pb, teamStats, upcoming] = await Promise.all([
    fetchAllPlayerStats(),
    fetchTeamStats(),
    fetchUpcomingEspnEvents(1),
  ]);

  const upcomingTeamIds = new Set<number>();
  for (const ev of upcoming) {
    const comp = ev?.competitions?.[0];
    if (comp?.status?.type?.state === 'post') continue;
    for (const c of comp?.competitors ?? []) {
      const { id: tid } = matchNbaTeam(c?.team, teamStats);
      if (tid) upcomingTeamIds.add(tid);
    }
  }

  const plist: PlayerListItem[] = Array.from(pb.by_id.values())
    .filter((p) => p.mpg >= 8.0)
    .map((p) => ({
      name: p.name,
      team: p.team_abbr,
      team_id: p.team_id,
      ppg: roundTo(p.ppg, 1),
      rpg: roundTo(p.rpg, 1),
      apg: roundTo(p.apg, 1),
      fg3m: roundTo(p.fg3m, 1),
      stl: roundTo(p.stl, 1),
      blk: roundTo(p.blk, 1),
      playing_soon: upcomingTeamIds.has(p.team_id),
    }))
    .sort((a, b) => Number(b.playing_soon) - Number(a.playing_soon) || b.ppg - a.ppg);

  const teamsList: TeamListItem[] = Array.from(teamStats.values())
    .map((t) => ({
      abbr: t.abbr,
      name: t.name,
      playing_soon: upcomingTeamIds.has(t.team_id),
    }))
    .sort((a, b) => Number(b.playing_soon) - Number(a.playing_soon) || a.name.localeCompare(b.name));

  return { players: plist, teams: teamsList };
}

export async function searchPlayers(query: string): Promise<Array<{ id: number; full_name: string; team?: string }>> {
  const rawQ = normalizeName(query);
  if (rawQ.length < 2) return [];
  const q = PLAYER_ALIASES[rawQ] ?? rawQ;
  const pb = await fetchAllPlayerStats();
  const all = Array.from(pb.by_id.values());

  const exact = all.filter((p) => [rawQ, q].includes(normalizeName(p.name)));
  const starts = all.filter(
    (p) =>
      (normalizeName(p.name).startsWith(rawQ) || normalizeName(p.name).startsWith(q)) &&
      !exact.includes(p)
  );
  const contains = all.filter(
    (p) =>
      (normalizeName(p.name).includes(rawQ) || normalizeName(p.name).includes(q)) &&
      !exact.includes(p) &&
      !starts.includes(p)
  );

  return [...exact, ...starts, ...contains].slice(0, 10).map((p) => ({
    id: p.player_id,
    full_name: p.name,
    team: p.team_abbr,
  }));
}

async function fetchEspnPlayerLogsFallback(espnId: string, teamAbbr: string, seasonYear: number): Promise<any[]> {
  try {
    const url = `https://site.web.api.espn.com/apis/common/v3/sports/basketball/nba/athletes/${espnId}/gamelog?season=${seasonYear}`;
    const data = await fetchJson(url, ESPN_HEADERS, 7500);
    const labels: string[] = data?.labels ?? [];
    const idx = new Map(labels.map((l, i) => [l.toUpperCase(), i]));
    const eventsMeta: Record<string, any> = data?.events ?? {};

    const out: any[] = [];
    for (const seasonType of data?.seasonTypes ?? []) {
      for (const cat of seasonType?.categories ?? []) {
        for (const evItem of cat?.events ?? []) {
          const eid = String(evItem.eventId);
          const meta = eventsMeta[eid] ?? {};
          const stats: string[] = evItem.stats ?? [];
          const getVal = (k: string) => stats[idx.get(k) ?? -1] ?? '0';
          const parsePair = (s: string): [number, number] => {
            const [m, a] = String(s).split('-').map(Number);
            return [Number.isFinite(m) ? m : 0, Number.isFinite(a) ? a : 0];
          };
          const [fgm, fga] = parsePair(getVal('FG'));
          const [fg3m, fg3a] = parsePair(getVal('3PT'));
          const [ftm, fta] = parsePair(getVal('FT'));
          const oppRaw = String(meta?.opponent?.abbreviation ?? '').toUpperCase();
          const oppAbbr = ESPN_TO_NBA_ABBR[oppRaw] ?? oppRaw;
          const isHome = meta?.atVs === 'vs';

          out.push({
            GAME_DATE: meta?.gameDate ? String(meta.gameDate).slice(0, 10) : '',
            MATCHUP: `${teamAbbr} ${isHome ? 'vs.' : '@'} ${oppAbbr}`,
            WL: String(meta?.gameResult ?? ''),
            MIN: Number(getVal('MIN')) || 0,
            PTS: Number(getVal('PTS')) || 0,
            REB: Number(getVal('REB')) || 0,
            AST: Number(getVal('AST')) || 0,
            STL: Number(getVal('STL')) || 0,
            BLK: Number(getVal('BLK')) || 0,
            FG3M: fg3m,
            FG3A: fg3a,
            FGM: fgm,
            FGA: fga,
            FTM: ftm,
            FTA: fta,
            FG_PCT: fga > 0 ? fgm / fga : 0,
            PLUS_MINUS: 0,
          });
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchPlayerLogsCached(player: PlayerMetaEntry, season: string): Promise<any[]> {
  const key = `${player.player_id}:${season}`;
  const cached = CACHE.player_logs.get(key);
  if (cached && Date.now() - cached.time < CACHE_TTL_MS) {
    return cached.data;
  }

  let rows: any[] = [];
  if (!player.espn_id) {
    try {
      rows = await fetchNbaEndpoint(
        'playergamelog',
        { PlayerID: player.player_id, Season: season, SeasonType: 'Regular Season' },
        7500
      );
    } catch {
      rows = [];
    }
  }

  if (rows.length === 0) {
    let espnId = player.espn_id;
    if (!espnId) {
      try {
        const s = await fetchJson(
          `https://site.api.espn.com/apis/common/v3/search?query=${encodeURIComponent(player.name)}&limit=3&type=player`,
          ESPN_HEADERS,
          5000
        );
        const hit = (s?.items ?? []).find((it: any) => String(it.sport ?? '').toLowerCase() === 'basketball');
        if (hit?.id) espnId = String(hit.id);
      } catch {
        // ignore
      }
    }
    if (espnId) {
      const endYear = Number(season.split('-')[0]) + 1;
      rows = await fetchEspnPlayerLogsFallback(espnId, player.team_abbr, endYear);
    }
  }

  if (rows.length > 0) {
    CACHE.player_logs.set(key, { time: Date.now(), data: rows });
    if (CACHE.player_logs.size > 60) {
      const oldest = CACHE.player_logs.keys().next().value;
      if (oldest) CACHE.player_logs.delete(oldest);
    }
  }
  return rows;
}

async function fetchDefenderMatchups(
  playerId: number,
  oppTeamId: number,
  oppNick: string,
  season: string,
  injList: InjuryItem[],
  pb: PlayerBundle
): Promise<Array<DefenderMatchupItem & { w_fgm: number; w_fga: number }>> {
  const cacheKey = `${playerId}:${oppTeamId}:${season}`;
  const cached = CACHE.matchups.get(cacheKey);
  let rawRows = cached && Date.now() - cached.time < CACHE_TTL_MS ? cached.data : null;
  const prevSeason = getPrevNbaSeason(season);

  if (!rawRows) {
    rawRows = [];
    let hadSuccess = false;
    for (const [sTag, sStr] of [['Current', season], ['Last', prevSeason]] as const) {
      try {
        const rows = await fetchNbaEndpoint(
          'leagueseasonmatchups',
          { Season: sStr, PerMode: 'Totals', OffPlayerID: playerId, DefTeamID: oppTeamId, SeasonType: 'Regular Season' },
          6500
        );
        hadSuccess = true;
        for (const r of rows) rawRows.push({ ...r, _season_tag: sTag });
        const totPoss = rows.reduce((a, r) => a + (Number(r.PARTIAL_POSS) || 0), 0);
        if (sTag === 'Current' && totPoss >= 40.0) break;
      } catch {
        continue;
      }
    }
    if (hadSuccess) {
      CACHE.matchups.set(cacheKey, { time: Date.now(), data: rawRows });
      if (CACHE.matchups.size > 60) {
        const oldest = CACHE.matchups.keys().next().value;
        if (oldest) CACHE.matchups.delete(oldest);
      }
    }
  }

  const injStatusMap = new Map<string, string>();
  for (const inj of injList) {
    const sameT =
      inj.team_id !== null ? inj.team_id === oppTeamId : Boolean(oppNick) && inj.team_nickname === oppNick;
    if (sameT) {
      const np = canonicalNorm(inj.norm_player || inj.player);
      injStatusMap.set(np, inj.status || 'Questionable');
      injStatusMap.set(stripSuffix(np), inj.status || 'Questionable');
    }
  }

  const agg = new Map<number, any>();
  for (const r of rawRows) {
    const did = Number(r.DEF_PLAYER_ID);
    const pMeta = pb.by_id.get(did);
    if (!pMeta || pMeta.team_id !== oppTeamId) continue;
    const poss = Number(r.PARTIAL_POSS ?? 0);
    if (poss <= 0) continue;
    const w = r._season_tag === 'Current' ? 1.35 : 0.85;
    let d = agg.get(did);
    if (!d) {
      d = {
        def_id: did,
        defender: String(r.DEF_PLAYER_NAME ?? 'Unknown'),
        poss: 0,
        pts: 0,
        fgm: 0,
        fga: 0,
        fg3m: 0,
        fg3a: 0,
        sfl: 0,
        w_fgm: 0,
        w_fga: 0,
        seasons: new Set<string>(),
      };
      agg.set(did, d);
    }
    d.poss += poss;
    d.pts += Number(r.PLAYER_PTS ?? 0);
    d.fgm += Number(r.MATCHUP_FGM ?? 0);
    d.fga += Number(r.MATCHUP_FGA ?? 0);
    d.fg3m += Number(r.MATCHUP_FG3M ?? 0);
    d.fg3a += Number(r.MATCHUP_FG3A ?? 0);
    d.sfl += Number(r.SFL ?? 0);
    d.w_fgm += Number(r.MATCHUP_FGM ?? 0) * w;
    d.w_fga += Number(r.MATCHUP_FGA ?? 0) * w;
    d.seasons.add(r._season_tag === 'Current' ? season.slice(2) : prevSeason.slice(2));
  }

  return Array.from(agg.values())
    .filter((d) => d.poss >= 5.0)
    .map((d) => {
      const dn = canonicalNorm(d.defender);
      const st = injStatusMap.get(dn) ?? injStatusMap.get(stripSuffix(dn)) ?? 'Active';
      return {
        defender: d.defender,
        status: st,
        poss: roundTo(d.poss, 1),
        pts: Math.round(d.pts),
        fgm: Math.round(d.fgm),
        fga: Math.round(d.fga),
        fg_pct: d.fga > 0 ? roundTo((d.fgm / d.fga) * 100.0, 1) : 0.0,
        fg3m: Math.round(d.fg3m),
        fg3a: Math.round(d.fg3a),
        fg3_pct: d.fg3a > 0 ? roundTo((d.fg3m / d.fg3a) * 100.0, 1) : 0.0,
        sfl: Math.round(d.sfl),
        w_fgm: d.w_fgm,
        w_fga: d.w_fga,
        seasons: Array.from(d.seasons as Set<string>).sort().reverse().join('/'),
      };
    })
    .sort((a, b) => b.poss - a.poss)
    .slice(0, 10);
}

export async function analyzePlayerProp(body: {
  player_name: string;
  stat_type?: string;
  line?: number;
  odds?: number | string;
}): Promise<PlayerAnalysisResponse> {
  const playerName = String(body.player_name ?? '').trim();
  const statType = String(body.stat_type ?? 'PTS').trim().toUpperCase() as StatType;
  if (!['PTS', 'REB', 'AST', 'FG3M', 'STL', 'BLK', 'PRA'].includes(statType)) {
    throw new Error(`Unsupported stat_type '${statType}'.`);
  }
  if (!playerName) throw new Error('player_name is required.');

  const line = Number(body.line ?? 20.5);
  if (!Number.isFinite(line)) throw new Error('Invalid line value.');

  const parsedOdds = parseAmericanOdds(body.odds ?? -115);
  const odds = isValidAmericanOdds(parsedOdds) ? parsedOdds : -115;

  const pb = await fetchAllPlayerStats();
  const rawNormQ = normalizeName(playerName);
  const normQ = PLAYER_ALIASES[rawNormQ] ?? rawNormQ;
  const nosufQ = stripSuffix(normQ);

  const allP = Array.from(pb.by_id.values());
  const exact = allP.filter((p) => normalizeName(p.name) === normQ || stripSuffix(normalizeName(p.name)) === nosufQ);
  const starts = allP.filter((p) => normalizeName(p.name).startsWith(normQ) && !exact.includes(p));
  const contains = allP.filter((p) => normalizeName(p.name).includes(normQ) && !exact.includes(p) && !starts.includes(p));
  const player = exact[0] ?? starts[0] ?? contains[0];
  if (!player) {
    throw new Error(`No active NBA player found matching '${playerName}'.`);
  }

  const season = getCurrentNbaSeason();
  const prevSeason = getPrevNbaSeason(season);
  const logs = await fetchPlayerLogsCached(player, season);
  if (!logs || logs.length === 0) {
    throw new Error(`No games played yet this season (${season}) for ${player.name}.`);
  }

  const parseLogRow = (g: any, sLabel: string): PlayerGameLogEntry => {
    const val =
      statType === 'PRA'
        ? (Number(g.PTS) || 0) + (Number(g.REB) || 0) + (Number(g.AST) || 0)
        : Number(g[statType]) || 0;
    const fgm = Number(g.FGM) || 0;
    const fga = Number(g.FGA) || 0;
    return {
      date: String(g.GAME_DATE ?? ''),
      season: sLabel,
      matchup: String(g.MATCHUP ?? ''),
      wl: String(g.WL ?? ''),
      min: roundTo(parseMinutes(g.MIN), 1),
      fgm,
      fga,
      fg_pct: Number(g.FG_PCT) || (fga > 0 ? fgm / fga : 0),
      fg3a: Number(g.FG3A) || 0,
      fta: Number(g.FTA) || 0,
      plus_minus: Number(g.PLUS_MINUS) || 0,
      val,
      hit: val > line,
    };
  };

  const gameHistory = logs.map((g) => parseLogRow(g, season));
  const vals = gameHistory.map((g) => g.val);
  const mins = gameHistory.map((g) => g.min);

  const avg = (arr: number[]) => (arr.length > 0 ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
  const l3Avg = avg(vals.slice(0, 3));
  const l5Avg = avg(vals.slice(0, 5));
  const l10Vals = vals.slice(0, 10);
  const l10Avg = avg(l10Vals);
  const seasonAvg = avg(vals);

  const l3Min = avg(mins.slice(0, 3));
  const l10Min = avg(mins.slice(0, 10));
  const seasonMin = avg(mins);

  const sortedL10 = [...l10Vals].sort((a, b) => a - b);
  const mid = Math.floor(sortedL10.length / 2);
  const l10Median =
    sortedL10.length % 2 === 0 ? (sortedL10[mid - 1] + sortedL10[mid]) / 2.0 : sortedL10[mid];
  const l10Floor = sortedL10[Math.min(1, sortedL10.length - 1)];

  const recent12Min = mins.slice(0, 12);
  const wAvg = (arr: number[], decay: number) => {
    let num = 0;
    let den = 0;
    for (let i = 0; i < arr.length; i++) {
      const w = decay ** i;
      num += arr[i] * w;
      den += w;
    }
    return den > 0 ? num / den : 0;
  };

  const baseMin = 0.72 * wAvg(recent12Min, 0.82) + 0.28 * seasonMin;
  const validRates = gameHistory.filter((g) => g.min >= 8.0).map((g) => g.val / g.min);
  const baseRate =
    validRates.length > 0
      ? 0.72 * wAvg(validRates.slice(0, 12), 0.82) + 0.28 * avg(validRates)
      : seasonAvg / Math.max(seasonMin, 1.0);

  const playerFgPct =
    gameHistory.reduce((a, g) => a + g.fgm, 0) / Math.max(gameHistory.reduce((a, g) => a + g.fga, 0), 1.0);

  const trendDiff = l3Avg - l10Avg;
  const trend = trendDiff >= 1.5 ? 'HOT (Trending Up)' : trendDiff <= -1.5 ? 'COLD (Trending Down)' : 'STEADY';

  const autoReasons: string[] = [];
  let minMult = 1.0;
  let rateMult = 1.0;

  const lg = gameHistory[0];
  autoReasons.push(
    `Last Game (${lg.matchup}): ${lg.val.toFixed(0)} ${statType} in ${lg.min} min (${Math.round(lg.fga)} FGA, ${Math.round(lg.fg_pct * 100)}% FG)`
  );

  if (lg.min >= 39.0) {
    minMult -= 0.025;
    autoReasons.push(`Last Game Heavy Workload (${lg.min} min) -> slight minutes fatigue (-2.5% min)`);
  } else if (lg.min <= l10Min - 6.0 && Math.abs(lg.plus_minus) >= 16) {
    minMult += 0.02;
    autoReasons.push(`Last Game Rested Early in Blowout (${lg.min} min) -> fresh legs (+2.0% min)`);
  }

  const l10Fga = avg(gameHistory.slice(0, 10).map((g) => g.fga));
  if (['PTS', 'FG3M', 'PRA'].includes(statType) && lg.fga >= l10Fga + 2.0 && lg.fg_pct < 0.38) {
    rateMult += 0.045;
    autoReasons.push(
      `Last Game Cold Shooting on High Volume (${Math.round(lg.fga)} FGA, ${Math.round(lg.fg_pct * 100)}% FG) -> Bounce-Back (+4.5% rate)`
    );
  }

  if (l3Min - l10Min >= 2.5) {
    minMult += 0.04;
    autoReasons.push(`Minutes Trending UP: ${l3Min.toFixed(1)} min L3 vs ${l10Min.toFixed(1)} min L10 (+4.0% min)`);
  } else if (l3Min - l10Min <= -2.5) {
    minMult -= 0.04;
    autoReasons.push(`Minutes Trending DOWN: ${l3Min.toFixed(1)} min L3 vs ${l10Min.toFixed(1)} min L10 (-4.0% min)`);
  }

  const roleTag =
    l10Min >= 30.0 && l10Fga >= 14.5
      ? 'STAR SCORER SPOT'
      : l10Min >= 26.0
      ? 'SOLID ROTATION'
      : 'VOLATILE / BENCH MINUTES';

  const playerTeamId = player.team_id;
  const playerTeamAbbr = player.team_abbr;
  const playerTeamNick = (TEAM_BY_ID.get(playerTeamId)?.nickname ?? '').toLowerCase();

  const [injResp, newsData, teamStatsMap, upcomingEvents] = await Promise.all([
    fetchInjuries(),
    fetchNbaNews(),
    fetchTeamStats(),
    fetchUpcomingEspnEvents(3),
  ]);

  const injList = injResp.injuries ?? [];
  const notSubmitted = new Set<number>(injResp.official_meta?.not_submitted_team_ids ?? []);
  const newsArticles = newsData.articles ?? [];
  const { minLimit: minLimitPlayers, returning: returningPlayers } = extractNewsSignals(newsData);

  const teamGpMap = new Map<number, number>();
  for (const [tid, ts] of teamStatsMap.entries()) teamGpMap.set(tid, ts.gp);
  const rosterProfiles = await computeTeamRosterProfiles(teamGpMap, injList, minLimitPlayers, returningPlayers);

  let opponentId: number | null = null;
  let oppAbbr: string | null = null;
  let oppNick = '';
  let nextEv: any = null;
  let nextEvDt: Date | null = null;

  for (const ev of upcomingEvents) {
    const comp = ev?.competitions?.[0];
    if (comp?.status?.type?.state === 'post') continue;
    const comps: any[] = comp?.competitors ?? [];
    const { id: hId, stats: hTs } = matchNbaTeam(comps.find((c) => c.homeAway === 'home')?.team, teamStatsMap);
    const { id: aId, stats: aTs } = matchNbaTeam(comps.find((c) => c.homeAway === 'away')?.team, teamStatsMap);
    const phtTime = formatPhtTime(ev?.date);

    if (hId === playerTeamId && aTs) {
      opponentId = aId;
      oppAbbr = aTs.abbr;
      oppNick = aTs.nickname.toLowerCase();
      nextEv = ev;
      nextEvDt = parseIsoUtc(ev?.date);
      rateMult += 0.02;
      autoReasons.push(`Next Home Game vs ${oppAbbr} (${phtTime}) (+2.0% rate)`);
      break;
    }
    if (aId === playerTeamId && hTs) {
      opponentId = hId;
      oppAbbr = hTs.abbr;
      oppNick = hTs.nickname.toLowerCase();
      nextEv = ev;
      nextEvDt = parseIsoUtc(ev?.date);
      rateMult -= 0.015;
      autoReasons.push(`Next Away Game @ ${oppAbbr} (${phtTime}) (-1.5% rate)`);
      break;
    }
  }

  let isB2b = false;
  const latestDate = parseGameDateYmd(logs[0]?.GAME_DATE);
  if (nextEvDt && latestDate) {
    const nextUsDate = getDatePartsInTZ(nextEvDt, 'America/New_York').ymd;
    if (daysBetweenYmd(nextUsDate, latestDate) === 1) {
      isB2b = true;
      minMult -= 0.025;
      rateMult -= 0.02;
      autoReasons.push('Back-to-Back Fatigue: Played yesterday & plays next slate (-2.5% min, -2.0% rate)');
    }
  }

  const normP = canonicalNorm(player.name);
  const nosufP = stripSuffix(normP);
  if (gameHistory.length >= 2) {
    const d0 = parseGameDateYmd(gameHistory[0].date);
    const d1 = parseGameDateYmd(gameHistory[1].date);
    if (d0 && d1 && daysBetweenYmd(d0, d1) >= 12 && gameHistory[0].min <= l10Min - 3.0) {
      minMult -= 0.06;
      autoReasons.push('Recent Return Ramp-Up (returned from extended absence on lighter mins, -6.0% min)');
    }
  }

  if (opponentId && teamStatsMap.has(opponentId)) {
    const opp = teamStatsMap.get(opponentId)!;
    const oppProf = rosterProfiles.profiles.get(opponentId);
    const oppAdj =
      ((opp.def_rating - 113.5) / 113.5) * 0.55 +
      ((opp.pace - 99.0) / 99.0) * 0.5 -
      (oppProf?.def_vs_avg ?? 0.0) * 0.0045;
    rateMult += oppAdj;
    autoReasons.push(
      `Opponent ${opp.abbr} Pace (${opp.pace}), DefRtg (${opp.def_rating}) & Anchor ${oppProf?.best_defender || 'N/A'} (${oppAdj >= 0 ? '+' : ''}${(oppAdj * 100).toFixed(1)}% rate)`
    );
  }

  if (nextEv && teamStatsMap.size > 0) {
    try {
      const evPhtDate = nextEvDt ? getPhtDateStr(nextEvDt) : getPhtDateStr();
      const { teamSchedule } = await fetchEspnGamesForPhtDate(evPhtDate);
      const gpPred = await evaluateEventPrediction(
        nextEv,
        teamStatsMap,
        rosterProfiles,
        injList,
        notSubmitted,
        newsArticles,
        teamSchedule,
        returningPlayers
      );
      const spread = gpPred.proj_margin;
      const cup = gpPred.is_nba_cup;
      if (spread >= 20.0) {
        const pen = cup ? 0.025 : 0.055;
        minMult -= pen;
        autoReasons.push(
          `High Blowout Risk (${gpPred.proj_winner} by ${spread}${cup ? ' · NBA Cup' : ''}) -> Q4 benching risk (-${(pen * 100).toFixed(1)}% min)`
        );
      } else if (spread >= 16.0) {
        const pen = cup ? 0.01 : 0.025;
        minMult -= pen;
        autoReasons.push(
          `Moderate Blowout Risk (${gpPred.proj_winner} by ${spread}${cup ? ' · NBA Cup' : ''}) -> slight Q4 rest risk (-${(pen * 100).toFixed(1)}% min)`
        );
      }
    } catch {
      // ignore
    }
  }

  const h2hGames: PlayerGameLogEntry[] = [];
  const currH2h: PlayerGameLogEntry[] = [];
  const prevH2h: PlayerGameLogEntry[] = [];

  if (oppAbbr) {
    for (const g of gameHistory) {
      const parts = g.matchup.split(/\s+/);
      if (parts.length >= 2 && parts[parts.length - 1] === oppAbbr && parts[0] === playerTeamAbbr) {
        currH2h.push(g);
      }
    }
    h2hGames.push(...currH2h);

    try {
      const prevLogs = await fetchPlayerLogsCached(player, prevSeason);
      for (const g of prevLogs) {
        const parts = String(g.MATCHUP ?? '').split(/\s+/);
        if (parts.length > 0 && parts[parts.length - 1] === oppAbbr) {
          prevH2h.push(parseLogRow(g, prevSeason));
        }
      }
      h2hGames.push(...prevH2h.slice(0, 5));
    } catch {
      // ignore
    }

    const minThresh = Math.max(12.0, seasonMin * 0.4);
    const weightedH2h: Array<[number, number]> = [
      ...currH2h.filter((g) => g.min >= minThresh).map((g): [number, number] => [g.val / g.min, 1.0]),
      ...prevH2h.slice(0, 5).filter((g) => g.min >= minThresh).map((g): [number, number] => [g.val / g.min, 0.45]),
    ];

    let h2hRateAdj = 0.0;
    if (weightedH2h.length > 0 && baseRate > 0) {
      const totalW = weightedH2h.reduce((a, [, w]) => a + w, 0);
      const h2hRate = weightedH2h.reduce((a, [r, w]) => a + r * w, 0) / totalW;
      const shrink = totalW / (totalW + 4.5);
      h2hRateAdj = clamp((h2hRate / baseRate - 1.0) * shrink, -0.08, 0.08);
      rateMult += h2hRateAdj;
    }

    if (currH2h.length > 0) {
      const currVals = currH2h.map((g) => (Number.isInteger(g.val) ? String(g.val) : g.val.toFixed(1)));
      const hits = currH2h.filter((g) => g.hit).length;
      autoReasons.push(
        `Vs ${oppAbbr} this season: ${currVals.join(', ')} (${hits}/${currH2h.length} Over, ${h2hRateAdj >= 0 ? '+' : ''}${(h2hRateAdj * 100).toFixed(1)}% rate)`
      );
    } else if (h2hGames.length > 0) {
      const prevAvg = avg(h2hGames.map((g) => g.val));
      autoReasons.push(
        `Vs ${oppAbbr} last season (${h2hGames.length}g): ${prevAvg.toFixed(1)} ${statType} avg (${h2hRateAdj >= 0 ? '+' : ''}${(h2hRateAdj * 100).toFixed(1)}% rate)`
      );
    }
  }

  let defenderMatchups: DefenderMatchupItem[] = [];
  if (opponentId) {
    try {
      const rawMatchups = await fetchDefenderMatchups(player.player_id, opponentId, oppNick, season, injList, pb);
      let activeWFgm = 0;
      let activeWFga = 0;
      for (const dm of rawMatchups) {
        const stL = dm.status.toLowerCase();
        if (stL.includes('out')) continue;
        const availW = stL.includes('doubtful') ? 0.25 : stL.includes('questionable') || stL.includes('day-to-day') ? 0.7 : 1.0;
        activeWFgm += dm.w_fgm * availW;
        activeWFga += dm.w_fga * availW;
      }
      if (['PTS', 'FG3M', 'PRA'].includes(statType) && activeWFga >= 12.0) {
        const mFg = activeWFgm / activeWFga;
        const shrink = Math.min(activeWFga / 40.0, 1.0);
        const defMAdj = clamp((mFg - playerFgPct) * 0.45 * shrink, -0.06, 0.06);
        rateMult += defMAdj;
        autoReasons.push(
          `Active ${oppAbbr} Defender Matchup (${(mFg * 100).toFixed(1)}% FG vs ${(playerFgPct * 100).toFixed(1)}% season on ${activeWFga.toFixed(0)} FGA -> ${defMAdj >= 0 ? '+' : ''}${(defMAdj * 100).toFixed(1)}% rate)`
        );
      }
      defenderMatchups = rawMatchups.map(({ w_fgm: _a, w_fga: _b, ...rest }) => rest);
    } catch {
      defenderMatchups = [];
    }
  }

  let missingRateLoad = 0.0;
  let missingPpg = 0.0;
  const missingTeammates: string[] = [];
  let selfMinFactor = 1.0;
  let selfRateFactor = 1.0;
  let selfCap: number | null = null;

  for (const inj of injList) {
    const injN = canonicalNorm(inj.norm_player || inj.player);
    if (injN === normP || stripSuffix(injN) === nosufP) {
      const st = (inj.status || '').toLowerCase();
      if (st.includes('out')) {
        selfMinFactor = 0.0;
        selfRateFactor = 0.0;
        autoReasons.push(`PLAYER IS OUT (${inj.details || inj.status})`);
      } else if (st.includes('doubtful')) {
        selfMinFactor = 0.55;
        selfRateFactor = 0.85;
        selfCap = 0.8;
        autoReasons.push('Self Injury: Doubtful (heavily discounted)');
      } else if (st.includes('questionable') || st.includes('day-to-day')) {
        selfMinFactor = 0.94;
        selfRateFactor = 0.94;
        autoReasons.push('Self Injury: Questionable (-6.0% min, -6.0% rate)');
      } else if (st.includes('probable')) {
        selfRateFactor = 0.97;
        autoReasons.push('Self Injury: Probable (-3.0% rate)');
      }
    } else {
      const sameTeam =
        inj.team_id !== null ? inj.team_id === playerTeamId : Boolean(playerTeamNick) && inj.team_nickname === playerTeamNick;
      if (sameTeam) {
        const st = (inj.status || '').toLowerCase();
        if (st.includes('out') || st.includes('doubtful')) {
          const ppg = Number(inj.ppg) || 0;
          const apg = Number(inj.apg) || 0;
          const rpg = Number(inj.rpg) || 0;
          const fg3m = Number(inj.fg3m) || 0;
          if (ppg >= 6.0 || apg >= 3.0 || rpg >= 4.0) {
            missingPpg += ppg;
            if (statType === 'PTS' || statType === 'PRA') missingRateLoad += ppg * 0.0048;
            else if (statType === 'AST') missingRateLoad += apg * 0.02 + ppg * 0.0018;
            else if (statType === 'REB') missingRateLoad += rpg * 0.015 + ppg * 0.0015;
            else if (statType === 'FG3M') missingRateLoad += fg3m * 0.028 + ppg * 0.0022;
            else missingRateLoad += ppg * 0.0022;
            missingTeammates.push(`${inj.player} (${ppg.toFixed(1)} PPG)`);
          }
        }
      }
    }
  }

  if (minLimitPlayers.has(normP) || minLimitPlayers.has(nosufP)) {
    selfMinFactor = Math.min(selfMinFactor, 0.78);
    autoReasons.push('News Alert: Minutes restriction / limit reported (-22.0% min)');
  } else if (returningPlayers.has(normP) || returningPlayers.has(nosufP)) {
    if (selfMinFactor <= 0.55) {
      selfMinFactor = 0.86;
      selfRateFactor = 0.96;
      selfCap = null;
    } else {
      selfMinFactor = Math.min(selfMinFactor, 0.94);
      selfRateFactor = Math.min(selfRateFactor, 0.97);
    }
    autoReasons.push('News Alert: Player returning / cleared (ramp-up buffer applied)');
  }

  const nowMs = Date.now();
  const playerNewsAlerts: GameNewsAlert[] = [];
  for (const a of newsArticles) {
    const pubDt = parseIsoUtc(a.published);
    if (pubDt && (nowMs - pubDt.getTime()) / 1000 > 172800) continue;
    if (
      a.players.some((pn) => {
        const cn = canonicalNorm(pn);
        return cn === normP || cn === nosufP || stripSuffix(cn) === nosufP;
      })
    ) {
      playerNewsAlerts.push({ title: a.title, source: a.source, tags: a.tags, url: a.url });
    }
    if (playerNewsAlerts.length >= 3) break;
  }

  let breakoutAlert = false;
  if (missingRateLoad > 0 && selfMinFactor > 0) {
    const minBump = Math.min(missingPpg * 0.0015, 0.06);
    minMult += minBump;
    const capR =
      statType === 'PTS' || statType === 'PRA'
        ? 0.28
        : statType === 'AST' || statType === 'FG3M'
        ? 0.26
        : statType === 'REB'
        ? 0.22
        : 0.14;
    const rateBoost = Math.min(missingRateLoad, capR);
    rateMult += rateBoost;
    if (missingPpg >= 35.0) {
      breakoutAlert = true;
      autoReasons.push(
        `BREAKOUT SPOT: ${missingPpg.toFixed(1)} teammate PPG OUT (${missingTeammates.slice(0, 3).join(', ')}) -> +${(minBump * 100).toFixed(1)}% min & +${(rateBoost * 100).toFixed(1)}% ${statType}/min`
      );
    } else {
      autoReasons.push(
        `Teammates OUT (${missingTeammates.slice(0, 2).join(', ')}) -> +${(minBump * 100).toFixed(1)}% min & +${(rateBoost * 100).toFixed(1)}% ${statType}/min`
      );
    }
  }

  const minCeilingCap = Math.min(Math.max(l10Min + 5.0, 36.0), 40.5);
  const projMin = roundTo(clamp(baseMin * Math.max(minMult, 0.0) * selfMinFactor, 0.0, minCeilingCap), 1);
  let effectiveRateMult = Math.max(rateMult, 0.0) * selfRateFactor;
  if (selfCap !== null) effectiveRateMult = Math.min(effectiveRateMult, selfCap);

  const projectedStat = roundTo(Math.max(projMin * baseRate * effectiveRateMult, 0.0), 1);
  const isOutZero = projMin <= 0.0 || effectiveRateMult <= 0.0;

  const sample = vals.slice(0, 15);
  const meanS = avg(sample);
  const variance = sample.reduce((a, x) => a + (x - meanS) ** 2, 0) / Math.max(sample.length - 1, 1);
  const stdDev = Math.max(Math.sqrt(variance), ['FG3M', 'STL', 'BLK'].includes(statType) ? 0.7 : 1.5);
  const ceiling90 = !isOutZero ? roundTo(projectedStat + 1.28 * stdDev, 1) : 0.0;

  const l10Hits = gameHistory.slice(0, 10).filter((g) => g.hit).length;
  let repeatScore =
    Math.floor((l10Hits / Math.max(gameHistory.slice(0, 10).length, 1)) * 50) +
    (l10Median > line ? 20 : 0) +
    (l10Floor >= line * 0.85 ? 15 : 0) +
    (stdDev <= Math.max(line * 0.25, 2.5) ? 15 : 0);

  const repeatNotes: string[] = [
    `Minutes-First Projection: ${projMin} min (L10 avg ${l10Min.toFixed(1)}) x ${(baseRate * effectiveRateMult).toFixed(2)} ${statType}/min`,
  ];

  if (currH2h.length >= 2) {
    const h2hHits = currH2h.filter((g) => g.hit).length;
    if (h2hHits / currH2h.length >= 0.66) {
      repeatScore += 6;
      repeatNotes.push(`Strong H2H history vs ${oppAbbr} (${h2hHits}/${currH2h.length} over)`);
    } else if (h2hHits === 0) {
      repeatScore -= 6;
      repeatNotes.push(`0/${currH2h.length} vs ${oppAbbr} this season`);
    }
  }
  if (vals[0] > seasonAvg + 1.4 * stdDev) {
    repeatScore -= 12;
    repeatNotes.push('Last game was a big spike — slight cool-down risk unless teammates remain OUT');
  } else if (gameHistory[0].hit && gameHistory.length > 1 && gameHistory[1].hit) {
    repeatNotes.push('Hit in back-to-back games already');
  }
  if (isB2b) {
    repeatScore -= 10;
    repeatNotes.push('Back-to-back fatigue lowers repeat odds');
  }
  if (breakoutAlert) {
    repeatScore += 10;
    repeatNotes.push('Depleted roster gives high shot/minute upside tonight');
  }
  if (l10Vals.length >= 10 && l10Floor > line) {
    repeatNotes.push(`Safe floor: cleared > ${line} in at least 9 of last 10`);
  } else {
    repeatNotes.push(`80% recent floor: ${l10Floor} · 90% Hot-Night Ceiling: ${ceiling90}`);
  }

  repeatScore = !isOutZero ? clamp(repeatScore, 0, 100) : 0;
  const repeatLabel = repeatScore >= 70 ? 'HIGH' : repeatScore >= 45 ? 'MEDIUM' : 'RISKY';

  let overProb = 0.0;
  let underProb = 0.0;
  if (!isOutZero) {
    if (['FG3M', 'STL', 'BLK'].includes(statType)) {
      const poisOver = poissonOverProb(line, projectedStat);
      const poisUnder = poissonUnderProb(line, projectedStat);
      const empOver = (sample.filter((v) => v > line).length / sample.length) * 100.0;
      const empUnder = (sample.filter((v) => v < line).length / sample.length) * 100.0;
      overProb = roundTo(clamp(0.75 * poisOver + 0.25 * empOver, 0.0, 97.0), 1);
      underProb = roundTo(clamp(0.75 * poisUnder + 0.25 * empUnder, 0.0, 97.0), 1);
    } else {
      const isIntLine = Number.isInteger(line);
      const cutoffOver = isIntLine ? Math.floor(line) + 0.5 : line;
      const cutoffUnder = isIntLine ? Math.floor(line) - 0.5 : line;
      overProb = roundTo(clamp((1.0 - normalCdf(cutoffOver, projectedStat, stdDev)) * 100.0, 0.0, 97.0), 1);
      underProb = roundTo(clamp(normalCdf(cutoffUnder, projectedStat, stdDev) * 100.0, 0.0, 97.0), 1);
    }
  }

  const impliedProb = roundTo(calcImpliedProb(odds), 1);
  const overEdge = roundTo(overProb - impliedProb, 1);
  const underEdge = roundTo(underProb - impliedProb, 1);
  const bestSide = isOutZero ? 'SKIP (OUT)' : overProb >= underProb ? 'OVER' : 'UNDER';

  return {
    player: player.name,
    team: playerTeamAbbr,
    opp_abbr: oppAbbr,
    stat_type: statType,
    line,
    odds,
    trend,
    role_tag: roleTag,
    breakout_alert: breakoutAlert,
    ceiling: ceiling90,
    proj_min: projMin,
    l10_min: roundTo(l10Min, 1),
    averages: {
      l3: roundTo(l3Avg, 1),
      l5: roundTo(l5Avg, 1),
      l10: roundTo(l10Avg, 1),
      season: roundTo(seasonAvg, 1),
      median: roundTo(l10Median, 1),
      floor: roundTo(l10Floor, 1),
    },
    repeatability: {
      score: repeatScore,
      label: repeatLabel,
      notes: repeatNotes,
    },
    green_counts: {
      l10_hits: l10Hits,
      l10_total: gameHistory.slice(0, 10).length,
      season_hits: gameHistory.filter((g) => g.hit).length,
      season_total: gameHistory.length,
    },
    projection: projectedStat,
    std_dev: roundTo(stdDev, 1),
    over_prob: overProb,
    under_prob: underProb,
    implied_prob: impliedProb,
    edge: overEdge,
    under_edge: underEdge,
    best_side: bestSide,
    auto_reasons: autoReasons,
    news_alerts: playerNewsAlerts,
    defender_matchups: defenderMatchups,
    h2h_games: h2hGames.slice(0, 10),
    recent_games: gameHistory.slice(0, 10),
  };
}
