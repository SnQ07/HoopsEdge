import { ArrowUpRight, Bot, Sparkles } from 'lucide-react';
import type {
  AIGamePrediction,
  GameAIInsight,
  GamePrediction,
  OddsFormat,
  TimezoneMode,
} from '../types/nba';
import { calcImpliedFromAmerican, formatOdds, formatTipoffTime } from '../utils/formatters';

interface MatchupInspectorProps {
  game: GamePrediction | null;
  timezone: TimezoneMode;
  oddsFormat: OddsFormat;
  aiPrediction?: AIGamePrediction;
  slateInsight?: GameAIInsight;
  aiLoading: boolean;
  aiError?: string;
  onRequestAIPrediction: (game: GamePrediction) => void;
  onAskWhyLost: (game: GamePrediction) => void;
  onJumpToProps: (teamAbbr: string) => void;
}

export function MatchupInspector({
  game,
  timezone,
  oddsFormat,
  aiPrediction,
  slateInsight,
  aiLoading,
  aiError,
  onRequestAIPrediction,
  onAskWhyLost,
  onJumpToProps,
}: MatchupInspectorProps) {
  if (!game) {
    return (
      <aside className="rounded-lg border border-[#1F2937] bg-[#111827] p-5">
        <p className="text-sm font-medium text-slate-200">Game Quant Breakdown</p>
        <p className="mt-1.5 text-xs text-slate-400">
          Select any matchup on the slate to inspect SOS-adjusted ratings, active lineup health, Four Factors, and schedule fatigue.
        </p>
      </aside>
    );
  }

  const tipLabel =
    game.state === 'live'
      ? `LIVE · ${game.live_detail}`
      : game.state === 'ended'
      ? `FINAL · ${formatTipoffTime(game.date_iso, timezone, game.status_text)}`
      : formatTipoffTime(game.date_iso, timezone, game.status_text);

  const favSide = game.proj_winner === game.home.tricode ? game.home : game.away;
  const favMarketImplied = calcImpliedFromAmerican(favSide.ml_odds);
  const mlEdge = favMarketImplied !== null ? favSide.win_prob - favMarketImplied : null;

  return (
    <aside className="rounded-lg border border-[#1F2937] bg-[#111827]">
      {/* Matchup Header */}
      <div className="border-b border-[#1F2937] p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <span className="font-mono tabular-nums">{tipLabel}</span>
          {game.is_nba_cup && <span className="text-amber-400 font-medium">NBA Cup</span>}
        </div>

        <div className="mt-2 flex items-baseline justify-between gap-3">
          <h2 className="font-display text-lg font-bold tracking-tight text-slate-50">
            {game.away.tricode} @ {game.home.tricode}
          </h2>
          <div className="font-mono text-xs font-semibold tabular-nums text-emerald-400">
            Pick: {game.proj_winner} ({game.winner_prob}%)
          </div>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-2.5 border-t border-[#1F2937] pt-3 text-xs">
          <div>
            <div className="text-[11px] text-slate-400">Projected Score</div>
            <div className="mt-0.5 font-mono font-semibold tabular-nums text-slate-100">
              {game.away.tricode} {game.proj_away_score} – {game.home.tricode} {game.proj_home_score}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Fair / Market ML</div>
            <div className="mt-0.5 font-mono font-semibold tabular-nums text-slate-100">
              {formatOdds(favSide.fair_odds, oddsFormat)} / {formatOdds(favSide.ml_odds, oddsFormat)}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Market Edge</div>
            <div
              className={`mt-0.5 font-mono font-semibold tabular-nums ${
                mlEdge === null
                  ? 'text-slate-400'
                  : mlEdge >= 3
                  ? 'text-emerald-400'
                  : mlEdge <= -3
                  ? 'text-rose-400'
                  : 'text-slate-200'
              }`}
            >
              {mlEdge !== null ? `${mlEdge >= 0 ? '+' : ''}${mlEdge.toFixed(1)}%` : 'No ML'}
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-400">Spread / O/U</div>
            <div className="mt-0.5 font-mono font-semibold tabular-nums text-slate-200">
              {game.odds.spread ?? '—'} · {game.odds.over_under ?? '—'}
            </div>
          </div>
        </div>

        {game.variance_warning && (
          <div className="mt-3 border-t border-[#1F2937] pt-2.5 text-xs leading-relaxed text-amber-300">
            <span className="font-mono font-semibold uppercase tracking-wide text-amber-400 mr-1.5">
              Variance Risk:
            </span>
            {game.variance_warning}
          </div>
        )}

        <div className="mt-3 flex flex-wrap items-center gap-2.5 border-t border-[#1F2937] pt-2.5">
          <span className="text-[11px] text-slate-400">Props:</span>
          <button
            type="button"
            onClick={() => onJumpToProps(game.away.tricode)}
            className="inline-flex items-center gap-0.5 text-xs font-medium text-emerald-400 hover:text-emerald-300 transition-colors"
          >
            <span>{game.away.tricode}</span>
            <ArrowUpRight className="h-3 w-3" />
          </button>
          <span className="text-slate-600" aria-hidden="true">
            ·
          </span>
          <button
            type="button"
            onClick={() => onJumpToProps(game.home.tricode)}
            className="inline-flex items-center gap-0.5 text-xs font-medium text-emerald-400 hover:text-emerald-300 transition-colors"
          >
            <span>{game.home.tricode}</span>
            <ArrowUpRight className="h-3 w-3" />
          </button>

          {game.state === 'ended' && game.model_correct === false && (
            <button
              type="button"
              onClick={() => onAskWhyLost(game)}
              className="ml-auto rounded border border-rose-500/40 bg-rose-500/10 px-2 py-1 text-[11px] font-semibold text-rose-300 hover:bg-rose-500/20 transition-colors whitespace-nowrap"
            >
              Why Did {game.proj_winner} Lose?
            </button>
          )}
        </div>
      </div>

      {/* Deep Second Opinion */}
      <div className="border-b border-[#1F2937] p-4 bg-[#0D131F]">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Bot className="h-3.5 w-3.5 text-emerald-400" />
            <h3 className="font-display text-xs font-semibold text-slate-100">
              AI Game Second Opinion
            </h3>
          </div>
          <button
            type="button"
            onClick={() => onRequestAIPrediction(game)}
            disabled={aiLoading}
            className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1 text-[11px] font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/25 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Sparkles className="h-3 w-3" />
            <span>{aiLoading ? 'Running...' : aiPrediction ? 'Re-Run' : 'Deep AI Pick'}</span>
          </button>
        </div>

        {aiError && (
          <div className="mt-2.5 rounded border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-xs text-rose-300">
            {aiError}
          </div>
        )}

        {aiLoading && !aiPrediction && (
          <div className="mt-2.5 space-y-1.5 animate-pulse">
            <div className="h-3.5 w-2/3 rounded bg-slate-800" />
            <div className="h-3 w-full rounded bg-slate-800" />
          </div>
        )}

        {aiPrediction ? (
          <div className="mt-2.5 space-y-2 border-t border-[#1F2937] pt-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs tabular-nums">
              <span className="font-bold text-slate-50">
                AI: <span className="text-emerald-400">{aiPrediction.aiPick}</span> ({aiPrediction.aiWinProb}%)
              </span>
              <span className="text-slate-300">
                {game.away.tricode} {aiPrediction.aiProjectedAwayScore}–{game.home.tricode} {aiPrediction.aiProjectedHomeScore}
              </span>
            </div>
            <div className="text-[11px] text-slate-400">
              {aiPrediction.confidence} · {aiPrediction.agreementWithModel.replace(/_/g, ' ')}
            </div>
            <p className="text-xs leading-relaxed text-slate-200">{aiPrediction.keyThesis}</p>
            <p className="text-[11px] leading-relaxed text-amber-300/90">
              Risk: {aiPrediction.riskFactor}
            </p>
          </div>
        ) : slateInsight ? (
          <div className="mt-2.5 space-y-1.5 border-t border-[#1F2937] pt-2.5">
            <div className="flex items-center justify-between gap-2 font-mono text-xs tabular-nums">
              <span className="font-semibold text-sky-300">
                Slate AI: {slateInsight.aiPick} ({slateInsight.aiWinProb}%)
              </span>
              <span className="text-[11px] text-slate-400">{slateInsight.confidence}</span>
            </div>
            <p className="text-xs leading-relaxed text-slate-200">{slateInsight.headlineInsight}</p>
            <p className="text-[11px] leading-relaxed text-amber-300/90">
              Risk: {slateInsight.riskFactor}
            </p>
          </div>
        ) : (
          <p className="mt-2 text-[11px] text-slate-400">
            Click Deep AI Pick for an independent scoreline, or use Slate AI Analyst to compare all games.
          </p>
        )}
      </div>

      {/* Quant Factor Breakdown */}
      <div className="p-4">
        <h3 className="font-display text-xs font-semibold text-slate-100">
          Quantitative Factor Breakdown
        </h3>
        <ul className="mt-2.5 divide-y divide-[#1F2937]">
          {game.reasons.map((reason, idx) => {
            const isWarning =
              reason.includes('Warning') ||
              reason.includes('Variance Risk') ||
              reason.includes('NOT YET SUBMITTED') ||
              reason.includes('injury shock') ||
              reason.includes('Fatigue');
            const isHighlight =
              reason.includes('Override') || reason.includes('Upset Pick') || reason.includes('Upset Watch');
            const isMarketAnchor =
              reason.startsWith('Pure Quant Margin:') || reason.startsWith('Market Spread Anchor:');
            return (
              <li
                key={idx}
                className={`py-2 text-xs leading-relaxed ${
                  isHighlight
                    ? 'text-emerald-300 font-medium'
                    : isWarning
                    ? 'text-amber-300/90'
                    : isMarketAnchor
                    ? 'text-sky-300 font-mono tabular-nums'
                    : 'text-slate-300'
                }`}
              >
                {reason}
              </li>
            );
          })}
        </ul>

        {game.news_alerts.length > 0 && (
          <div className="mt-4 border-t border-[#1F2937] pt-3">
            <h4 className="font-display text-xs font-semibold text-slate-200">
              Matchup News Alerts
            </h4>
            <ul className="mt-2 space-y-2">
              {game.news_alerts.map((alert, i) => (
                <li key={i} className="text-xs">
                  <div className="text-[11px] font-mono text-amber-400">
                    {alert.tags.join(' · ')} <span className="text-slate-500">· {alert.source}</span>
                  </div>
                  {alert.url ? (
                    <a
                      href={alert.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="mt-0.5 block text-slate-200 hover:text-emerald-300 transition-colors"
                    >
                      {alert.title}
                    </a>
                  ) : (
                    <p className="mt-0.5 text-slate-200">{alert.title}</p>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </aside>
  );
}
