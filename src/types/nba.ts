export type TimezoneMode = 'PHT' | 'ET';
export type OddsFormat = 'american' | 'decimal';
export type GameState = 'live' | 'upcoming' | 'ended';
export type StatType = 'PTS' | 'REB' | 'AST' | 'FG3M' | 'STL' | 'BLK' | 'PRA';

export interface GameNewsAlert {
  title: string;
  source: string;
  tags: string[];
  url: string;
}

export interface GameTeamSummary {
  id: number | null;
  tricode: string;
  name: string;
  record: string;
  l5: string;
  score: string;
  win_prob: number;
  fair_odds: number;
  b2b: boolean;
  b2b_type: string | null;
  ml_odds: number | null;
  not_submitted: boolean;
}

export interface GameOddsInfo {
  spread: string | null;
  over_under: number | null;
  home_ml: number | null;
  away_ml: number | null;
  home_spread_line?: string | null;
}

export interface GamePrediction {
  game_id: string;
  date_iso: string;
  state: GameState;
  status_text: string;
  live_detail: string;
  is_nba_cup: boolean;
  odds: GameOddsInfo;
  upset_tag: string | null;
  is_upset_pick: boolean;
  h2h_edge: number;
  proj_total: number;
  proj_home_score: number;
  proj_away_score: number;
  actual_winner: string | null;
  model_correct: boolean | null;
  news_alerts: GameNewsAlert[];
  home: GameTeamSummary;
  away: GameTeamSummary;
  proj_winner: string;
  proj_margin: number;
  pure_proj_winner?: string;
  pure_proj_margin?: number;
  market_home_spread?: number | null;
  market_disagreement?: number | null;
  winner_prob: number;
  winner_fair_odds: number;
  summary_line: string;
  reasons: string[];
  variance_warning?: string | null;
}

export interface TodayGamesResponse {
  games: GamePrediction[];
  date_pht: string;
  date_label: string;
  slate_accuracy: {
    total: number;
    correct: number;
    win_pct: number | null;
  };
  data_source?: 'nba_api' | 'espn_fallback';
  error?: string;
}

export interface InjuryItem {
  player_id: number | null;
  team: string;
  team_nickname: string;
  player: string;
  norm_player: string;
  position: string;
  status: string;
  source: string;
  ppg: number;
  rpg: number;
  apg: number;
  fg3m: number;
  gp: number;
  recent_missed_l5?: number | null;
  impact_pts: number;
  def_score: number;
  team_id: number | null;
  details: string;
}

export interface InjuriesResponse {
  error: string | null;
  injuries: InjuryItem[];
  official_meta: {
    report_url: string | null;
    report_time: string | null;
    not_submitted_team_ids: number[];
  };
}

export interface NewsArticle {
  title: string;
  summary: string;
  source: string;
  url: string;
  published: string;
  pht_time: string;
  tags: string[];
  team_ids: number[];
  team_abbrs: string[];
  players: string[];
  is_alert: boolean;
  playing_soon?: boolean;
}

export interface TransactionItem {
  team: string;
  abbr: string;
  description: string;
  date: string;
}

export interface NewsResponse {
  articles: NewsArticle[];
  transactions: TransactionItem[];
  error: string | null;
}

export interface GradedGame {
  game_id: string;
  date_pht: string;
  matchup: string;
  score: string;
  proj_winner: string;
  winner_prob: number;
  proj_away_score: number;
  proj_home_score: number;
  proj_margin: number;
  pure_proj_winner?: string;
  pure_proj_margin?: number;
  vegas_fav?: string | null;
  vegas_spread?: string | null;
  vegas_correct?: boolean | null;
  ats_result?: 'COVER' | 'LOSS' | 'PUSH' | 'NO_EDGE' | null;
  actual_winner: string;
  correct: boolean | null;
  upset_pick: boolean;
  reasons: string[];
}

export interface AccuracyResponse {
  days: number;
  total: number;
  correct: number;
  win_pct: number;
  upset_total: number;
  upset_correct: number;
  upset_pct: number;
  avg_margin_err: number | null;
  note: string;
  games: GradedGame[];
  calibration?: {
    brier_score: number | null;
    log_loss: number | null;
    buckets: Array<{
      label: string;
      count: number;
      avg_pred_prob: number;
      actual_win_pct: number;
      gap: number;
    }>;
  };
  market_benchmark?: {
    vegas_total: number;
    vegas_correct: number;
    vegas_win_pct: number | null;
    vegas_avg_margin_err: number | null;
    ats_correct: number;
    ats_total: number;
    ats_pct: number | null;
    pure_win_pct: number | null;
    pure_avg_margin_err: number | null;
  };
  error?: string;
}

