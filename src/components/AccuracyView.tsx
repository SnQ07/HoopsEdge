import { Fragment, useState } from 'react';
import { Sparkles, X } from 'lucide-react';
import type {
  AccuracyResponse,
  GradedGame,
  LossAutopsyResult,
  RecentMissesAutopsyResult,
} from '../types/nba';

interface AccuracyViewProps {
  data: AccuracyResponse | null;
  days: number;
  loading: boolean;
  error: string | null;
  onChangeDays: (days: number) => void;
  autopsyByGameId: Record<string, LossAutopsyResult>;
  autopsyLoadingByGameId: Record<string, boolean>;
  autopsyErrorByGameId: Record<string, string>;
  onRequestGameAutopsy: (game: GradedGame) => void;
  recentMissesSummary: RecentMissesAutopsyResult | null;
  recentMissesLoading: boolean;
  recentMissesError: string | null;
  onRequestRecentMissesAutopsy: () => void;
  onDismissRecentMisses: () => void;
}

const DAY_WINDOWS = [3, 5, 7, 10, 14];

export function AccuracyView({
  data,
  days,
  loading,
  error,
  onChangeDays,
  autopsyByGameId,
  autopsyLoadingByGameId,
  autopsyErrorByGameId,
  onRequestGameAutopsy,
  recentMissesSummary,
  recentMissesLoading,
  recentMissesError,
  onRequestRecentMissesAutopsy,
  onDismissRecentMisses,
}: AccuracyViewProps) {
  const [expandedGameIds, setExpandedGameIds] = useState<Record<string, boolean>>({});

  const missCount = (data?.games ?? []).filter((g) => g.correct === false).length;

  const handleToggleGameAutopsy = (game: GradedGame) => {
    const gid = game.game_id;
    const isCurrentlyExpanded = Boolean(expandedGameIds[gid]);
    if (isCurrentlyExpanded) {
      setExpandedGameIds((prev) => ({ ...prev, [gid]: false }));
      return;
    }
    setExpandedGameIds((prev) => ({ ...prev, [gid]: true }));
    if (!autopsyByGameId[gid] && !autopsyLoadingByGameId[gid]) {
      onRequestGameAutopsy(game);
    }
  };

  return (
    <div className="space-y-5">
      <section className="flex flex-col gap-3 rounded-lg border border-[#1F2937] bg-[#111827] p-4 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <h2 className="font-display text-base font-semibold text-slate-50">
            Point-in-Time Historical Model Grading
          </h2>
          <p className="mt-0.5 text-xs text-slate-400">
            {data?.note ?? 'Evaluates completed games using pre-tip team logs and boxscore absence records.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <div className="inline-flex items-center rounded-md border border-[#1F2937] bg-[#090D16] p-0.5">
            {DAY_WINDOWS.map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => onChangeDays(d)}
                className={`rounded px-3 py-1.5 font-mono text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  days === d ? 'bg-[#172033] text-emerald-300' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {d} Days
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={onRequestRecentMissesAutopsy}
            disabled={recentMissesLoading || loading || missCount === 0}
            className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-3 py-2 text-xs font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/25 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>
              {recentMissesLoading
                ? 'Analyzing Misses...'
                : `Analyze Recent Misses (${missCount})`}
            </span>
          </button>
        </div>
      </section>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-300">
          {error}
        </div>
      )}

      {/* Multi-Game Miss Patterns Autopsy */}
      {(recentMissesLoading || recentMissesError || recentMissesSummary) && (
        <section className="rounded-lg border border-emerald-500/30 bg-[#111827] p-5">
          <div className="flex items-start justify-between gap-4">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-emerald-400 shrink-0" />
              <h3 className="font-display text-sm font-semibold text-slate-50">
                Recent Misses Pattern Autopsy · Past {days} Days
              </h3>
            </div>
            <button
              type="button"
              onClick={onDismissRecentMisses}
              aria-label="Close recent misses autopsy"
              className="text-slate-400 hover:text-slate-200 transition-colors"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {recentMissesLoading && (
            <div className="mt-3 space-y-2 animate-pulse">
              <div className="h-4 w-3/4 rounded bg-slate-800" />
              <div className="h-3 w-full rounded bg-slate-800" />
              <div className="h-3 w-2/3 rounded bg-slate-800" />
            </div>
          )}

          {recentMissesError && (
            <div className="mt-3 rounded border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {recentMissesError}
            </div>
          )}

          {recentMissesSummary && (
            <div className="mt-3 space-y-3">
              <p className="text-xs leading-relaxed text-slate-200">{recentMissesSummary.summary}</p>
              {recentMissesSummary.patterns.length > 0 && (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 border-t border-[#1F2937] pt-3">
                  {recentMissesSummary.patterns.map((p, idx) => (
                    <div key={idx} className="rounded border border-[#1F2937] bg-[#0D131F] p-3 space-y-1">
                      <div className="text-xs font-semibold text-amber-300">{p.pattern}</div>
                      <div className="text-xs text-slate-300">{p.examples}</div>
                      <div className="text-[11px] text-emerald-300/90">Takeaway: {p.takeaway}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {/* 4 KPI Strip */}
      <section className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-lg border border-[#1F2937] bg-[#111827] px-4 py-3.5">
          <div className="text-xs text-slate-400">Graded Sample</div>
          <div className="mt-1 font-mono text-xl font-bold tabular-nums text-slate-50">
            {loading ? '—' : `${data?.total ?? 0} Games`}
          </div>
          <div className="mt-0.5 text-xs text-slate-400">Past {days} days (PHT)</div>
        </div>

        <div className="rounded-lg border border-[#1F2937] bg-[#111827] px-4 py-3.5">
          <div className="text-xs text-slate-400">Straight-Up Win Rate</div>
          <div className="mt-1 font-mono text-xl font-bold tabular-nums text-emerald-400">
            {loading ? '—' : `${data?.win_pct ?? 0}%`}
          </div>
          <div className="mt-0.5 font-mono text-xs text-slate-400 tabular-nums">
            {data ? `${data.correct} of ${data.total} correct` : '—'}
          </div>
        </div>

        <div className="rounded-lg border border-[#1F2937] bg-[#111827] px-4 py-3.5">
          <div className="text-xs text-slate-400">Upset Pick Hit Rate</div>
          <div className="mt-1 font-mono text-xl font-bold tabular-nums text-amber-400">
            {loading ? '—' : `${data?.upset_pct ?? 0}%`}
          </div>
          <div className="mt-0.5 font-mono text-xs text-slate-400 tabular-nums">
            {data ? `${data.upset_correct} of ${data.upset_total} upset picks` : '—'}
          </div>
        </div>

        <div className="rounded-lg border border-[#1F2937] bg-[#111827] px-4 py-3.5">
          <div className="text-xs text-slate-400">Avg Margin Error</div>
          <div className="mt-1 font-mono text-xl font-bold tabular-nums text-slate-50">
            {loading
              ? '—'
              : data?.avg_margin_err !== null && data?.avg_margin_err !== undefined
              ? `${data.avg_margin_err} pts`
              : '—'}
          </div>
          <div className="mt-0.5 text-xs text-slate-400">Mean absolute spread error</div>
        </div>
      </section>

      {/* Model Calibration & Brier Audit */}
      <section className="rounded-lg border border-[#1F2937] bg-[#111827] overflow-hidden">
        <div className="border-b border-[#1F2937] px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-display text-sm font-semibold text-slate-100">
            Model Calibration &amp; Brier Audit
          </h3>
          <span className="text-xs text-slate-400">
            Compares predicted win probabilities against actual win rates (Brier &lt; 0.220 target)
          </span>
        </div>

        {loading ? (
          <div className="p-5 space-y-2.5 animate-pulse">
            <div className="h-5 w-1/3 rounded bg-slate-800" />
            <div className="h-24 w-full rounded bg-slate-800" />
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-12 divide-y lg:divide-y-0 lg:divide-x divide-[#1F2937]">
            <div className="lg:col-span-4 p-5 grid grid-cols-2 lg:grid-cols-1 gap-4">
              <div>
                <div className="text-xs text-slate-400">Brier Score</div>
                <div
                  className={`mt-1 font-mono text-2xl font-bold tabular-nums ${
                    data?.calibration?.brier_score === null || data?.calibration?.brier_score === undefined
                      ? 'text-slate-400'
                      : data.calibration.brier_score < 0.22
                      ? 'text-emerald-400'
                      : data.calibration.brier_score <= 0.25
                      ? 'text-amber-400'
                      : 'text-rose-400'
                  }`}
                >
                  {data?.calibration?.brier_score !== null && data?.calibration?.brier_score !== undefined
                    ? data.calibration.brier_score.toFixed(3)
                    : '—'}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-400">
                  {data?.calibration?.brier_score !== null && data?.calibration?.brier_score !== undefined
                    ? data.calibration.brier_score < 0.22
                      ? 'Sharp probability skill (below 0.220)'
                      : data.calibration.brier_score <= 0.25
                      ? 'Moderate skill (0.250 = coin flip)'
                      : 'Overconfident or noisy probabilities'
                    : 'Insufficient sample'}
                </div>
              </div>

              <div>
                <div className="text-xs text-slate-400">Log Loss</div>
                <div className="mt-1 font-mono text-2xl font-bold tabular-nums text-slate-100">
                  {data?.calibration?.log_loss !== null && data?.calibration?.log_loss !== undefined
                    ? data.calibration.log_loss.toFixed(3)
                    : '—'}
                </div>
                <div className="mt-0.5 text-[11px] text-slate-400">
                  Heavily penalizes 80%+ model misses
                </div>
              </div>
            </div>

            <div className="lg:col-span-8 overflow-x-auto">
              <table className="w-full text-left text-xs font-mono tabular-nums">
                <thead className="border-b border-[#1F2937] bg-[#0D131F] text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Confidence Band</th>
                    <th className="px-4 py-2.5 font-medium text-right">Games</th>
                    <th className="px-4 py-2.5 font-medium text-right">Model Avg</th>
                    <th className="px-4 py-2.5 font-medium text-right">Actual Win %</th>
                    <th className="px-4 py-2.5 font-medium text-right">Calibration Gap</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1F2937]">
                  {(data?.calibration?.buckets ?? []).length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-6 text-center font-sans text-slate-400">
                        No calibration buckets available yet.
                      </td>
                    </tr>
                  ) : (
                    (data?.calibration?.buckets ?? []).map((b) => {
                      const hasSample = b.count > 0;
                      const absGap = Math.abs(b.gap);
                      const gapColor = !hasSample
                        ? 'text-slate-500'
                        : absGap <= 6
                        ? 'text-emerald-400'
                        : absGap <= 12
                        ? 'text-amber-400'
                        : 'text-rose-400';

                      return (
                        <tr key={b.label} className="hover:bg-[#141D2E]">
                          <td className="px-4 py-2.5 font-semibold text-slate-200">{b.label}</td>
                          <td className="px-4 py-2.5 text-right text-slate-300">{b.count}</td>
                          <td className="px-4 py-2.5 text-right text-slate-300">
                            {hasSample ? `${b.avg_pred_prob.toFixed(1)}%` : '—'}
                          </td>
                          <td className="px-4 py-2.5 text-right text-slate-100 font-semibold">
                            {hasSample ? `${b.actual_win_pct.toFixed(1)}%` : '—'}
                          </td>
                          <td className={`px-4 py-2.5 text-right font-semibold ${gapColor}`}>
                            {hasSample ? `${b.gap >= 0 ? '+' : ''}${b.gap.toFixed(1)}%` : '—'}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>

      {/* Model vs. Market & ATS Benchmark */}
      <section className="rounded-lg border border-[#1F2937] bg-[#111827] overflow-hidden">
        <div className="border-b border-[#1F2937] px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <h3 className="font-display text-sm font-semibold text-slate-100">
            Model vs. Market &amp; ATS Benchmark
          </h3>
          <span className="text-xs text-slate-400">
            65/35 Market-Anchored Pick vs. Pure Stats vs. DraftKings Closing Line (ATS on ≥0.5 pt edges)
          </span>
        </div>

        {loading ? (
          <div className="p-5 grid grid-cols-2 lg:grid-cols-5 gap-4 animate-pulse">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-14 rounded bg-slate-800" />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-2 lg:grid-cols-5 divide-y lg:divide-y-0 lg:divide-x divide-[#1F2937]">
            <div className="p-4">
              <div className="text-xs text-slate-400">Anchored Model (65/35)</div>
              <div className="mt-1 font-mono text-xl font-bold tabular-nums text-emerald-400">
                {data ? `${data.win_pct}%` : '—'}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
                {data ? `${data.correct}/${data.total} · Err ${data.avg_margin_err ?? '—'} pts` : '—'}
              </div>
            </div>

            <div className="p-4">
              <div className="text-xs text-slate-400">Pure Quant (No Odds)</div>
              <div className="mt-1 font-mono text-xl font-bold tabular-nums text-slate-100">
                {data?.market_benchmark?.pure_win_pct !== null && data?.market_benchmark?.pure_win_pct !== undefined
                  ? `${data.market_benchmark.pure_win_pct}%`
                  : '—'}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
                {data?.market_benchmark
                  ? `Err ${data.market_benchmark.pure_avg_margin_err ?? '—'} pts`
                  : '—'}
              </div>
            </div>

            <div className="p-4">
              <div className="text-xs text-slate-400">Vegas Favorite</div>
              <div className="mt-1 font-mono text-xl font-bold tabular-nums text-sky-300">
                {data?.market_benchmark?.vegas_win_pct !== null && data?.market_benchmark?.vegas_win_pct !== undefined
                  ? `${data.market_benchmark.vegas_win_pct}%`
                  : '—'}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
                {data?.market_benchmark
                  ? `${data.market_benchmark.vegas_correct}/${data.market_benchmark.vegas_total} · Err ${data.market_benchmark.vegas_avg_margin_err ?? '—'} pts`
                  : '—'}
              </div>
            </div>

            <div className="p-4">
              <div className="text-xs text-slate-400">Pure Quant ATS</div>
              <div
                className={`mt-1 font-mono text-xl font-bold tabular-nums ${
                  data?.market_benchmark?.ats_pct === null || data?.market_benchmark?.ats_pct === undefined
                    ? 'text-slate-400'
                    : data.market_benchmark.ats_pct >= 52.4
                    ? 'text-emerald-400'
                    : data.market_benchmark.ats_pct >= 50
                    ? 'text-amber-400'
                    : 'text-rose-400'
                }`}
              >
                {data?.market_benchmark?.ats_pct !== null && data?.market_benchmark?.ats_pct !== undefined
                  ? `${data.market_benchmark.ats_pct}%`
                  : '—'}
              </div>
              <div className="mt-0.5 font-mono text-[11px] text-slate-400 tabular-nums">
                {data?.market_benchmark
                  ? `${data.market_benchmark.ats_correct}-${data.market_benchmark.ats_total - data.market_benchmark.ats_correct} (${data.market_benchmark.ats_total} edges)`
                  : '—'}
              </div>
            </div>

            <div className="p-4 col-span-2 lg:col-span-1">
              <div className="text-xs text-slate-400">Closing Line Coverage</div>
              <div className="mt-1 font-mono text-xl font-bold tabular-nums text-slate-100">
                {data?.market_benchmark && data.total > 0
                  ? `${data.market_benchmark.vegas_total}/${data.total}`
                  : '—'}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-400">
                Matched DraftKings lines
              </div>
            </div>
          </div>
        )}
      </section>

      {/* Graded Ledger */}
      <section className="rounded-lg border border-[#1F2937] bg-[#111827] overflow-hidden">
        <div className="border-b border-[#1F2937] px-5 py-3.5 flex items-center justify-between gap-4">
          <h3 className="font-display text-sm font-semibold text-slate-100">
            Graded Games Ledger
          </h3>
          <span className="text-xs text-slate-400">
            Click &ldquo;Why Lost?&rdquo; on any miss for an ESPN boxscore autopsy
          </span>
        </div>

        {loading ? (
          <div className="p-5 space-y-2.5 animate-pulse">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="h-8 rounded bg-slate-800" />
            ))}
          </div>
        ) : (data?.games?.length ?? 0) === 0 ? (
          <div className="p-8 text-center text-xs text-slate-400">
            No completed games found in this {days}-day window.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs font-mono tabular-nums">
              <thead className="border-b border-[#1F2937] bg-[#0D131F] text-slate-400">
                <tr>
                  <th className="px-4 py-2.5 font-medium">Date (PHT)</th>
                  <th className="px-4 py-2.5 font-medium">Matchup</th>
                  <th className="px-4 py-2.5 font-medium">Final Score</th>
                  <th className="px-4 py-2.5 font-medium">Model Pick</th>
                  <th className="px-4 py-2.5 font-medium">Closing Line</th>
                  <th className="px-4 py-2.5 font-medium text-right">Win Prob</th>
                  <th className="px-4 py-2.5 font-medium">Winner</th>
                  <th className="px-4 py-2.5 font-medium text-right">ATS</th>
                  <th className="px-4 py-2.5 font-medium text-right">Grade</th>
                  <th className="px-4 py-2.5 font-medium text-right">Autopsy</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#1F2937]">
                {data!.games.map((g, idx) => {
                  const rowKey = g.game_id || `${g.date_pht}-${g.matchup}-${idx}`;
                  const isMiss = g.correct === false;
                  const isExpanded = Boolean(expandedGameIds[g.game_id]);
                  const autopsy = autopsyByGameId[g.game_id];
                  const autopsyLoading = Boolean(autopsyLoadingByGameId[g.game_id]);
                  const autopsyError = autopsyErrorByGameId[g.game_id];

                  const atsColor =
                    g.ats_result === 'COVER'
                      ? 'text-emerald-400'
                      : g.ats_result === 'LOSS'
                      ? 'text-rose-400'
                      : g.ats_result === 'PUSH'
                      ? 'text-amber-400'
                      : 'text-slate-500';
                  const atsLabel =
                    g.ats_result === 'NO_EDGE' ? 'EVEN' : g.ats_result ?? '—';

                  return (
                    <Fragment key={rowKey}>
                      <tr className="hover:bg-[#141D2E]">
                        <td className="px-4 py-2.5 text-slate-400">{g.date_pht}</td>
                        <td className="px-4 py-2.5 text-slate-100 font-semibold">
                          {g.matchup}
                          {g.upset_pick && <span className="ml-2 text-amber-400">Upset</span>}
                        </td>
                        <td className="px-4 py-2.5 text-slate-300">{g.score}</td>
                        <td className="px-4 py-2.5 text-slate-200">{g.proj_winner}</td>
                        <td className="px-4 py-2.5 text-sky-300">{g.vegas_spread ?? '—'}</td>
                        <td className="px-4 py-2.5 text-right text-slate-300">{g.winner_prob}%</td>
                        <td className="px-4 py-2.5 text-slate-200">{g.actual_winner}</td>
                        <td className={`px-4 py-2.5 text-right font-semibold ${atsColor}`}>
                          {atsLabel}
                        </td>
                        <td
                          className={`px-4 py-2.5 text-right font-semibold ${
                            g.correct ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {g.correct ? 'HIT' : 'MISS'}
                        </td>
                        <td className="px-4 py-2.5 text-right font-sans">
                          {isMiss ? (
                            <button
                              type="button"
                              onClick={() => handleToggleGameAutopsy(g)}
                              className="rounded border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-[11px] font-semibold text-rose-300 hover:bg-rose-500/20 transition-colors whitespace-nowrap"
                            >
                              {isExpanded ? 'Hide' : 'Why Lost?'}
                            </button>
                          ) : (
                            <span className="text-slate-600">—</span>
                          )}
                        </td>
                      </tr>

                      {isMiss && isExpanded && (
                        <tr className="bg-[#0D131F]">
                          <td colSpan={10} className="px-5 py-3.5 font-sans">
                            {autopsyLoading ? (
                              <div className="space-y-1.5 animate-pulse">
                                <div className="h-3.5 w-1/2 rounded bg-slate-800" />
                                <div className="h-3 w-full rounded bg-slate-800" />
                              </div>
                            ) : autopsyError ? (
                              <div className="flex flex-wrap items-center gap-3 text-xs text-rose-300">
                                <span>{autopsyError}</span>
                                <button
                                  type="button"
                                  onClick={() => onRequestGameAutopsy(g)}
                                  className="rounded border border-rose-500/40 bg-rose-500/10 px-2 py-0.5 text-[11px] font-semibold text-rose-200 hover:bg-rose-500/20 transition-colors"
                                >
                                  Retry
                                </button>
                              </div>
                            ) : autopsy ? (
                              <div className="space-y-1.5 text-xs">
                                <div className="font-semibold text-slate-100">{autopsy.headline}</div>
                                <div className="text-slate-300">
                                  <span className="text-slate-400 font-medium">Primary Cause: </span>
                                  {autopsy.primaryCause}
                                </div>
                                <div className="text-slate-300">
                                  <span className="text-sky-300 font-medium">Boxscore Swing: </span>
                                  {autopsy.boxscoreSwing}
                                </div>
                                <div className="text-amber-300/90">
                                  <span className="font-medium">Model Blind Spot: </span>
                                  {autopsy.modelBlindSpot}
                                </div>
                              </div>
                            ) : null}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
