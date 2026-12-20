export interface StaticTeamInfo {
  id: number;
  abbr: string;
  nickname: string;
  full_name: string;
  tzOffset: number;
  altitudeEdge: number;
}

export const NBA_TEAMS: StaticTeamInfo[] = [
  { id: 1610612737, abbr: 'ATL', nickname: 'Hawks', full_name: 'Atlanta Hawks', tzOffset: -5, altitudeEdge: 0.0 },
  { id: 1610612738, abbr: 'BOS', nickname: 'Celtics', full_name: 'Boston Celtics', tzOffset: -5, altitudeEdge: 0.0 },
  { id: 1610612751, abbr: 'BKN', nickname: 'Nets', full_name: 'Brooklyn Nets', tzOffset: -5, altitudeEdge: 0.0 },
  { id: 1610612766, abbr: 'CHA', nickname: 'Hornets', full_name: 'Charlotte Hornets', tzOffset: -5, altitudeEdge: 0.0 },
  { id: 1610612741, abbr: 'CHI', nickname: 'Bulls', full_name: 'Chicago Bulls', tzOffset: -6, altitudeEdge: 0.0 },
  { id: 1610612739, abbr: 'CLE', nickname: 'Cavaliers', full_name: 'Cleveland Cavaliers', tzOffset: -5, altitudeEdge: 0.0 },
  { id: 1610612742, abbr: 'DAL', nickname: 'Mavericks', full_name: 'Dallas Mavericks', tzOffset: -6, altitudeEdge: 0.0 },
  { id: 1610612743, abbr: 'DEN', nickname: 'Nuggets', full_name: 'Denver Nuggets', tzOffset: -7, altitudeEdge: 1.1 },
  { id: 1610612765, abbr: 'DET', nickname: 'Pistons', full_name: 'Detroit Pistons', tzOffset: -5, altitudeEdge: 0.0 },
  { id: 1610612744, abbr: 'GSW', nickname: 'Warriors', full_name: 'Golden State Warriors', tzOffset: -8, altitudeEdge: 0.0 },
  { id: 1610612745, abbr: 'HOU', nickname: 'Rockets', full_name: 'Houston Rockets', tzOffset: -6, altitudeEdge: 0.0 },
  { id: 1610612754, abbr: 'IND', nickname: 'Pacers', full_name: 'Indiana Pacers', tzOffset: -5, altitudeEdge: 0.0 },
  { id: 1610612746, abbr: 'LAC', nickname: 'Clippers', full_name: 'LA Clippers', tzOffset: -8, altitudeEdge: 0.0 },
  { id: 1610612747, abbr: 'LAL', nickname: 'Lakers', full_name: 'Los Angeles Lakers', tzOffset: -8, altitudeEdge: 0.0 },
  { id: 1610612763, abbr: 'MEM', nickname: 'Grizzlies', full_name: 'Memphis Grizzlies', tzOffset: -6, altitudeEdge: 0.0 },
  { id: 1610612748, abbr: 'MIA', nickname: 'Heat', full_name: 'Miami Heat', tzOffset: -5, altitudeEdge: 0.0 },
  { id: 1610612749, abbr: 'MIL', nickname: 'Bucks', full_name: 'Milwaukee Bucks', tzOffset: -6, altitudeEdge: 0.0 },
  { id: 1610612750, abbr: 'MIN', nickname: 'Timberwolves', full_name: 'Minnesota Timberwolves', tzOffset: -6, altitudeEdge: 0.0 },
  { id: 1610612740, abbr: 'NOP', nickname: 'Pelicans', full_name: 'New Orleans Pelicans', tzOffset: -6, altitudeEdge: 0.0 },
  { id: 1610612752, abbr: 'NYK', nickname: 'Knicks', full_name: 'New York Knicks', tzOffset: -5, altitudeEdge: 0.0 },
  { id: 1610612760, abbr: 'OKC', nickname: 'Thunder', full_name: 'Oklahoma City Thunder', tzOffset: -6, altitudeEdge: 0.0 },
  { id: 1610612753, abbr: 'ORL', nickname: 'Magic', full_name: 'Orlando Magic', tzOffset: -5, altitudeEdge: 0.0 },
  { id: 1610612755, abbr: 'PHI', nickname: '76ers', full_name: 'Philadelphia 76ers', tzOffset: -5, altitudeEdge: 0.0 },
  { id: 1610612756, abbr: 'PHX', nickname: 'Suns', full_name: 'Phoenix Suns', tzOffset: -7, altitudeEdge: 0.0 },
  { id: 1610612757, abbr: 'POR', nickname: 'Trail Blazers', full_name: 'Portland Trail Blazers', tzOffset: -8, altitudeEdge: 0.0 },
  { id: 1610612758, abbr: 'SAC', nickname: 'Kings', full_name: 'Sacramento Kings', tzOffset: -8, altitudeEdge: 0.0 },
  { id: 1610612759, abbr: 'SAS', nickname: 'Spurs', full_name: 'San Antonio Spurs', tzOffset: -6, altitudeEdge: 0.0 },
  { id: 1610612761, abbr: 'TOR', nickname: 'Raptors', full_name: 'Toronto Raptors', tzOffset: -5, altitudeEdge: 0.0 },
  { id: 1610612762, abbr: 'UTA', nickname: 'Jazz', full_name: 'Utah Jazz', tzOffset: -7, altitudeEdge: 0.65 },
  { id: 1610612764, abbr: 'WAS', nickname: 'Wizards', full_name: 'Washington Wizards', tzOffset: -5, altitudeEdge: 0.0 },
];

