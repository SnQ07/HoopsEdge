import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Search } from 'lucide-react';
import type {
  OddsFormat,
  PlayerAnalysisResponse,
  PlayerListItem,
  StatType,
  TeamListItem,
} from '../types/nba';
import { fetchJsonSafe } from '../utils/api';
import { formatOdds } from '../utils/formatters';

interface PropEdgeViewProps {
  oddsFormat: OddsFormat;
  initialTeamFilter: string | null;
  onClearTeamFilter: () => void;
}

const STAT_OPTIONS: StatType[] = ['PTS', 'REB', 'AST', 'FG3M', 'STL', 'BLK', 'PRA'];

export function PropEdgeView({
  oddsFormat,
  initialTeamFilter,
  onClearTeamFilter,
}: PropEdgeViewProps) {
  const [playersList, setPlayersList] = useState<PlayerListItem[]>([]);
  const [teamsList, setTeamsList] = useState<TeamListItem[]>([]);
  const [listLoading, setListLoading] = useState(true);

  const [teamFilter, setTeamFilter] = useState<string>(initialTeamFilter ?? 'ALL');
  const [playerQuery, setPlayerQuery] = useState('');
  const [showDropdown, setShowDropdown] = useState(false);
  const [statType, setStatType] = useState<StatType>('PTS');
  const [lineInput, setLineInput] = useState('22.5');
  const [oddsInput, setOddsInput] = useState('-115');

  const [analysis, setAnalysis] = useState<PlayerAnalysisResponse | null>(null);
  const [analyzing, setAnalyzing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (initialTeamFilter) {
      setTeamFilter(initialTeamFilter);
    }
  }, [initialTeamFilter]);

  useEffect(() => {
    let cancelled = false;
    setListLoading(true);
    fetchJsonSafe<{ players?: PlayerListItem[]; teams?: TeamListItem[] }>('/api/players/list')
      .then((d) => {
        if (cancelled) return;
        setPlayersList(d.players ?? []);
        setTeamsList(d.teams ?? []);
      })
      .catch(() => {
        // Ignore list prefetch errors
      })
      .finally(() => {
        if (!cancelled) setListLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const filteredRoster = useMemo(() => {
    const q = playerQuery.trim().toLowerCase();
    return playersList
      .filter((p) => {
        if (teamFilter !== 'ALL' && p.team !== teamFilter) return false;
        if (q && !p.name.toLowerCase().includes(q) && !p.team.toLowerCase().includes(q)) return false;
        return true;
      })
      .slice(0, 18);
  }, [playersList, teamFilter, playerQuery]);

  const autocompleteMatches = useMemo(() => {
    const q = playerQuery.trim().toLowerCase();
    if (q.length < 2) return [];
    return playersList.filter((p) => p.name.toLowerCase().includes(q)).slice(0, 8);
  }, [playersList, playerQuery]);

  const suggestLineForStat = (p: PlayerListItem, st: StatType): string => {
    const base =
      st === 'PTS'
        ? p.ppg
        : st === 'REB'
        ? p.rpg
        : st === 'AST'
        ? p.apg
        : st === 'FG3M'
        ? p.fg3m
        : st === 'STL'
        ? p.stl
        : st === 'BLK'
        ? p.blk
        : p.ppg + p.rpg + p.apg;
    return `${Math.max(0.5, Math.floor(base) + 0.5)}`;
  };

  const runAnalysis = async (nameOverride?: string, lineOverride?: string) => {
    const targetName = (nameOverride ?? playerQuery).trim();
    const targetLine = Number(lineOverride ?? lineInput);
    if (!targetName) {
      setError('Enter or select an NBA player name.');
      return;
    }
    if (!Number.isFinite(targetLine)) {
      setError('Enter a valid numeric prop line.');
      return;
    }

    setAnalyzing(true);
    setError(null);
    try {
      const json = await fetchJsonSafe<PlayerAnalysisResponse>(
        '/api/player-analysis',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            player_name: targetName,
            stat_type: statType,
            line: targetLine,
            odds: oddsInput.trim() || -115,
          }),
        },
        'Prop analysis failed'
      );
      setAnalysis(json);
    } catch (e: any) {
      setError(String(e?.message ?? e));
    } finally {
      setAnalyzing(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    setShowDropdown(false);
    runAnalysis();
  };

  const handleQuickSelectPlayer = (p: PlayerListItem) => {
    const nextLine = suggestLineForStat(p, statType);
    setPlayerQuery(p.name);
    setLineInput(nextLine);
    setShowDropdown(false);
    runAnalysis(p.name, nextLine);
  };

  return (
    <div className="space-y-5">
      {/* Prop Search Form */}
      <section className="rounded-lg border border-[#1F2937] bg-[#111827] p-4 sm:p-5">
        <form onSubmit={handleSubmit} className="grid grid-cols-1 gap-3 md:grid-cols-12 md:items-end">
          <div className="relative md:col-span-5">
            <label htmlFor="prop-player-input" className="block text-xs font-medium text-slate-400 mb-1.5">
              NBA Player
            </label>
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-500" />
              <input
                id="prop-player-input"
                type="text"
                value={playerQuery}
                onChange={(e) => {
                  setPlayerQuery(e.target.value);
                  setShowDropdown(true);
                }}
                onFocus={() => setShowDropdown(true)}
                placeholder="Search player (e.g. Jayson Tatum)..."
                className="w-full rounded-md border border-[#1F2937] bg-[#090D16] py-2 pl-9 pr-3 text-sm text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
              />
            </div>

            {showDropdown && autocompleteMatches.length > 0 && (
              <div className="absolute z-20 mt-1 w-full rounded-md border border-[#1F2937] bg-[#0F1624] shadow-lg">
                {autocompleteMatches.map((p) => (
                  <button
                    key={`${p.team}-${p.name}`}
                    type="button"
                    onClick={() => handleQuickSelectPlayer(p)}
                    className="flex w-full items-center justify-between px-3 py-2 text-left text-xs hover:bg-[#172033] transition-colors"
                  >
                    <span className="font-medium text-slate-100">
                      {p.name} <span className="font-mono text-slate-400">· {p.team}</span>
                    </span>
                    <span className="font-mono tabular-nums text-slate-400">
                      {p.ppg}p / {p.rpg}r / {p.apg}a
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="md:col-span-2">
            <label htmlFor="prop-stat-select" className="block text-xs font-medium text-slate-400 mb-1.5">
              Stat Market
            </label>
            <select
              id="prop-stat-select"
              value={statType}
              onChange={(e) => setStatType(e.target.value as StatType)}
              className="w-full rounded-md border border-[#1F2937] bg-[#090D16] px-3 py-2 font-mono text-sm text-slate-100 focus:border-emerald-500 focus:outline-none"
            >
              {STAT_OPTIONS.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </div>

          <div className="md:col-span-2">
            <label htmlFor="prop-line-input" className="block text-xs font-medium text-slate-400 mb-1.5">
              Prop Line
            </label>
            <input
              id="prop-line-input"
              type="number"
              step="0.5"
              value={lineInput}
              onChange={(e) => setLineInput(e.target.value)}
              className="w-full rounded-md border border-[#1F2937] bg-[#090D16] px-3 py-2 font-mono text-sm tabular-nums text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div className="md:col-span-1">
            <label htmlFor="prop-odds-input" className="block text-xs font-medium text-slate-400 mb-1.5">
              Odds
            </label>
            <input
              id="prop-odds-input"
              type="text"
              value={oddsInput}
              onChange={(e) => setOddsInput(e.target.value)}
              placeholder="-115"
              className="w-full rounded-md border border-[#1F2937] bg-[#090D16] px-2.5 py-2 font-mono text-sm tabular-nums text-slate-100 focus:border-emerald-500 focus:outline-none"
            />
          </div>

          <div className="md:col-span-2">
            <button
              type="submit"
              disabled={analyzing}
              className="w-full rounded-md border border-emerald-500/40 bg-emerald-600/20 px-4 py-2 text-sm font-semibold text-emerald-300 transition-colors hover:bg-emerald-600/30 disabled:opacity-50 whitespace-nowrap"
            >
              {analyzing ? 'Calculating...' : 'Analyze Prop'}
            </button>
          </div>
        </form>

        {/* Team Filter & Quick-Pick Slate Players */}
        <div className="mt-4 border-t border-[#1F2937] pt-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
            <div className="flex items-center gap-2 text-xs text-slate-400">
              <span>Quick Select (Active Rotation · Slate Priority):</span>
              {teamFilter !== 'ALL' && (
                <button
                  type="button"
                  onClick={() => {
                    setTeamFilter('ALL');
                    onClearTeamFilter();
                  }}
                  className="font-mono text-emerald-400 hover:text-emerald-300"
                >
                  Clear {teamFilter} Filter
                </button>
              )}
            </div>
            <select
              value={teamFilter}
              onChange={(e) => setTeamFilter(e.target.value)}
              aria-label="Filter quick select by team"
              className="rounded border border-[#1F2937] bg-[#090D16] px-2.5 py-1 text-xs text-slate-200 focus:outline-none"
            >
              <option value="ALL">All Teams</option>
              {teamsList.map((t) => (
                <option key={t.abbr} value={t.abbr}>
                  {t.abbr} — {t.name} {t.playing_soon ? '(Slate)' : ''}
                </option>
              ))}
            </select>
          </div>

          {listLoading ? (
            <div className="h-8 w-full rounded bg-slate-800/70 animate-pulse" />
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {filteredRoster.map((p) => (
                <button
                  key={`${p.team}-${p.name}`}
                  type="button"
                  onClick={() => handleQuickSelectPlayer(p)}
                  className={`rounded border px-2.5 py-1 text-xs transition-colors whitespace-nowrap ${
                    analysis?.player === p.name
                      ? 'border-emerald-500/60 bg-emerald-500/15 text-emerald-300'
                      : 'border-[#1F2937] bg-[#090D16] text-slate-300 hover:border-slate-600 hover:text-slate-100'
                  }`}
                >
                  <span className="font-medium">{p.name}</span>{' '}
                  <span className="font-mono text-[11px] text-slate-400">
                    {p.team} · {p.ppg}p
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </section>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-300">
          {error}
        </div>
      )}

      {!analysis && !analyzing && !error && (
        <div className="rounded-lg border border-[#1F2937] bg-[#111827] p-8 text-center">
          <p className="text-sm font-medium text-slate-200">Minutes-First Prop Edge Calculator</p>
          <p className="mt-1 text-xs text-slate-400">
            Select any player above or enter a custom line to evaluate Over/Under probabilities, teammate injury boosts, and defender matchups.
          </p>
        </div>
      )}

      {analyzing && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4 animate-pulse">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-24 rounded-lg border border-[#1F2937] bg-[#111827]" />
          ))}
        </div>
      )}

      {analysis && !analyzing && (
        <div className="space-y-5">
          {/* Header & 4-KPI Summary */}
          <section className="rounded-lg border border-[#1F2937] bg-[#111827] p-5">
            <div className="flex flex-wrap items-baseline justify-between gap-4 border-b border-[#1F2937] pb-4">
              <div>
                <h2 className="font-display text-xl font-bold text-slate-50">
                  {analysis.player}{' '}
                  <span className="font-mono text-base font-medium text-slate-400">
                    ({analysis.team}{analysis.opp_abbr ? ` vs ${analysis.opp_abbr}` : ''})
                  </span>
                </h2>
                <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-400 font-mono">
                  <span>{analysis.stat_type} Line {analysis.line}</span>
                  <span aria-hidden="true">·</span>
                  <span>Book {formatOdds(analysis.odds, oddsFormat)} ({analysis.implied_prob}% implied)</span>
                  <span aria-hidden="true">·</span>
                  <span className="text-slate-200">{analysis.role_tag}</span>
                  <span aria-hidden="true">·</span>
                  <span className={analysis.trend.includes('HOT') ? 'text-emerald-400' : analysis.trend.includes('COLD') ? 'text-amber-400' : 'text-slate-300'}>
                    {analysis.trend}
                  </span>
                  {analysis.breakout_alert && (
                    <>
                      <span aria-hidden="true">·</span>
                      <span className="font-semibold text-amber-400">BREAKOUT SPOT</span>
                    </>
                  )}
                </div>
              </div>

              <div className="font-mono text-right tabular-nums">
                <div className="text-xs text-slate-400">Recommended Side</div>
                <div
                  className={`text-lg font-bold ${
                    analysis.best_side === 'SKIP (OUT)'
                      ? 'text-rose-400'
                      : 'text-emerald-400'
                  }`}
                >
                  {analysis.best_side}
                </div>
              </div>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-4 lg:grid-cols-4">
              <div>
                <div className="text-xs text-slate-400">Model Projection</div>
                <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-50">
                  {analysis.projection}{' '}
                  <span className="text-xs font-normal text-slate-400">± {analysis.std_dev}</span>
                </div>
                <div className="mt-0.5 font-mono text-xs text-slate-400 tabular-nums">
                  {analysis.proj_min} proj min (L10 {analysis.l10_min})
                </div>
              </div>

              <div>
                <div className="text-xs text-slate-400">Over / Under Prob</div>
                <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-emerald-400">
                  {analysis.over_prob}%{' '}
                  <span className="text-sm text-slate-400">/ {analysis.under_prob}%</span>
                </div>
                <div className="mt-0.5 font-mono text-xs text-slate-400 tabular-nums">
                  L10 Hit: {analysis.green_counts.l10_hits}/{analysis.green_counts.l10_total} · Season: {analysis.green_counts.season_hits}/{analysis.green_counts.season_total}
                </div>
              </div>

              <div>
                <div className="text-xs text-slate-400">Edge vs Book ({formatOdds(analysis.odds, oddsFormat)})</div>
                <div
                  className={`mt-1 font-mono text-2xl font-bold tabular-nums ${
                    Math.max(analysis.edge, analysis.under_edge) >= 4
                      ? 'text-emerald-400'
                      : Math.max(analysis.edge, analysis.under_edge) > 0
                      ? 'text-slate-100'
                      : 'text-rose-400'
                  }`}
                >
                  Over {analysis.edge >= 0 ? `+${analysis.edge}` : analysis.edge}%
                </div>
                <div className="mt-0.5 font-mono text-xs text-slate-400 tabular-nums">
                  Under {analysis.under_edge >= 0 ? `+${analysis.under_edge}` : analysis.under_edge}%
                </div>
              </div>

              <div>
                <div className="text-xs text-slate-400">Repeatability</div>
                <div
                  className={`mt-1 font-mono text-2xl font-bold tabular-nums ${
                    analysis.repeatability.label === 'HIGH'
                      ? 'text-emerald-400'
                      : analysis.repeatability.label === 'MEDIUM'
                      ? 'text-amber-400'
                      : 'text-rose-400'
                  }`}
                >
                  {analysis.repeatability.score}/100 · {analysis.repeatability.label}
                </div>
                <div className="mt-0.5 font-mono text-xs text-slate-400 tabular-nums">
                  Floor {analysis.averages.floor} · Ceiling {analysis.ceiling}
                </div>
              </div>
            </div>

            {/* Averages Strip */}
            <div className="mt-4 grid grid-cols-3 gap-3 border-t border-[#1F2937] pt-3.5 sm:grid-cols-6 font-mono text-xs tabular-nums">
              {[
                ['L3 Avg', analysis.averages.l3],
                ['L5 Avg', analysis.averages.l5],
                ['L10 Avg', analysis.averages.l10],
                ['Season', analysis.averages.season],
                ['L10 Median', analysis.averages.median],
                ['80% Floor', analysis.averages.floor],
              ].map(([lbl, val]) => (
                <div key={String(lbl)}>
                  <span className="text-slate-400 block">{lbl}</span>
                  <span className="font-semibold text-slate-100">{val}</span>
                </div>
              ))}
            </div>
          </section>

          {/* Factors + Recent Game Logs */}
          <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 items-start">
            <section className="lg:col-span-5 rounded-lg border border-[#1F2937] bg-[#111827] p-5 space-y-4">
              <div>
                <h3 className="font-display text-sm font-semibold text-slate-100">Model Adjustments</h3>
                <ul className="mt-2.5 divide-y divide-[#1F2937]">
                  {analysis.auto_reasons.map((r, i) => (
                    <li key={i} className="py-2 text-xs leading-relaxed text-slate-300">
                      {r}
                    </li>
                  ))}
                </ul>
              </div>

              <div className="border-t border-[#1F2937] pt-4">
                <h3 className="font-display text-sm font-semibold text-slate-100">Repeatability Notes</h3>
                <ul className="mt-2 space-y-1.5">
                  {analysis.repeatability.notes.map((n, i) => (
                    <li key={i} className="text-xs text-slate-400">
                      · {n}
                    </li>
                  ))}
                </ul>
              </div>

              {analysis.news_alerts.length > 0 && (
                <div className="border-t border-[#1F2937] pt-4">
                  <h3 className="font-display text-sm font-semibold text-slate-100">Player News Alerts</h3>
                  <ul className="mt-2 space-y-2">
                    {analysis.news_alerts.map((n, i) => (
                      <li key={i} className="text-xs">
                        <div className="font-mono text-[11px] text-amber-400">
                          {n.tags.join(' · ')} · {n.source}
                        </div>
                        <div className="text-slate-200">{n.title}</div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </section>

            <section className="lg:col-span-7 space-y-5">
              {/* Recent 10 Games */}
              <div className="rounded-lg border border-[#1F2937] bg-[#111827] overflow-hidden">
                <div className="border-b border-[#1F2937] px-5 py-3.5">
                  <h3 className="font-display text-sm font-semibold text-slate-100">
                    Recent Game Logs ({analysis.stat_type} vs {analysis.line})
                  </h3>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs font-mono tabular-nums">
                    <thead className="border-b border-[#1F2937] bg-[#0D131F] text-slate-400">
                      <tr>
                        <th className="px-4 py-2.5 font-medium">Date</th>
                        <th className="px-4 py-2.5 font-medium">Matchup</th>
                        <th className="px-4 py-2.5 font-medium text-right">MIN</th>
                        <th className="px-4 py-2.5 font-medium text-right">FG</th>
                        <th className="px-4 py-2.5 font-medium text-right">{analysis.stat_type}</th>
                        <th className="px-4 py-2.5 font-medium text-right">Result</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#1F2937]">
                      {analysis.recent_games.map((g, idx) => (
                        <tr key={idx} className="hover:bg-[#141D2E]">
                          <td className="px-4 py-2.5 text-slate-400">{g.date}</td>
                          <td className="px-4 py-2.5 text-slate-200">
                            {g.matchup} {g.wl ? `(${g.wl})` : ''}
                          </td>
                          <td className="px-4 py-2.5 text-right text-slate-300">{g.min}</td>
                          <td className="px-4 py-2.5 text-right text-slate-400">
                            {Math.round(g.fgm)}/{Math.round(g.fga)} ({Math.round(g.fg_pct * 100)}%)
                          </td>
                          <td className="px-4 py-2.5 text-right font-bold text-slate-100">{g.val}</td>
                          <td
                            className={`px-4 py-2.5 text-right font-semibold ${
                              g.hit ? 'text-emerald-400' : 'text-rose-400'
                            }`}
                          >
                            {g.hit ? 'OVER' : 'UNDER'}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              {/* Defender Matchups */}
              {analysis.defender_matchups.length > 0 && (
                <div className="rounded-lg border border-[#1F2937] bg-[#111827] overflow-hidden">
                  <div className="border-b border-[#1F2937] px-5 py-3.5">
                    <h3 className="font-display text-sm font-semibold text-slate-100">
                      Opponent Defender Matchup Splits ({analysis.opp_abbr})
                    </h3>
                  </div>
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-xs font-mono tabular-nums">
                      <thead className="border-b border-[#1F2937] bg-[#0D131F] text-slate-400">
                        <tr>
                          <th className="px-4 py-2.5 font-medium">Defender</th>
                          <th className="px-4 py-2.5 font-medium">Status</th>
                          <th className="px-4 py-2.5 font-medium text-right">Poss</th>
                          <th className="px-4 py-2.5 font-medium text-right">Pts</th>
                          <th className="px-4 py-2.5 font-medium text-right">FG%</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#1F2937]">
                        {analysis.defender_matchups.map((d, idx) => (
                          <tr key={idx} className="hover:bg-[#141D2E]">
                            <td className="px-4 py-2.5 text-slate-200 font-sans font-medium">{d.defender}</td>
                            <td
                              className={`px-4 py-2.5 ${
                                d.status.toLowerCase().includes('out')
                                  ? 'text-rose-400'
                                  : d.status === 'Active'
                                  ? 'text-emerald-400'
                                  : 'text-amber-400'
                              }`}
                            >
                              {d.status}
                            </td>
                            <td className="px-4 py-2.5 text-right text-slate-300">{d.poss}</td>
                            <td className="px-4 py-2.5 text-right text-slate-200">{d.pts}</td>
                            <td className="px-4 py-2.5 text-right text-slate-100">{d.fg_pct}%</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </section>
          </div>
        </div>
      )}
    </div>
  );
}
