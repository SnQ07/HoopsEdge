import { useMemo, useState } from 'react';
import { ExternalLink } from 'lucide-react';
import type { InjuriesResponse, NewsResponse } from '../types/nba';

interface InjuriesNewsViewProps {
  injuriesData: InjuriesResponse | null;
  newsData: NewsResponse | null;
  loading: boolean;
  error: string | null;
}

type StatusFilter = 'ALL' | 'OUT' | 'DOUBTFUL' | 'QUESTIONABLE' | 'PROBABLE';

export function InjuriesNewsView({
  injuriesData,
  newsData,
  loading,
  error,
}: InjuriesNewsViewProps) {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [alertsOnly, setAlertsOnly] = useState(false);
  const [slateOnly, setSlateOnly] = useState(false);

  const filteredInjuries = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return (injuriesData?.injuries ?? [])
      .filter((inj) => {
        const st = inj.status.toUpperCase();
        if (statusFilter !== 'ALL' && !st.includes(statusFilter)) return false;
        if (q) {
          const hay = `${inj.player} ${inj.team} ${inj.details}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => b.impact_pts - a.impact_pts);
  }, [injuriesData, statusFilter, searchTerm]);

  const filteredArticles = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return (newsData?.articles ?? []).filter((art) => {
      if (alertsOnly && !art.is_alert) return false;
      if (slateOnly && !art.playing_soon) return false;
      if (q) {
        const hay = `${art.title} ${art.summary} ${art.team_abbrs.join(' ')} ${art.players.join(' ')}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [newsData, alertsOnly, slateOnly, searchTerm]);

  return (
    <div className="space-y-5">
      {/* Toolbar */}
      <section className="flex flex-col gap-3 rounded-lg border border-[#1F2937] bg-[#111827] p-3.5 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex items-center rounded-md border border-[#1F2937] bg-[#090D16] p-0.5">
            {(['ALL', 'OUT', 'DOUBTFUL', 'QUESTIONABLE', 'PROBABLE'] as StatusFilter[]).map((st) => (
              <button
                key={st}
                type="button"
                onClick={() => setStatusFilter(st)}
                className={`rounded px-2.5 py-1.5 text-xs font-medium whitespace-nowrap shrink-0 transition-colors ${
                  statusFilter === st ? 'bg-[#172033] text-slate-50' : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {st === 'ALL' ? 'All Statuses' : st.charAt(0) + st.slice(1).toLowerCase()}
              </button>
            ))}
          </div>

          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search player or team..."
            className="w-52 rounded-md border border-[#1F2937] bg-[#090D16] px-3 py-1.5 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
          />
        </div>

        <div className="flex flex-wrap items-center gap-3 text-xs">
          <button
            type="button"
            onClick={() => setAlertsOnly((v) => !v)}
            className={`rounded border px-3 py-1.5 font-medium transition-colors whitespace-nowrap shrink-0 ${
              alertsOnly
                ? 'border-amber-500/50 bg-amber-500/15 text-amber-300'
                : 'border-[#1F2937] bg-[#090D16] text-slate-300 hover:text-slate-100'
            }`}
          >
            Alerts Only
          </button>

          <button
            type="button"
            onClick={() => setSlateOnly((v) => !v)}
            className={`rounded border px-3 py-1.5 font-medium transition-colors whitespace-nowrap shrink-0 ${
              slateOnly
                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-300'
                : 'border-[#1F2937] bg-[#090D16] text-slate-300 hover:text-slate-100'
            }`}
          >
            Playing Soon
          </button>

          {injuriesData?.official_meta?.report_url && (
            <a
              href={injuriesData.official_meta.report_url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 text-emerald-400 hover:text-emerald-300 whitespace-nowrap shrink-0"
            >
              <span>Official NBA PDF</span>
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </section>

      {error && (
        <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-4 text-sm text-rose-300">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-5 xl:grid-cols-12 items-start">
        {/* Injury Report Table */}
        <section className="xl:col-span-7 rounded-lg border border-[#1F2937] bg-[#111827] overflow-hidden">
          <div className="flex items-center justify-between border-b border-[#1F2937] px-5 py-3.5">
            <h2 className="font-display text-sm font-semibold text-slate-100">
              League Injury Report ({filteredInjuries.length})
            </h2>
            {injuriesData?.official_meta?.report_time && (
              <span className="font-mono text-xs text-slate-400">
                NBA PDF: {injuriesData.official_meta.report_time}
              </span>
            )}
          </div>

          {loading ? (
            <div className="p-5 space-y-2.5 animate-pulse">
              {Array.from({ length: 8 }).map((_, i) => (
                <div key={i} className="h-8 rounded bg-slate-800" />
              ))}
            </div>
          ) : filteredInjuries.length === 0 ? (
            <div className="p-8 text-center text-xs text-slate-400">
              No injuries match the current filter.
            </div>
          ) : (
            <div className="max-h-[680px] overflow-auto">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 border-b border-[#1F2937] bg-[#0D131F] text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5 font-medium">Player</th>
                    <th className="px-4 py-2.5 font-medium">Team</th>
                    <th className="px-4 py-2.5 font-medium">Status</th>
                    <th className="px-4 py-2.5 font-medium text-right">PPG / APG</th>
                    <th className="px-4 py-2.5 font-medium text-right">Impact</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#1F2937]">
                  {filteredInjuries.map((inj, idx) => {
                    const stLow = inj.status.toLowerCase();
                    const stColor = stLow.includes('out')
                      ? 'text-rose-400'
                      : stLow.includes('doubtful')
                      ? 'text-amber-400'
                      : stLow.includes('questionable')
                      ? 'text-amber-300'
                      : 'text-emerald-400';
                    return (
                      <tr key={`${inj.player}-${idx}`} className="hover:bg-[#141D2E]">
                        <td className="px-4 py-2.5">
                          <div className="font-medium text-slate-100">{inj.player}</div>
                          {inj.details && (
                            <div className="mt-0.5 text-[11px] text-slate-400 line-clamp-1">
                              {inj.details}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-2.5 text-slate-300 whitespace-nowrap">{inj.team}</td>
                        <td className={`px-4 py-2.5 font-mono font-semibold whitespace-nowrap ${stColor}`}>
                          {inj.status}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums text-slate-300 whitespace-nowrap">
                          {inj.ppg.toFixed(1)} / {inj.apg.toFixed(1)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-slate-200 whitespace-nowrap">
                          -{inj.impact_pts.toFixed(1)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        {/* News & Transactions */}
        <section className="xl:col-span-5 space-y-5">
          <div className="rounded-lg border border-[#1F2937] bg-[#111827]">
            <div className="border-b border-[#1F2937] px-5 py-3.5">
              <h2 className="font-display text-sm font-semibold text-slate-100">
                NBA News & Lineup Wire ({filteredArticles.length})
              </h2>
            </div>

            {loading ? (
              <div className="p-5 space-y-3 animate-pulse">
                {Array.from({ length: 5 }).map((_, i) => (
                  <div key={i} className="h-14 rounded bg-slate-800" />
                ))}
              </div>
            ) : (
              <div className="max-h-[420px] divide-y divide-[#1F2937] overflow-y-auto">
                {filteredArticles.map((art, i) => (
                  <article key={i} className="p-4 hover:bg-[#131C2B] transition-colors">
                    <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px] text-slate-400">
                      <span className={art.is_alert ? 'text-amber-400 font-semibold' : 'text-slate-300'}>
                        {art.tags.join(' · ')}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{art.source}</span>
                      {art.pht_time && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{art.pht_time}</span>
                        </>
                      )}
                      {art.team_abbrs.length > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-emerald-400">{art.team_abbrs.join(', ')}</span>
                        </>
                      )}
                    </div>
                    <h3 className="mt-1 font-sans text-sm font-semibold text-slate-100">
                      {art.url ? (
                        <a
                          href={art.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="hover:text-emerald-300 transition-colors"
                        >
                          {art.title}
                        </a>
                      ) : (
                        art.title
                      )}
                    </h3>
                    {art.summary && (
                      <p className="mt-1 text-xs leading-relaxed text-slate-400 line-clamp-2">
                        {art.summary}
                      </p>
                    )}
                  </article>
                ))}
              </div>
            )}
          </div>

          {/* Transactions */}
          {(newsData?.transactions?.length ?? 0) > 0 && (
            <div className="rounded-lg border border-[#1F2937] bg-[#111827]">
              <div className="border-b border-[#1F2937] px-5 py-3.5">
                <h2 className="font-display text-sm font-semibold text-slate-100">
                  Recent Transactions
                </h2>
              </div>
              <ul className="max-h-60 divide-y divide-[#1F2937] overflow-y-auto">
                {newsData!.transactions.map((tx, i) => (
                  <li key={i} className="px-4 py-3 text-xs">
                    <div className="font-mono text-[11px] text-slate-400">
                      <span className="text-slate-200 font-semibold">{tx.abbr || tx.team}</span> · {tx.date}
                    </div>
                    <p className="mt-0.5 text-slate-300">{tx.description}</p>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