export const TEAM_BY_ID = new Map(NBA_TEAMS.map((t) => [t.id, t]));
export const TEAM_BY_ABBR = new Map(NBA_TEAMS.map((t) => [t.abbr, t]));

export const TEAM_GEO: Record<string, [number, number]> = Object.fromEntries(
  NBA_TEAMS.map((t) => [t.abbr, [t.tzOffset, t.altitudeEdge]])
);

export const ESPN_TO_NBA_ABBR: Record<string, string> = {
  GS: 'GSW',
  NY: 'NYK',
  SA: 'SAS',
  NO: 'NOP',
  UTAH: 'UTA',
  WSH: 'WAS',
};

export const NBA_TO_ESPN_ABBR: Record<string, string> = {
  GSW: 'gs',
  NYK: 'ny',
  SAS: 'sa',
  NOP: 'no',
  UTA: 'utah',
  WAS: 'wsh',
};

export const PLAYER_ALIASES: Record<string, string> = {
  'lu dort': 'luguentz dort',
  'nic claxton': 'nicolas claxton',
  'herb jones': 'herbert jones',
  'alex sarr': 'alexandre sarr',
  'bub carrington': 'carlton carrington',
  'ron holland': 'ronald holland',
  'cam thomas': 'cameron thomas',
  'gg jackson': 'gregory jackson',
  'trey murphy': 'trey murphy iii',
  'kelly oubre': 'kelly oubre jr',
  'jaren jackson': 'jaren jackson jr',
  'gary trent': 'gary trent jr',
  'jabari smith': 'jabari smith jr',
  'tim hardaway': 'tim hardaway jr',
  'larry nance': 'larry nance jr',
  'wendell carter': 'wendell carter jr',
  'michael porter': 'michael porter jr',
  'kevin porter': 'kevin porter jr',
  'dereck lively': 'dereck lively ii',
  'gary payton': 'gary payton ii',
  'marcus morris': 'marcus morris sr',
  'kenyon martin': 'kenyon martin jr',
  'scotty pippen': 'scotty pippen jr',
};

export const SUFFIX_TOKENS = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v']);

export const CACHE_TTL_MS = 600_000;
export const DEGRADED_TTL_MS = 60_000;
export const NEWS_TTL_MS = 300_000;
export const LIVE_TTL_MS = 90_000;
