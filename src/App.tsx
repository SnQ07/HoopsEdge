/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useState } from 'react';
import { AccuracyView } from './components/AccuracyView';
import { InjuriesNewsView } from './components/InjuriesNewsView';
import { PropEdgeView } from './components/PropEdgeView';
import { SlateView } from './components/SlateView';
import { TopBar, type ActiveView } from './components/TopBar';
import type {
  AccuracyResponse,
  AIChatMessage,
  AIGamePrediction,
  AllGamesAIResponse,
  GamePrediction,
  GradedGame,
  InjuriesResponse,
  LossAutopsyResult,
  NewsResponse,
  OddsFormat,
  RecentMissesAutopsyResult,
  TimezoneMode,
  TodayGamesResponse,
} from './types/nba';
import { fetchJsonSafe } from './utils/api';
import { getTodayPhtYmd } from './utils/formatters';

function loadStoredPref<T extends string>(key: string, fallback: T, valid: T[]): T {
  try {
    const val = localStorage.getItem(key);
    if (val && valid.includes(val as T)) return val as T;
  } catch {
    // ignore storage failures
  }
  return fallback;
}

export default function App() {
  const [activeView, setActiveView] = useState<ActiveView>('slate');
  const [timezone, setTimezone] = useState<TimezoneMode>(() =>
    loadStoredPref('hoopsedge_tz', 'PHT', ['PHT', 'ET'])
  );
  const [oddsFormat, setOddsFormat] = useState<OddsFormat>(() =>
    loadStoredPref('hoopsedge_odds', 'american', ['american', 'decimal'])
  );

  // Slate state
  const [selectedDate, setSelectedDate] = useState<string>(() => getTodayPhtYmd());
  const [slateData, setSlateData] = useState<TodayGamesResponse | null>(null);
  const [slateLoading, setSlateLoading] = useState(true);
  const [slateError, setSlateError] = useState<string | null>(null);
  const [selectedGameId, setSelectedGameId] = useState<string | null>(null);

  // Single-game AI second opinion state
  const [aiPredictions, setAiPredictions] = useState<Record<string, AIGamePrediction>>({});
  const [aiLoadingByGame, setAiLoadingByGame] = useState<Record<string, boolean>>({});
  const [aiErrorByGame, setAiErrorByGame] = useState<Record<string, string>>({});

  // Full-slate AI insights & Slate AI Analyst Chat (scoped per date)
  const [allGamesAnalysisByDate, setAllGamesAnalysisByDate] = useState<Record<string, AllGamesAIResponse>>({});
  const [allGamesLoading, setAllGamesLoading] = useState(false);
  const [allGamesError, setAllGamesError] = useState<string | null>(null);

  const [slateChatByDate, setSlateChatByDate] = useState<Record<string, AIChatMessage[]>>({});
  const [slateChatLoading, setSlateChatLoading] = useState(false);
  const [slateChatError, setSlateChatError] = useState<string | null>(null);

  // Props team filter jump
  const [propTeamFilter, setPropTeamFilter] = useState<string | null>(null);

  // Injuries & News state
  const [injuriesData, setInjuriesData] = useState<InjuriesResponse | null>(null);
  const [newsData, setNewsData] = useState<NewsResponse | null>(null);
  const [injuriesLoading, setInjuriesLoading] = useState(false);
  const [injuriesError, setInjuriesError] = useState<string | null>(null);

  // Accuracy & Loss Autopsy state
  const [accuracyDays, setAccuracyDays] = useState(5);
  const [accuracyData, setAccuracyData] = useState<AccuracyResponse | null>(null);
  const [accuracyLoading, setAccuracyLoading] = useState(false);
  const [accuracyError, setAccuracyError] = useState<string | null>(null);
  const [autopsyByGameId, setAutopsyByGameId] = useState<Record<string, LossAutopsyResult>>({});
  const [autopsyLoadingByGameId, setAutopsyLoadingByGameId] = useState<Record<string, boolean>>({});
  const [autopsyErrorByGameId, setAutopsyErrorByGameId] = useState<Record<string, string>>({});
  const [recentMissesSummary, setRecentMissesSummary] = useState<RecentMissesAutopsyResult | null>(null);
  const [recentMissesLoading, setRecentMissesLoading] = useState(false);
  const [recentMissesError, setRecentMissesError] = useState<string | null>(null);

  const handleTimezoneChange = (tz: TimezoneMode) => {
    setTimezone(tz);
    try {
      localStorage.setItem('hoopsedge_tz', tz);
    } catch {
      // ignore
    }
  };

  const handleOddsFormatChange = (fmt: OddsFormat) => {
    setOddsFormat(fmt);
    try {
      localStorage.setItem('hoopsedge_odds', fmt);
    } catch {
      // ignore
    }
  };

  const fetchSlate = useCallback(async (dateYmd: string) => {
    setSlateLoading(true);
    setSlateError(null);
    setAllGamesError(null);
    setSlateChatError(null);
    try {
      const json = await fetchJsonSafe<TodayGamesResponse>(
        `/api/today-games?date=${encodeURIComponent(dateYmd)}`,
        undefined,
        'Failed to load slate'
      );
      setSlateData(json);
      setSelectedGameId((prev) => {
        if (prev && json.games.some((g) => g.game_id === prev)) return prev;
        return json.games[0]?.game_id ?? null;
      });
    } catch (e: any) {
      setSlateError(String(e?.message ?? e));
    } finally {
      setSlateLoading(false);
    }
  }, []);

  const fetchInjuriesAndNews = useCallback(async () => {
    setInjuriesLoading(true);
    setInjuriesError(null);
    try {
      const [injJson, newsJson] = await Promise.all([
        fetchJsonSafe<InjuriesResponse>('/api/injuries', undefined, 'Failed to load injuries'),
        fetchJsonSafe<NewsResponse>('/api/news', undefined, 'Failed to load news'),
      ]);
      setInjuriesData(injJson);
      setNewsData(newsJson);
    } catch (e: any) {
      setInjuriesError(String(e?.message ?? e));
    } finally {
      setInjuriesLoading(false);
    }
  }, []);

  const fetchAccuracy = useCallback(async (days: number) => {
    setAccuracyLoading(true);
    setAccuracyError(null);
    setRecentMissesSummary(null);
    setRecentMissesError(null);
    try {
      const json = await fetchJsonSafe<AccuracyResponse>(
        `/api/accuracy?days=${days}`,
        undefined,
        'Failed to load model accuracy'
      );
      setAccuracyData(json);
    } catch (e: any) {
      setAccuracyError(String(e?.message ?? e));
    } finally {
      setAccuracyLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSlate(selectedDate);
  }, [selectedDate, fetchSlate]);

  useEffect(() => {
    if (activeView === 'injuries' && !injuriesData && !injuriesLoading) {
      fetchInjuriesAndNews();
    }
  }, [activeView, injuriesData, injuriesLoading, fetchInjuriesAndNews]);

  useEffect(() => {
    if (activeView === 'accuracy') {
      fetchAccuracy(accuracyDays);
    }
  }, [activeView, accuracyDays, fetchAccuracy]);

  const handleRefresh = () => {
    if (activeView === 'slate') fetchSlate(selectedDate);
    else if (activeView === 'injuries') fetchInjuriesAndNews();
    else if (activeView === 'accuracy') fetchAccuracy(accuracyDays);
    else fetchSlate(selectedDate);
  };

  const handleRequestAIPrediction = async (game: GamePrediction) => {
    const gid = game.game_id;
    setAiLoadingByGame((prev) => ({ ...prev, [gid]: true }));
    setAiErrorByGame((prev) => ({ ...prev, [gid]: '' }));
    try {
      const json = await fetchJsonSafe<{ prediction?: AIGamePrediction }>(
        '/api/ai/predict-game',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ game }),
        },
        'AI request failed'
      );
      if (json.prediction) {
        setAiPredictions((prev) => ({ ...prev, [gid]: json.prediction! }));
      }
    } catch (e: any) {
      setAiErrorByGame((prev) => ({ ...prev, [gid]: String(e?.message ?? e) }));
    } finally {
      setAiLoadingByGame((prev) => ({ ...prev, [gid]: false }));
    }
  };

  const handleAnalyzeAllGames = async () => {
    if (!slateData?.games?.length) return;
    setAllGamesLoading(true);
    setAllGamesError(null);
    try {
      const json = await fetchJsonSafe<{ analysis?: AllGamesAIResponse }>(
        '/api/ai/analyze-all-games',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ games: slateData.games, dateLabel: slateData.date_label }),
        },
        'Full-slate AI analysis failed'
      );
      if (json.analysis) {
        setAllGamesAnalysisByDate((prev) => ({ ...prev, [selectedDate]: json.analysis! }));
      }
    } catch (e: any) {
      setAllGamesError(String(e?.message ?? e));
    } finally {
      setAllGamesLoading(false);
    }
  };

  const handleAskSlateChat = async (question: string, focusGameId?: string | null) => {
    const prevHistory = slateChatByDate[selectedDate] ?? [];
    const nextHistory: AIChatMessage[] = [...prevHistory, { role: 'user', text: question }];
    setSlateChatByDate((prev) => ({ ...prev, [selectedDate]: nextHistory }));
    setSlateChatLoading(true);
    setSlateChatError(null);

    try {
      const json = await fetchJsonSafe<{ answer?: string }>(
        '/api/ai/slate-chat',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            games: slateData?.games ?? [],
            dateLabel: slateData?.date_label ?? selectedDate,
            question,
            history: prevHistory,
            focusGameId: focusGameId ?? selectedGameId,
          }),
        },
        'Slate AI request failed'
      );
      setSlateChatByDate((prev) => ({
        ...prev,
        [selectedDate]: [...nextHistory, { role: 'assistant', text: String(json.answer || '') }],
      }));
    } catch (e: any) {
      setSlateChatError(String(e?.message ?? e));
    } finally {
      setSlateChatLoading(false);
    }
  };

  const handleRequestGameAutopsy = async (game: GradedGame) => {
    const gid = game.game_id;
    setAutopsyLoadingByGameId((prev) => ({ ...prev, [gid]: true }));
    setAutopsyErrorByGameId((prev) => ({ ...prev, [gid]: '' }));
    try {
      const json = await fetchJsonSafe<{ autopsy?: LossAutopsyResult }>(
        '/api/ai/loss-autopsy',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ gradedGame: game }),
        },
        'Autopsy request failed'
      );
      if (json.autopsy) {
        setAutopsyByGameId((prev) => ({ ...prev, [gid]: json.autopsy! }));
      }
    } catch (e: any) {
      setAutopsyErrorByGameId((prev) => ({ ...prev, [gid]: String(e?.message ?? e) }));
    } finally {
      setAutopsyLoadingByGameId((prev) => ({ ...prev, [gid]: false }));
    }
  };

  const handleRequestRecentMissesAutopsy = async () => {
    const misses = (accuracyData?.games ?? []).filter((g) => g.correct === false);
    if (misses.length === 0) return;
    setRecentMissesLoading(true);
    setRecentMissesError(null);
    try {
      const json = await fetchJsonSafe<{ recentSummary?: RecentMissesAutopsyResult }>(
        '/api/ai/loss-autopsy',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ recentMisses: misses }),
        },
        'Recent misses analysis failed'
      );
      setRecentMissesSummary(json.recentSummary ?? null);
    } catch (e: any) {
      setRecentMissesError(String(e?.message ?? e));
    } finally {
      setRecentMissesLoading(false);
    }
  };

  const handleJumpToProps = (teamAbbr: string) => {
    setPropTeamFilter(teamAbbr);
    setActiveView('props');
  };

  const isRefreshing =
    (activeView === 'slate' && slateLoading) ||
    (activeView === 'injuries' && injuriesLoading) ||
    (activeView === 'accuracy' && accuracyLoading);

  return (
    <div className="min-h-screen bg-[#090D16] text-slate-100">
      <TopBar
        activeView={activeView}
        onSelectView={setActiveView}
        onRefresh={handleRefresh}
        isRefreshing={isRefreshing}
      />

      <main className="mx-auto max-w-[1440px] px-4 py-6 sm:px-6">
        {activeView === 'slate' && (
          <SlateView
            data={slateData}
            loading={slateLoading}
            error={slateError}
            selectedDate={selectedDate}
            onChangeDate={setSelectedDate}
            timezone={timezone}
            onChangeTimezone={handleTimezoneChange}
            oddsFormat={oddsFormat}
            onChangeOddsFormat={handleOddsFormatChange}
            selectedGameId={selectedGameId}
            onSelectGame={setSelectedGameId}
            aiPredictions={aiPredictions}
            aiLoadingByGame={aiLoadingByGame}
            aiErrorByGame={aiErrorByGame}
            onRequestAIPrediction={handleRequestAIPrediction}
            allGamesAnalysis={allGamesAnalysisByDate[selectedDate] ?? null}
            allGamesLoading={allGamesLoading}
            allGamesError={allGamesError}
            onAnalyzeAllGames={handleAnalyzeAllGames}
            slateChatMessages={slateChatByDate[selectedDate] ?? []}
            slateChatLoading={slateChatLoading}
            slateChatError={slateChatError}
            onAskSlateChat={handleAskSlateChat}
            onClearSlateChat={() => {
              setSlateChatByDate((prev) => ({ ...prev, [selectedDate]: [] }));
              setSlateChatError(null);
            }}
            onJumpToProps={handleJumpToProps}
          />
        )}

        {activeView === 'props' && (
          <PropEdgeView
            oddsFormat={oddsFormat}
            initialTeamFilter={propTeamFilter}
            onClearTeamFilter={() => setPropTeamFilter(null)}
          />
        )}

        {activeView === 'injuries' && (
          <InjuriesNewsView
            injuriesData={injuriesData}
            newsData={newsData}
            loading={injuriesLoading}
            error={injuriesError}
          />
        )}

        {activeView === 'accuracy' && (
          <AccuracyView
            data={accuracyData}
            days={accuracyDays}
            loading={accuracyLoading}
            error={accuracyError}
            onChangeDays={setAccuracyDays}
            autopsyByGameId={autopsyByGameId}
            autopsyLoadingByGameId={autopsyLoadingByGameId}
            autopsyErrorByGameId={autopsyErrorByGameId}
            onRequestGameAutopsy={handleRequestGameAutopsy}
            recentMissesSummary={recentMissesSummary}
            recentMissesLoading={recentMissesLoading}
            recentMissesError={recentMissesError}
            onRequestRecentMissesAutopsy={handleRequestRecentMissesAutopsy}
            onDismissRecentMisses={() => {
              setRecentMissesSummary(null);
              setRecentMissesError(null);
            }}
          />
        )}
      </main>
    </div>
  );
}