export interface PlayerListItem {
  name: string;
  team: string;
  team_id: number;
  ppg: number;
  rpg: number;
  apg: number;
  fg3m: number;
  stl: number;
  blk: number;
  playing_soon: boolean;
}

export interface TeamListItem {
  abbr: string;
  name: string;
  playing_soon: boolean;
}

export interface PlayerGameLogEntry {
  date: string;
  season: string;
  matchup: string;
  wl: string;
  min: number;
  fgm: number;
  fga: number;
  fg_pct: number;
  fg3a: number;
  fta: number;
  plus_minus: number;
  val: number;
  hit: boolean;
}

export interface DefenderMatchupItem {
  defender: string;
  status: string;
  poss: number;
  pts: number;
  fgm: number;
  fga: number;
  fg_pct: number;
  fg3m: number;
  fg3a: number;
  fg3_pct: number;
  sfl: number;
  seasons: string;
}

export interface PlayerAnalysisResponse {
  player: string;
  team: string;
  opp_abbr: string | null;
  stat_type: StatType;
  line: number;
  odds: number;
  trend: string;
  role_tag: string;
  breakout_alert: boolean;
  ceiling: number;
  proj_min: number;
  l10_min: number;
  averages: {
    l3: number;
    l5: number;
    l10: number;
    season: number;
    median: number;
    floor: number;
  };
  repeatability: {
    score: number;
    label: 'HIGH' | 'MEDIUM' | 'RISKY';
    notes: string[];
  };
  green_counts: {
    l10_hits: number;
    l10_total: number;
    season_hits: number;
    season_total: number;
  };
  projection: number;
  std_dev: number;
  over_prob: number;
  under_prob: number;
  implied_prob: number;
  edge: number;
  under_edge: number;
  best_side: 'OVER' | 'UNDER' | 'SKIP (OUT)';
  auto_reasons: string[];
  news_alerts: GameNewsAlert[];
  defender_matchups: DefenderMatchupItem[];
  h2h_games: PlayerGameLogEntry[];
  recent_games: PlayerGameLogEntry[];
  error?: string;
}

export interface AIGamePrediction {
  aiPick: string;
  aiWinProb: number;
  aiProjectedAwayScore: number;
  aiProjectedHomeScore: number;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  agreementWithModel: 'AGREES' | 'SLIGHT_LEAN_DIFF' | 'CONTRARIAN';
  keyThesis: string;
  riskFactor: string;
}

export interface AISlateDigest {
  slateHeadline: string;
  topPicks: Array<{
    matchup: string;
    pick: string;
    winProb: number;
    reason: string;
  }>;
  upsetSpot: {
    matchup: string;
    lean: string;
    reason: string;
  } | null;
  cautionSpots: Array<{
    matchup: string;
    reason: string;
  }>;
}

export interface AIChatMessage {
  role: 'user' | 'assistant';
  text: string;
}

export interface BoxscoreTeamStats {
  fg: string;
  fg_pct: string;
  three_pt: string;
  three_pct: string;
  ft: string;
  ft_pct: string;
  rebounds: string;
  orb: string;
  assists: string;
  turnovers: string;
  turnover_pts: string;
  steals: string;
  blocks: string;
  paint_pts: string;
  fast_break_pts: string;
  bench_pts: number;
  largest_lead: string;
}

export interface GameBoxscoreEvidence {
  game_id: string;
  away_abbr: string;
  home_abbr: string;
  away_score: string;
  home_score: string;
  quarters: {
    away: string[];
    home: string[];
  };
  lead_changes: string;
  team_stats: {
    away: BoxscoreTeamStats;
    home: BoxscoreTeamStats;
  };
  top_performers: {
    away: string[];
    home: string[];
  };
  dnps: {
    away: string[];
    home: string[];
  };
}

export interface GameAIInsight {
  game_id: string;
  aiPick: string;
  aiWinProb: number;
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
  agreementWithModel: 'AGREES' | 'SLIGHT_LEAN_DIFF' | 'CONTRARIAN';
  headlineInsight: string;
  riskFactor: string;
}

export interface AllGamesAIResponse {
  slateHeadline: string;
  perGameInsights: GameAIInsight[];
  topPicks: Array<{
    matchup: string;
    pick: string;
    winProb: number;
    reason: string;
  }>;
  upsetWatch: string | null;
}

export interface LossAutopsyResult {
  headline: string;
  primaryCause: string;
  boxscoreSwing: string;
  modelBlindSpot: string;
}

export interface RecentMissesAutopsyResult {
  summary: string;
  patterns: Array<{
    pattern: string;
    examples: string;
    takeaway: string;
  }>;
}

