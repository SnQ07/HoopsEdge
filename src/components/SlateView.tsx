import { useMemo, useState } from 'react';
import { Calendar, ChevronLeft, ChevronRight, Sparkles } from 'lucide-react';
import type {
  AIChatMessage,
  AIGamePrediction,
  AllGamesAIResponse,
  GameAIInsight,
  GamePrediction,
  OddsFormat,
  TimezoneMode,
  TodayGamesResponse,
} from '../types/nba';
import { formatOdds, formatTipoffTime, getTodayPhtYmd, shiftYmd } from '../utils/formatters';
import { MatchupInspector } from './MatchupInspector';
import { SlateAIAnalystPanel } from './SlateAIAnalystPanel';

type SlateFilter = 'all' | 'live' | 'upcoming' | 'ended' | 'upsets';
type MobileRightTab = 'analyst' | 'breakdown';

interface SlateViewProps {
  data: TodayGamesResponse | null;
  loading: boolean;
  error: string | null;
  selectedDate: string;
  onChangeDate: (ymd: string) => void;
  timezone: TimezoneMode;
  onChangeTimezone: (tz: TimezoneMode) => void;
  oddsFormat: OddsFormat;
  onChangeOddsFormat: (fmt: OddsFormat) => void;
  selectedGameId: string | null;
  onSelectGame: (gameId: string) => void;
  aiPredictions: Record<string, AIGamePrediction>;
  aiLoadingByGame: Record<string, boolean>;
  aiErrorByGame: Record<string, string>;
  onRequestAIPrediction: (game: GamePrediction) => void;
  allGamesAnalysis: AllGamesAIResponse | null;
  allGamesLoading: boolean;
  allGamesError: string | null;
  onAnalyzeAllGames: () => void;
  slateChatMessages: AIChatMessage[];
  slateChatLoading: boolean;
  slateChatError: string | null;
  onAskSlateChat: (question: string, focusGameId?: string | null) => void;
  onClearSlateChat: () => void;
  onJumpToProps: (teamAbbr: string) => void;
}

