import { useState, type FormEvent } from 'react';
import { Bot, Send, Sparkles } from 'lucide-react';
import type { AIChatMessage, AllGamesAIResponse, GamePrediction } from '../types/nba';

interface SlateAIAnalystPanelProps {
  dateLabel: string;
  games: GamePrediction[];
  focusedGame: GamePrediction | null;
  allGamesAnalysis: AllGamesAIResponse | null;
  allGamesLoading: boolean;
  allGamesError: string | null;
  onAnalyzeAllGames: () => void;
  chatMessages: AIChatMessage[];
  chatLoading: boolean;
  chatError: string | null;
  onAskSlateChat: (question: string, focusGameId?: string | null) => void;
  onClearChat: () => void;
}

const SLATE_QUICK_PROMPTS = [
  'Why did high-prob picks lose?',
  'Why did picks lose before?',
  'Which favorite is most vulnerable?',
  'Rank top 3 picks on this slate',
];

export function SlateAIAnalystPanel({
  dateLabel,
  games,
  focusedGame,
  allGamesAnalysis,
  allGamesLoading,
  allGamesError,
  onAnalyzeAllGames,
  chatMessages,
  chatLoading,
  chatError,
  onAskSlateChat,
  onClearChat,
}: SlateAIAnalystPanelProps) {
  const [questionInput, setQuestionInput] = useState('');

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const q = questionInput.trim();
    if (!q || chatLoading) return;
    onAskSlateChat(q, focusedGame?.game_id ?? null);
    setQuestionInput('');
  };

  return (
    <aside className="rounded-lg border border-[#1F2937] bg-[#111827] flex flex-col">
      {/* Header & Analyze All Games CTA */}
      <div className="border-b border-[#1F2937] p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Bot className="h-4 w-4 text-emerald-400 shrink-0" />
            <h2 className="font-display text-sm font-bold tracking-tight text-slate-50 truncate">
              Slate AI Analyst
            </h2>
          </div>

          <button
            type="button"
            onClick={onAnalyzeAllGames}
            disabled={allGamesLoading || games.length === 0}
            className="inline-flex items-center gap-1.5 rounded-md border border-emerald-500/40 bg-emerald-500/15 px-2.5 py-1.5 text-xs font-semibold text-emerald-300 transition-colors hover:bg-emerald-500/25 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Sparkles className="h-3.5 w-3.5" />
            <span>
              {allGamesLoading
                ? 'Analyzing...'
                : allGamesAnalysis
                ? 'Refresh All Games'
                : 'Analyze All Games'}
            </span>
          </button>
        </div>

        <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] font-mono text-slate-400 tabular-nums">
          <span>{games.length} Games · {dateLabel}</span>
          <span aria-hidden="true">·</span>
          <span>Prior-Miss Memory Active</span>
          {focusedGame && (
            <>
              <span aria-hidden="true">·</span>
              <span className="text-emerald-400">
                Focus: {focusedGame.away.tricode}@{focusedGame.home.tricode}
              </span>
            </>
          )}
        </div>
      </div>

      {/* Full-Slate AI Insights Summary */}
      {(allGamesLoading || allGamesError || allGamesAnalysis) && (
        <div className="border-b border-[#1F2937] bg-[#0D131F] p-4 space-y-3">
          {allGamesLoading && !allGamesAnalysis && (
            <div className="space-y-2 animate-pulse">
              <div className="h-3.5 w-5/6 rounded bg-slate-800" />
              <div className="h-3 w-full rounded bg-slate-800" />
              <div className="h-3 w-3/4 rounded bg-slate-800" />
            </div>
          )}

          {allGamesError && (
            <div className="rounded border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
              {allGamesError}
            </div>
          )}

          {allGamesAnalysis && (
            <>
              <p className="text-xs leading-relaxed text-slate-200">
                {allGamesAnalysis.slateHeadline}
              </p>

              {allGamesAnalysis.topPicks.length > 0 && (
                <div className="border-t border-[#1F2937] pt-2.5">
                  <div className="text-[11px] font-semibold text-emerald-400 mb-1.5">
                    Top Conviction Picks
                  </div>
                  <div className="space-y-1.5">
                    {allGamesAnalysis.topPicks.slice(0, 3).map((tp, i) => (
                      <div key={i} className="text-xs leading-snug">
                        <span className="font-mono font-semibold text-slate-100 tabular-nums">
                          {tp.matchup} · <span className="text-emerald-400">{tp.pick} ({tp.winProb}%)</span>
                        </span>
                        <span className="text-slate-400"> — {tp.reason}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {allGamesAnalysis.upsetWatch && (
                <div className="border-t border-[#1F2937] pt-2 text-xs leading-snug text-amber-300/90">
                  <span className="font-semibold text-amber-400">Upset Watch:</span>{' '}
                  {allGamesAnalysis.upsetWatch}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Quick Prompts & Slate Q&A Thread */}
      <div className="p-4 flex-1 flex flex-col gap-3">
        <div className="flex flex-wrap gap-1.5">
          {SLATE_QUICK_PROMPTS.map((q) => (
            <button
              key={q}
              type="button"
              disabled={chatLoading}
              onClick={() => onAskSlateChat(q, focusedGame?.game_id ?? null)}
              className="rounded border border-[#1F2937] bg-[#090D16] px-2.5 py-1 text-[11px] text-slate-300 transition-colors hover:border-slate-600 hover:text-slate-100 disabled:opacity-50 text-left"
            >
              {q}
            </button>
          ))}
        </div>

        {chatMessages.length === 0 ? (
          <div className="rounded border border-[#1F2937] bg-[#0D131F] p-3.5 text-xs leading-relaxed text-slate-400">
            Ask across every game on this slate or dig into prior-day upsets—e.g. why a heavy favorite lost, which B2B spots are traps, or how recent boxscores exposed a model miss.
          </div>
        ) : (
          <div className="space-y-2.5 max-h-[380px] overflow-y-auto pr-1">
            {chatMessages.map((msg, idx) => (
              <div
                key={idx}
                className={`rounded px-3 py-2.5 text-xs leading-relaxed whitespace-pre-line ${
                  msg.role === 'user'
                    ? 'bg-[#172033] text-slate-100 border border-[#243047]'
                    : 'bg-[#0D131F] text-slate-200 border border-[#1F2937]'
                }`}
              >
                <span className="font-mono text-[10px] font-semibold text-slate-400 mr-2">
                  {msg.role === 'user' ? 'YOU' : 'AI ANALYST'}
                </span>
                {msg.text.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
                  part.startsWith('**') && part.endsWith('**') ? (
                    <strong key={i} className="font-semibold text-slate-50">
                      {part.slice(2, -2)}
                    </strong>
                  ) : (
                    <span key={i}>{part}</span>
                  )
                )}
              </div>
            ))}
            {chatLoading && (
              <div className="rounded border border-[#1F2937] bg-[#0D131F] px-3 py-2 text-xs text-slate-400 animate-pulse">
                Pulling slate metrics & ESPN boxscore evidence...
              </div>
            )}
          </div>
        )}

        {chatError && (
          <div className="rounded border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
            {chatError}
          </div>
        )}

        <div className="space-y-2">
          <form onSubmit={handleSubmit} className="flex items-center gap-2">
            <input
              type="text"
              value={questionInput}
              onChange={(e) => setQuestionInput(e.target.value)}
              placeholder="Ask about any game or why a pick lost..."
              className="flex-1 rounded-md border border-[#1F2937] bg-[#090D16] px-3 py-2 text-xs text-slate-100 placeholder:text-slate-500 focus:border-emerald-500 focus:outline-none"
            />
            <button
              type="submit"
              disabled={!questionInput.trim() || chatLoading}
              aria-label="Send slate question"
              className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-[#1F2937] bg-[#172033] text-slate-200 transition-colors hover:border-emerald-500/50 hover:text-emerald-300 disabled:opacity-40 shrink-0"
            >
              <Send className="h-3.5 w-3.5" />
            </button>
          </form>
          {chatMessages.length > 0 && (
            <div className="flex justify-end">
              <button
                type="button"
                onClick={onClearChat}
                className="text-[11px] text-slate-500 hover:text-slate-300 transition-colors"
              >
                Clear conversation
              </button>
            </div>
          )}
        </div>
      </div>
    </aside>
  );
}