export function SlateView({
  data,
  loading,
  error,
  selectedDate,
  onChangeDate,
  timezone,
  onChangeTimezone,
  oddsFormat,
  onChangeOddsFormat,
  selectedGameId,
  onSelectGame,
  aiPredictions,
  aiLoadingByGame,
  aiErrorByGame,
  onRequestAIPrediction,
  allGamesAnalysis,
  allGamesLoading,
  allGamesError,
  onAnalyzeAllGames,
  slateChatMessages,
  slateChatLoading,
  slateChatError,
  onAskSlateChat,
  onClearSlateChat,
  onJumpToProps,
}: SlateViewProps) {
  const [filter, setFilter] = useState<SlateFilter>('all');
  const [searchTerm, setSearchTerm] = useState('');
  const [mobileRightTab, setMobileRightTab] = useState<MobileRightTab>('analyst');

  const games = data?.games ?? [];

  const insightByGameId = useMemo(() => {
    const map: Record<string, GameAIInsight> = {};
    for (const item of allGamesAnalysis?.perGameInsights ?? []) {
      map[item.game_id] = item;
    }
    return map;
  }, [allGamesAnalysis]);

  const filteredGames = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return games.filter((g) => {
      if (filter === 'live' && g.state !== 'live') return false;
      if (filter === 'upcoming' && g.state !== 'upcoming') return false;
      if (filter === 'ended' && g.state !== 'ended') return false;
      if (filter === 'upsets' && !g.upset_tag) return false;
      if (q) {
        const hay = `${g.away.tricode} ${g.away.name} ${g.home.tricode} ${g.home.name}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [games, filter, searchTerm]);

  const activeGame = useMemo(() => {
    if (selectedGameId) {
      const found = games.find((g) => g.game_id === selectedGameId);
      if (found) return found;
    }
    return filteredGames[0] ?? games[0] ?? null;
  }, [games, filteredGames, selectedGameId]);

  const counts = useMemo(() => {
    return {
      total: games.length,
      live: games.filter((g) => g.state === 'live').length,
      upcoming: games.filter((g) => g.state === 'upcoming').length,
      ended: games.filter((g) => g.state === 'ended').length,
      upsets: games.filter((g) => Boolean(g.upset_tag)).length,
    };
  }, [games]);

  const topPick = useMemo(() => {
    if (games.length === 0) return null;
    return [...games].sort((a, b) => b.winner_prob - a.winner_prob)[0];
  }, [games]);

  const todayPht = getTodayPhtYmd();

  const handleWhyLostFromCard = (game: GamePrediction) => {
    onSelectGame(game.game_id);
    setMobileRightTab('analyst');
    onAskSlateChat(
      `Why did ${game.proj_winner} (${game.winner_prob}% model favorite) lose to ${game.actual_winner} (${game.away.tricode} ${game.away.score} - ${game.home.tricode} ${game.home.score})? Break down the key boxscore swings and any pre-game blind spots.`,
      game.game_id
    );
  };

  return (
    <div className="space-y-5">
      {/* Workspace Toolbar */}
      <section className="flex flex-col gap-3 rounded-lg border border-[#1F2937] bg-[#111827] p-3.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2.5">
          {/* Date Controls */}
          <div className="inline-flex items-center rounded-md border border-[#1F2937] bg-[#090D16]">
            <button
              type="button"
              onClick={() => onChangeDate(shiftYmd(selectedDate, -1))}
              aria-label="Previous day"
              className="px-2.5 py-2 text-slate-400 hover:text-slate-100 transition-colors"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>
            <label className="inline-flex items-center gap-1.5 px-2 text-xs font-mono text-slate-200">
              <Calendar className="h-3.5 w-3.5 text-slate-400" />
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => e.target.value && onChangeDate(e.target.value)}
                className="bg-transparent text-xs font-mono tabular-nums text-slate-100 focus:outline-none [color-scheme:dark]"
              />
            </label>
            <button
              type="button"
              onClick={() => onChangeDate(shiftYmd(selectedDate, 1))}
              aria-label="Next day"
              className="px-2.5 py-2 text-slate-400 hover:text-slate-100 transition-colors"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>

          {selectedDate !== todayPht && (
            <button
              type="button"
              onClick={() => onChangeDate(todayPht)}
              className="rounded-md border border-[#1F2937] bg-[#090D16] px-3 py-2 text-xs font-medium text-slate-300 hover:text-slate-100 transition-colors whitespace-nowrap shrink-0"
            >
              Today
            </button>
          )}

          {/* Segmented Status Filters */}
          <div className="inline-flex items-center rounded-md border border-[#1F2937] bg-[#090D16] p-0.5">
            {(
              [
                ['all', `All (${counts.total})`],
                ['live', `Live (${counts.live})`],
                ['upcoming', `Upcoming (${counts.upcoming})`],
                ['ended', `Final (${counts.ended})`],
                ['upsets', `Upsets (${counts.upsets})`],
              ] as Array<[SlateFilter, string]>
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setFilter(id)}
                className={`rounded px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  filter === id
                    ? 'bg-[#172033] text-slate-50'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Filter team..."
            className="w-36 rounded-md border border-[#1F2937] bg-[#090D16] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
          />
        </div>

        {/* Display Toggles & Full-Slate AI Trigger */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex items-center rounded-md border border-[#1F2937] bg-[#090D16] p-0.5" role="group" aria-label="Timezone toggle">
            {(['PHT', 'ET'] as TimezoneMode[]).map((tz) => (
              <button
                key={tz}
                type="button"
                onClick={() => onChangeTimezone(tz)}
                className={`rounded px-2.5 py-1.5 font-mono text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  timezone === tz ? 'bg-[#172033] text-emerald-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {tz === 'PHT' ? 'PHT' : 'US ET'}
              </button>
            ))}
          </div>

          <div className="inline-flex items-center rounded-md border border-[#1F2937] bg-[#090D16] p-0.5" role="group" aria-label="Odds format toggle">
            {(['american', 'decimal'] as OddsFormat[]).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() => onChangeOddsFormat(fmt)}
                className={`rounded px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  oddsFormat === fmt ? 'bg-[#172033] text-emerald-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {fmt === 'american' ? 'American' : 'Decimal'}
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onAnalyzeAllGames}
            disabled={allGamesLoading || games.length === 0}
            className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/25 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>{allGamesLoading ? 'Analyzing All Games...' : 'Analyze All Games'}</span>
          </button>
        </div>
      </section>

      {/* 4-Column Slate Summary Strip */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-lg border border-[#1F2937] bg-[#111827] px-4 py-3.5">
          <div className="text-xs text-slate-400">Slate Schedule</div>
          <div className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-50">
            {data ? `${counts.total} Games` : '—'}
          </div>
          <div className="mt-0.5 text-xs text-slate-400 tabular-nums">
            {data?.date_label ?? selectedDate}
          </div>
        </div>

        <div className="rounded-lg border border-[#1F2937] bg-[#111827] px-4 py-3.5">
          <div className="text-xs text-slate-400">Highest Conviction</div>
          <div className="mt-1 font-mono text-lg font-bold tabular-nums text-emerald-400">
            {topPick ? `${topPick.proj_winner} ${topPick.winner_prob}%` : '—'}
          </div>
          <div className="mt-0.5 text-xs text-slate-400 tabular-nums">
            {topPick
              ? `${topPick.away.tricode} @ ${topPick.home.tricode} · Fair ${formatOdds(topPick.winner_fair_odds, oddsFormat)}`
              : 'Waiting for slate'}
          </div>
        </div>

        <div className="rounded-lg border border-[#1F2937] bg-[#111827] px-4 py-3.5">
          <div className="text-xs text-slate-400">Model Upset Radar</div>
          <div className="mt-1 font-mono text-lg font-bold tabular-nums text-amber-400">
            {counts.upsets} {counts.upsets === 1 ? 'Matchup' : 'Matchups'}
          </div>
          <div className="mt-0.5 text-xs text-slate-400">
            {counts.upsets > 0 ? 'Filter "Upsets" to isolate' : 'No live upset flags'}
          </div>
        </div>

        <div className="rounded-lg border border-[#1F2937] bg-[#111827] px-4 py-3.5">
          <div className="text-xs text-slate-400">Slate Result Grading</div>
          <div className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-50">
            {data?.slate_accuracy?.total
              ? `${data.slate_accuracy.correct}/${data.slate_accuracy.total} (${data.slate_accuracy.win_pct}%)`
              : 'Pending'}
          </div>
          <div className="mt-0.5 text-xs text-slate-400">
            {data?.slate_accuracy?.total ? 'Completed games graded' : 'No final games yet'}
          </div>
        </div>
      </section>

      {/* Error State */}
      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-300">
          {error}
        </div>
      )}

      {/* 3-Column Quant Terminal: Matchups | Game Quant Breakdown | Dedicated Slate AI Analyst */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-12 items-start">
        {/* Column 1: Matchups */}
        <div className="xl:col-span-5 space-y-3">
          {loading ? (
            Array.from({ length: 4 }).map((_, i) => (
              <div
                key={i}
                className="h-44 rounded-lg border border-[#1F2937] bg-[#111827] p-5 animate-pulse"
              >
                <div className="h-3 w-40 rounded bg-slate-800" />
                <div className="mt-4 h-5 w-3/4 rounded bg-slate-800" />
                <div className="mt-3 h-5 w-3/4 rounded bg-slate-800" />
                <div className="mt-4 h-2 w-full rounded bg-slate-800" />
              </div>
            ))
          ) : filteredGames.length === 0 ? (
            <div className="rounded-lg border border-[#1F2937] bg-[#111827] p-8 text-center">
              <p className="text-sm font-medium text-slate-200">No NBA matchups match this date or filter.</p>
              <p className="mt-1 text-xs text-slate-400">
                Try switching to Today or clearing the status/team filter.
              </p>
              {filter !== 'all' && (
                <button
                  type="button"
                  onClick={() => {
                    setFilter('all');
                    setSearchTerm('');
                  }}
                  className="mt-4 rounded-md border border-[#1F2937] bg-[#172033] px-4 py-2 text-xs font-medium text-slate-200 hover:text-white"
                >
                  Show All Games
                </button>
              )}
            </div>
          ) : (
            filteredGames.map((g) => {
              const isSelected = activeGame?.game_id === g.game_id;
              const awayFav = g.away.win_prob > g.home.win_prob;
              const homeFav = g.home.win_prob >= g.away.win_prob;
              const aiPred = aiPredictions[g.game_id];
              const slateInsight = insightByGameId[g.game_id];
              const displayAiPick = aiPred?.aiPick ?? slateInsight?.aiPick;
              const displayAiProb = aiPred?.aiWinProb ?? slateInsight?.aiWinProb;

              const tipDisplay =
                g.state === 'live'
                  ? `LIVE · ${g.live_detail}`
                  : g.state === 'ended'
                  ? `FINAL · ${formatTipoffTime(g.date_iso, timezone, g.status_text)}`
                  : formatTipoffTime(g.date_iso, timezone, g.status_text);

              return (
                <div
                  key={g.game_id}
                  role="button"
                  tabIndex={0}
                  onClick={() => onSelectGame(g.game_id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onSelectGame(g.game_id);
                    }
                  }}
                  className={`w-full text-left rounded-lg border p-4 transition-colors duration-150 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 ${
                    isSelected
                      ? 'border-emerald-500/70 bg-[#141D2E]'
                      : 'border-[#1F2937] bg-[#111827] hover:border-slate-700 hover:bg-[#131C2B]'
                  }`}
                >
                  {/* Unboxed Metadata Kicker Line */}
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5 text-slate-400">
                      <span
                        className={`font-mono tabular-nums ${
                          g.state === 'live' ? 'text-emerald-400 font-semibold' : ''
                        }`}
                      >
                        {tipDisplay}
                      </span>
                      {g.is_nba_cup && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-amber-400 font-medium">NBA Cup</span>
                        </>
                      )}
                      {g.upset_tag && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="font-mono font-semibold text-amber-400">{g.upset_tag}</span>
                        </>
                      )}
                      {g.variance_warning && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span
                            title={g.variance_warning}
                            className="font-mono font-medium text-amber-300/90"
                          >
                            Variance Risk
                          </span>
                        </>
                      )}
                    </div>

                    <div className="flex items-center gap-2 font-mono text-xs tabular-nums">
                      {displayAiPick && displayAiProb && (
                        <span className="text-sky-300">
                          AI: {displayAiPick} ({displayAiProb}%)
                        </span>
                      )}
                      {g.model_correct !== null && (
                        <span
                          className={`font-semibold ${
                            g.model_correct ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {g.model_correct ? 'Model Hit' : 'Model Miss'}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Team Rows */}
                  <div className="mt-3 space-y-2">
                    {[
                      { side: g.away, tag: 'AWAY', isFav: awayFav },
                      { side: g.home, tag: 'HOME', isFav: homeFav },
                    ].map(({ side, tag, isFav }) => (
                      <div key={tag} className="flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline gap-2">
                            <span
                              className={`font-mono text-sm font-bold w-9 shrink-0 ${
                                isFav ? 'text-slate-50' : 'text-slate-300'
                              }`}
                            >
                              {side.tricode}
                            </span>
                            <span
                              className={`truncate text-sm font-semibold ${
                                isFav ? 'text-slate-50' : 'text-slate-300'
                              }`}
                            >
                              {side.name}
                            </span>
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-1.5 pl-11 text-[11px] text-slate-400 font-mono tabular-nums">
                            <span>{side.record}</span>
                            <span aria-hidden="true">·</span>
                            <span>L5 {side.l5}</span>
                            {side.b2b && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-amber-400">
                                  B2B{side.b2b_type ? ` (${side.b2b_type})` : ''}
                                </span>
                              </>
                            )}
                            {side.not_submitted && (
                              <>
                                <span aria-hidden="true">·</span>
                                <span className="text-amber-400">Inj Pending</span>
                              </>
                            )}
                          </div>
                        </div>

                        <div className="flex items-center gap-3 shrink-0 font-mono tabular-nums">
                          <div className="text-right">
                            <div
                              className={`text-sm font-bold ${
                                isFav ? 'text-emerald-400' : 'text-slate-400'
                              }`}
                            >
                              {side.win_prob}%
                            </div>
                            <div className="text-[11px] text-slate-400">
                              Fair {formatOdds(side.fair_odds, oddsFormat)}
                              {side.ml_odds !== null ? ` · ML ${formatOdds(side.ml_odds, oddsFormat)}` : ''}
                            </div>
                          </div>
                          {g.state !== 'upcoming' && (
                            <div
                              className={`w-9 text-right text-base font-bold ${
                                g.actual_winner === side.tricode
                                  ? 'text-slate-50'
                                  : 'text-slate-400'
                              }`}
                            >
                              {side.score}
                            </div>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* Win Probability Split Bar */}
                  <div className="mt-3 flex h-1.5 w-full overflow-hidden rounded-sm bg-[#1F2937]">
                    <div
                      className={awayFav ? 'bg-emerald-500' : 'bg-slate-600'}
                      style={{ width: `${g.away.win_prob}%` }}
                    />
                    <div
                      className={homeFav ? 'bg-emerald-500' : 'bg-slate-600'}
                      style={{ width: `${g.home.win_prob}%` }}
                    />
                  </div>

                  {/* Inline All-Games AI Insight Line */}
                  {slateInsight && (
                    <div className="mt-2.5 border-t border-[#1F2937] pt-2 text-xs leading-snug text-sky-200/90">
                      <span className="font-mono font-semibold text-sky-300 mr-1.5">
                        AI ({slateInsight.aiPick} {slateInsight.aiWinProb}%):
                      </span>
                      {slateInsight.headlineInsight}
                    </div>
                  )}

                  {/* Card Footer */}
                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-[#1F2937] pt-2 text-[11px] font-mono tabular-nums text-slate-300">
                    <span>
                      Pick <strong className="text-emerald-400">{g.proj_winner}</strong> by {g.proj_margin} · Proj {g.proj_away_score}–{g.proj_home_score}
                    </span>

                    <div className="flex items-center gap-2.5">
                      <span className="text-slate-400">
                        {g.odds.spread ?? 'No Spread'} · O/U {g.odds.over_under ?? '—'}
                      </span>
                      {g.state === 'ended' && g.model_correct === false && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            handleWhyLostFromCard(g);
                          }}
                          className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-sans font-semibold text-rose-300 hover:bg-rose-500/20 transition-colors"
                        >
                          Why Did They Lose?
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Tablet/Mobile Segmented Switcher for Breakdown vs Slate AI Analyst (< xl) */}
        <div className="xl:hidden flex items-center justify-between rounded-lg border border-[#1F2937] bg-[#111827] p-1">
          <button
            type="button"
            onClick={() => setMobileRightTab('analyst')}
            className={`flex-1 rounded py-2 text-xs font-semibold transition-colors ${
              mobileRightTab === 'analyst' ? 'bg-[#172033] text-emerald-300' : 'text-slate-400'
            }`}
          >
            Slate AI Analyst
          </button>
          <button
            type="button"
            onClick={() => setMobileRightTab('breakdown')}
            className={`flex-1 rounded py-2 text-xs font-semibold transition-colors ${
              mobileRightTab === 'breakdown' ? 'bg-[#172033] text-emerald-300' : 'text-slate-400'
            }`}
          >
            Game Breakdown
          </button>
        </div>

        {/* Column 2: Selected Game Quant Breakdown */}
        <div className={`xl:col-span-3 xl:sticky xl:top-5 ${mobileRightTab === 'breakdown' ? 'block' : 'hidden xl:block'}`}>
          <MatchupInspector
            game={activeGame}
            timezone={timezone}
            oddsFormat={oddsFormat}
            aiPrediction={activeGame ? aiPredictions[activeGame.game_id] : undefined}
            slateInsight={activeGame ? insightByGameId[activeGame.game_id] : undefined}
            aiLoading={activeGame ? Boolean(aiLoadingByGame[activeGame.game_id]) : false}
            aiError={activeGame ? aiErrorByGame[activeGame.game_id] : undefined}
            onRequestAIPrediction={onRequestAIPrediction}
            onAskWhyLost={handleWhyLostFromCard}
            onJumpToProps={onJumpToProps}
          />
        </div>

        {/* Column 3: Persistent Dedicated Slate AI Analyst */}
        <div className={`xl:col-span-4 xl:sticky xl:top-5 ${mobileRightTab === 'analyst' ? 'block' : 'hidden xl:block'}`}>
          <SlateAIAnalystPanel
            dateLabel={data?.date_label ?? selectedDate}
            games={games}
            focusedGame={activeGame}
            allGamesAnalysis={allGamesAnalysis}
            allGamesLoading={allGamesLoading}
            allGamesError={allGamesError}
            onAnalyzeAllGames={onAnalyzeAllGames}
            chatMessages={slateChatMessages}
            chatLoading={slateChatLoading}
            chatError={slateChatError}
            onAskSlateChat={onAskSlateChat}
            onClearChat={onClearSlateChat}
          />
        </div>
      </div>
    </div>
  );
}
