import { GoogleGenAI, Type } from '@google/genai';
import { fetchGameBoxscoreEvidence, getRecentMissedGamesContext } from './nbaEngine.ts';
import type {
  AIChatMessage,
  AIGamePrediction,
  AISlateDigest,
  AllGamesAIResponse,
  GameAIInsight,
  GameBoxscoreEvidence,
  GamePrediction,
  GradedGame,
  LossAutopsyResult,
  RecentMissesAutopsyResult,
} from '../src/types/nba.ts';

const PRIMARY_MODEL = 'gemini-4-hydrogen';
const FALLBACK_MODEL = 'gemini-3.5-flash-lite';
const AI_CACHE_TTL_MS = 5 * 60_000;

const AUTOPSY_CACHE = new Map<string, LossAutopsyResult>();
const RECENT_MISSES_CACHE = new Map<string, { time: number; data: RecentMissesAutopsyResult }>();
const ALL_GAMES_CACHE = new Map<string, { time: number; data: AllGamesAIResponse }>();
const SLATE_DIGEST_CACHE = new Map<string, { time: number; data: AISlateDigest }>();
const GAME_AI_CACHE = new Map<string, { time: number; data: AIGamePrediction }>();
const aiInflight = new Map<string, Promise<any>>();

function singleFlightAi<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const existing = aiInflight.get(key);
  if (existing) return existing;
  const p = fn().finally(() => aiInflight.delete(key));
  aiInflight.set(key, p);
  return p;
}

function isRetryableAiError(err: unknown): boolean {
  const raw = String((err as any)?.message ?? err ?? '').toLowerCase();
  return (
    raw.includes('503') ||
    raw.includes('unavailable') ||
    raw.includes('high demand') ||
    raw.includes('overloaded') ||
    raw.includes('500') ||
    raw.includes('internal') ||
    raw.includes('429') ||
    raw.includes('resource_exhausted') ||
    raw.includes('quota') ||
    raw.includes('timeout') ||
    raw.includes('econnreset') ||
    raw.includes('fetch failed')
  );
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function generateWithRetryAndFallback<T>(runner: (model: string) => Promise<T>): Promise<T> {
  const schedule: Array<{ model: string; waitBeforeMs: number }> = [
    { model: PRIMARY_MODEL, waitBeforeMs: 0 },
    { model: PRIMARY_MODEL, waitBeforeMs: 700 },
    { model: FALLBACK_MODEL, waitBeforeMs: 400 },
    { model: FALLBACK_MODEL, waitBeforeMs: 1100 },
  ];

  let lastError: unknown;
  for (const step of schedule) {
    if (step.waitBeforeMs > 0) {
      await delay(step.waitBeforeMs + Math.floor(Math.random() * 250));
    }
    try {
      return await runner(step.model);
    } catch (err) {
      lastError = err;
      if (!isRetryableAiError(err)) {
        throw err;
      }
    }
  }
  throw lastError;
}

function safeParseModelJson<T>(rawText: string | undefined): T {
  const cleaned = (rawText ?? '{}')
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .trim();
  return JSON.parse(cleaned || '{}') as T;
}

function getAiClient(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY is not configured. Add it in Settings > Secrets to enable AI predictions.');
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

function formatBoxscoreEvidence(ev: GameBoxscoreEvidence | null): string {
  if (!ev) return 'Boxscore Evidence: Not available yet.';
  const a = ev.team_stats.away;
  const h = ev.team_stats.home;
  const qLines =
    ev.quarters.away.length > 0
      ? `Quarters: ${ev.away_abbr} [${ev.quarters.away.join(', ')}] vs ${ev.home_abbr} [${ev.quarters.home.join(', ')}] | Lead Changes: ${ev.lead_changes}`
      : `Lead Changes: ${ev.lead_changes}`;

  const lines = [
    `Actual Boxscore (${ev.away_abbr} ${ev.away_score} - ${ev.home_abbr} ${ev.home_score}): ${qLines}`,
    `Shooting: ${ev.away_abbr} FG ${a.fg} (${a.fg_pct}), 3PT ${a.three_pt} (${a.three_pct}), FT ${a.ft} (${a.ft_pct}) | ${ev.home_abbr} FG ${h.fg} (${h.fg_pct}), 3PT ${h.three_pt} (${h.three_pct}), FT ${h.ft} (${h.ft_pct})`,
    `Possessions & Hustle: ${ev.away_abbr} REB ${a.rebounds} (ORB ${a.orb}), AST ${a.assists}, TOV ${a.turnovers} (allowed ${a.turnover_pts} pts off TOV) | ${ev.home_abbr} REB ${h.rebounds} (ORB ${h.orb}), AST ${h.assists}, TOV ${h.turnovers} (allowed ${h.turnover_pts} pts off TOV)`,
    `Scoring Splits: ${ev.away_abbr} Paint ${a.paint_pts}, FastBreak ${a.fast_break_pts}, Bench ${a.bench_pts}, MaxLead ${a.largest_lead} | ${ev.home_abbr} Paint ${h.paint_pts}, FastBreak ${h.fast_break_pts}, Bench ${h.bench_pts}, MaxLead ${h.largest_lead}`,
    `Top Scorers (${ev.away_abbr}): ${ev.top_performers.away.join(' | ') || 'N/A'}`,
    `Top Scorers (${ev.home_abbr}): ${ev.top_performers.home.join(' | ') || 'N/A'}`,
  ];

  if (ev.dnps.away.length > 0 || ev.dnps.home.length > 0) {
    lines.push(
      `Boxscore DNPs: ${ev.away_abbr} [${ev.dnps.away.join(', ') || 'None'}] | ${ev.home_abbr} [${ev.dnps.home.join(', ') || 'None'}]`
    );
  }
  return lines.join('\n');
}

function formatGameContext(game: GamePrediction, boxscore: GameBoxscoreEvidence | null = null): string {
  const lines = [
    `Game ID: ${game.game_id}`,
    `Matchup: ${game.away.name} (${game.away.tricode}, ${game.away.record}, L5 ${game.away.l5}) @ ${game.home.name} (${game.home.tricode}, ${game.home.record}, L5 ${game.home.l5})`,
    `Status: ${game.state.toUpperCase()} · ${game.status_text}${game.live_detail ? ` (${game.live_detail})` : ''}`,
    `Quant Model Pick (65/35 Market-Anchored): ${game.proj_winner} (${game.winner_prob}% win prob, fair odds ${game.winner_fair_odds > 0 ? `+${game.winner_fair_odds}` : game.winner_fair_odds}, proj margin ${game.proj_margin} pts)`,
    ...(game.pure_proj_winner
      ? [
          `Pure Quant Margin (Before Market Blend): ${game.pure_proj_winner} by ${game.pure_proj_margin ?? game.proj_margin} pts${
            game.market_disagreement !== null && game.market_disagreement !== undefined
              ? ` (Market Δ: ${game.market_disagreement >= 0 ? '+' : ''}${game.market_disagreement} pts vs Vegas home spread)`
              : ''
          }`,
        ]
      : []),
    `Quant Projected Score: ${game.away.tricode} ${game.proj_away_score} – ${game.home.tricode} ${game.proj_home_score} (Total ${game.proj_total})`,
    `Market Odds: Spread ${game.odds.spread ?? 'N/A'} | O/U ${game.odds.over_under ?? 'N/A'} | Away ML ${game.away.ml_odds ?? 'N/A'} | Home ML ${game.home.ml_odds ?? 'N/A'}`,
    `Schedule Fatigue: ${game.away.tricode} B2B=${game.away.b2b ? game.away.b2b_type || 'Yes' : 'No'} | ${game.home.tricode} B2B=${game.home.b2b ? game.home.b2b_type || 'Yes' : 'No'}`,
    game.upset_tag ? `Upset Flag: ${game.upset_tag}` : 'Upset Flag: None',
    ...(game.variance_warning ? [`Variance Risk Alert: ${game.variance_warning}`] : []),
    'Quantitative Factor Breakdown:',
    ...game.reasons.map((r) => `- ${r}`),
  ];

  if (game.news_alerts.length > 0) {
    lines.push('Recent News Alerts:');
    for (const n of game.news_alerts) {
      lines.push(`- [${n.tags.join(', ')}] ${n.title} (${n.source})`);
    }
  }
  if (game.state === 'ended' && game.actual_winner) {
    lines.push(
      `Actual Final Score: ${game.away.tricode} ${game.away.score} - ${game.home.tricode} ${game.home.score} (Winner: ${game.actual_winner} · Model ${game.model_correct ? 'HIT' : 'MISS'})`
    );
  }
  if (boxscore) {
    lines.push(formatBoxscoreEvidence(boxscore));
  }
  return lines.join('\n');
}

export async function generateGameAIPrediction(game: GamePrediction): Promise<AIGamePrediction> {
  const cacheKey = `${game.game_id}:${game.state}:${game.proj_winner}:${game.winner_prob}`;
  const cached = GAME_AI_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.time < AI_CACHE_TTL_MS) {
    return cached.data;
  }

  return singleFlightAi(`game:${cacheKey}`, async () => {
    const ai = getAiClient();
    const boxscore = game.state !== 'upcoming' ? await fetchGameBoxscoreEvidence(game.game_id, game.state === 'ended') : null;
    const context = formatGameContext(game, boxscore);

    const response = await generateWithRetryAndFallback((model) =>
      ai.models.generateContent({
        model,
        contents: `Analyze this NBA matchup and provide your independent AI prediction:\n\n${context}`,
        config: {
          systemInstruction:
            'You are a sharp NBA quantitative sports analyst providing an independent second-opinion prediction alongside the HoopsEdge statistical model. Weigh active lineup health, rest/B2B fatigue, Four Factors, H2H history, and market spread/moneyline pricing. Be crisp, objective, and avoid hype. Never fabricate stats not present in the context.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              aiPick: {
                type: Type.STRING,
                description: `Team tricode (${game.away.tricode} or ${game.home.tricode})`,
              },
              aiWinProb: {
                type: Type.INTEGER,
                description: 'Estimated win probability percentage from 50 to 95',
              },
              aiProjectedAwayScore: {
                type: Type.INTEGER,
                description: `Projected score for ${game.away.tricode}`,
              },
              aiProjectedHomeScore: {
                type: Type.INTEGER,
                description: `Projected score for ${game.home.tricode}`,
              },
              confidence: {
                type: Type.STRING,
                description: 'One of: HIGH, MEDIUM, LOW',
              },
              agreementWithModel: {
                type: Type.STRING,
                description: 'One of: AGREES, SLIGHT_LEAN_DIFF, CONTRARIAN',
              },
              keyThesis: {
                type: Type.STRING,
                description: '2-3 concise sentences explaining the core analytical thesis behind this prediction.',
              },
              riskFactor: {
                type: Type.STRING,
                description: '1 concise sentence naming the biggest swing risk or injury watch for this pick.',
              },
            },
            required: [
              'aiPick',
              'aiWinProb',
              'aiProjectedAwayScore',
              'aiProjectedHomeScore',
              'confidence',
              'agreementWithModel',
              'keyThesis',
              'riskFactor',
            ],
          },
        },
      })
    );

    const parsed = safeParseModelJson<AIGamePrediction>(response.text);
    const normalizedPick =
      parsed.aiPick?.toUpperCase().includes(game.away.tricode)
        ? game.away.tricode
        : parsed.aiPick?.toUpperCase().includes(game.home.tricode)
        ? game.home.tricode
        : game.proj_winner;

    const conf = ['HIGH', 'MEDIUM', 'LOW'].includes(String(parsed.confidence).toUpperCase())
      ? (String(parsed.confidence).toUpperCase() as AIGamePrediction['confidence'])
      : 'MEDIUM';

    const agr = ['AGREES', 'SLIGHT_LEAN_DIFF', 'CONTRARIAN'].includes(String(parsed.agreementWithModel).toUpperCase())
      ? (String(parsed.agreementWithModel).toUpperCase() as AIGamePrediction['agreementWithModel'])
      : normalizedPick === game.proj_winner
      ? 'AGREES'
      : 'CONTRARIAN';

    const result: AIGamePrediction = {
      aiPick: normalizedPick,
      aiWinProb: Math.max(50, Math.min(99, Math.round(Number(parsed.aiWinProb) || game.winner_prob))),
      aiProjectedAwayScore: Math.round(Number(parsed.aiProjectedAwayScore) || game.proj_away_score),
      aiProjectedHomeScore: Math.round(Number(parsed.aiProjectedHomeScore) || game.proj_home_score),
      confidence: conf,
      agreementWithModel: agr,
      keyThesis: String(parsed.keyThesis || '').trim(),
      riskFactor: String(parsed.riskFactor || '').trim(),
    };
    GAME_AI_CACHE.set(cacheKey, { time: Date.now(), data: result });
    return result;
  });
}

export async function askGameFollowUp(
  game: GamePrediction,
  question: string,
  history: AIChatMessage[] = []
): Promise<string> {
  const ai = getAiClient();
  const boxscore = game.state !== 'upcoming' ? await fetchGameBoxscoreEvidence(game.game_id, game.state === 'ended') : null;
  const context = formatGameContext(game, boxscore);

  const transcript = history
    .slice(-6)
    .map((m) => `${m.role === 'user' ? 'User' : 'Analyst'}: ${m.text}`)
    .join('\n');

  const prompt = [
    'Matchup Context:',
    context,
    transcript ? `\nRecent Conversation:\n${transcript}` : '',
    `\nUser Question: ${question}`,
  ]
    .filter(Boolean)
    .join('\n');

  const response = await generateWithRetryAndFallback((model) =>
    ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction:
          'You are the HoopsEdge NBA Quant Analyst. Answer the user question directly and concisely in 2-4 crisp sentences grounded strictly in the provided matchup context (injuries, fatigue, Four Factors, H2H, market odds, boxscore evidence, and model projections). Never invent stats or player availability not in the context.',
      },
    })
  );

  return (response.text ?? 'Unable to generate an answer right now.').trim();
}

export async function generateSlateDigestWithAI(
  games: GamePrediction[],
  dateLabel: string
): Promise<AISlateDigest> {
  if (games.length === 0) {
    throw new Error('No games on this slate to analyze.');
  }
  const cacheKey = `${dateLabel}:${games.map((g) => `${g.game_id}-${g.state}-${g.winner_prob}`).join('|')}`;
  const cached = SLATE_DIGEST_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.time < AI_CACHE_TTL_MS) {
    return cached.data;
  }

  return singleFlightAi(`digest:${cacheKey}`, async () => {
    const ai = getAiClient();
    const slateContext = games
      .map((g) => {
        const mls = `Market ML: ${g.away.tricode} ${g.away.ml_odds ?? 'N/A'} / ${g.home.tricode} ${g.home.ml_odds ?? 'N/A'} | Spread: ${g.odds.spread ?? 'N/A'} | O/U: ${g.odds.over_under ?? 'N/A'}`;
        const flags = [
          g.upset_tag,
          g.away.b2b ? `${g.away.tricode} B2B` : null,
          g.home.b2b ? `${g.home.tricode} B2B` : null,
        ]
          .filter(Boolean)
          .join(' · ');
        return `- ${g.away.tricode} (${g.away.record}) @ ${g.home.tricode} (${g.home.record}) [${g.state}] | Model: ${g.proj_winner} ${g.winner_prob}% by ${g.proj_margin} (${g.proj_away_score}-${g.proj_home_score}) | ${mls}${flags ? ` | Flags: ${flags}` : ''}\n  Top Notes: ${g.reasons.slice(0, 4).join(' ; ')}`;
      })
      .join('\n');

    const response = await generateWithRetryAndFallback((model) =>
      ai.models.generateContent({
        model,
        contents: `Review the NBA slate for ${dateLabel} and produce a sharp quant digest:\n\n${slateContext}`,
        config: {
          systemInstruction:
            'You are a quantitative NBA betting and analytics desk lead. Synthesize the slate into top high-conviction picks, the best live underdog/upset spot (if any), and caution traps where injury uncertainty or B2B variance makes passing smart. Ground every claim strictly in the provided slate metrics.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              slateHeadline: {
                type: Type.STRING,
                description: 'One concise sentence summarizing the slate landscape.',
              },
              topPicks: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    matchup: { type: Type.STRING, description: 'e.g. BOS @ LAL' },
                    pick: { type: Type.STRING, description: 'Team tricode' },
                    winProb: { type: Type.INTEGER, description: 'Win probability 50-99' },
                    reason: { type: Type.STRING, description: 'Concise 1-sentence edge rationale' },
                  },
                  required: ['matchup', 'pick', 'winProb', 'reason'],
                },
              },
              upsetSpot: {
                type: Type.OBJECT,
                nullable: true,
                properties: {
                  matchup: { type: Type.STRING },
                  lean: { type: Type.STRING, description: 'Underdog tricode' },
                  reason: { type: Type.STRING },
                },
                required: ['matchup', 'lean', 'reason'],
              },
              cautionSpots: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    matchup: { type: Type.STRING },
                    reason: { type: Type.STRING },
                  },
                  required: ['matchup', 'reason'],
                },
              },
            },
            required: ['slateHeadline', 'topPicks', 'cautionSpots'],
          },
        },
      })
    );

    const parsed = safeParseModelJson<AISlateDigest>(response.text);
    const result: AISlateDigest = {
      slateHeadline: String(parsed.slateHeadline || 'Slate digest ready.'),
      topPicks: Array.isArray(parsed.topPicks) ? parsed.topPicks.slice(0, 4) : [],
      upsetSpot: parsed.upsetSpot ?? null,
      cautionSpots: Array.isArray(parsed.cautionSpots) ? parsed.cautionSpots.slice(0, 3) : [],
    };
    SLATE_DIGEST_CACHE.set(cacheKey, { time: Date.now(), data: result });
    return result;
  });
}

export async function analyzeAllGamesWithAI(
  games: GamePrediction[],
  dateLabel: string
): Promise<AllGamesAIResponse> {
  if (games.length === 0) {
    throw new Error('No games on this slate to analyze.');
  }
  const cacheKey = `${dateLabel}:${games.map((g) => `${g.game_id}-${g.state}-${g.winner_prob}`).join('|')}`;
  const cached = ALL_GAMES_CACHE.get(cacheKey);
  if (cached && Date.now() - cached.time < AI_CACHE_TTL_MS) {
    return cached.data;
  }

  return singleFlightAi(`all:${cacheKey}`, async () => {
    const ai = getAiClient();

  const boxResults = await Promise.allSettled(
    games.map((g) => (g.state !== 'upcoming' ? fetchGameBoxscoreEvidence(g.game_id, g.state === 'ended') : Promise.resolve(null)))
  );
  const boxscores = boxResults.map((r) => (r.status === 'fulfilled' ? r.value : null));

  const slateContext = games
    .map((g, idx) => {
      const box = boxscores[idx];
      const base = [
        `[${idx + 1}] game_id="${g.game_id}" | ${g.away.tricode} (${g.away.record}, L5 ${g.away.l5}) @ ${g.home.tricode} (${g.home.record}, L5 ${g.home.l5}) | State: ${g.state.toUpperCase()} (${g.status_text})`,
        `Model: ${g.proj_winner} ${g.winner_prob}% (margin ${g.proj_margin}, proj ${g.proj_away_score}-${g.proj_home_score}) | Spread ${g.odds.spread ?? 'N/A'} | O/U ${g.odds.over_under ?? 'N/A'} | ML ${g.away.tricode} ${g.away.ml_odds ?? 'N/A'} / ${g.home.tricode} ${g.home.ml_odds ?? 'N/A'}`,
        `B2B: ${g.away.tricode}=${g.away.b2b ? g.away.b2b_type || 'Yes' : 'No'}, ${g.home.tricode}=${g.home.b2b ? g.home.b2b_type || 'Yes' : 'No'}${g.upset_tag ? ` | ${g.upset_tag}` : ''}`,
        `Key Factors: ${g.reasons.slice(0, 6).join(' ; ')}`,
      ];
      if (g.state === 'ended' && g.actual_winner) {
        base.push(`Final: ${g.away.tricode} ${g.away.score} - ${g.home.tricode} ${g.home.score} (Actual Winner: ${g.actual_winner}, Model ${g.model_correct ? 'HIT' : 'MISS'})`);
      }
      if (box) {
        base.push(formatBoxscoreEvidence(box));
      }
      return base.join('\n');
    })
    .join('\n\n');

    const response = await generateWithRetryAndFallback((model) =>
      ai.models.generateContent({
        model,
        contents: `Analyze EVERY game on the ${dateLabel} NBA slate (${games.length} total games). Produce one insight entry per game_id, plus overall topPicks, slateHeadline, and upsetWatch:\n\n${slateContext}`,
        config: {
          systemInstruction:
            'You are the lead HoopsEdge NBA quantitative analyst. Analyze ALL games on the slate individually and collectively. For upcoming/live games, give your sharp AI pick, probability, alignment with the quant model, a crisp 1-sentence edge insight, and the main swing risk. For completed games where the model MISSED, explain briefly in headlineInsight what actually swung the upset (e.g., 3PT variance, turnovers, quarter collapse, or missing rotation player). Ground every claim strictly in provided numbers.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              slateHeadline: {
                type: Type.STRING,
                description: 'One concise sentence summarizing the entire slate edge landscape.',
              },
              perGameInsights: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    game_id: { type: Type.STRING, description: 'Exact game_id string from context' },
                    aiPick: { type: Type.STRING, description: 'Team tricode (away or home)' },
                    aiWinProb: { type: Type.INTEGER, description: 'Win probability 50-99' },
                    confidence: { type: Type.STRING, description: 'HIGH, MEDIUM, or LOW' },
                    agreementWithModel: { type: Type.STRING, description: 'AGREES, SLIGHT_LEAN_DIFF, or CONTRARIAN' },
                    headlineInsight: {
                      type: Type.STRING,
                      description: 'One sharp sentence summarizing the game edge or why a completed upset happened.',
                    },
                    riskFactor: {
                      type: Type.STRING,
                      description: 'Short 1-sentence swing risk or key takeaway.',
                    },
                  },
                  required: [
                    'game_id',
                    'aiPick',
                    'aiWinProb',
                    'confidence',
                    'agreementWithModel',
                    'headlineInsight',
                    'riskFactor',
                  ],
                },
              },
              topPicks: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    matchup: { type: Type.STRING },
                    pick: { type: Type.STRING },
                    winProb: { type: Type.INTEGER },
                    reason: { type: Type.STRING },
                  },
                  required: ['matchup', 'pick', 'winProb', 'reason'],
                },
              },
              upsetWatch: {
                type: Type.STRING,
                nullable: true,
                description: 'Concise 1-sentence summary of the top upset threat or recent upset pattern on this slate.',
              },
            },
            required: ['slateHeadline', 'perGameInsights', 'topPicks'],
          },
        },
      })
    );

    const parsed = safeParseModelJson<AllGamesAIResponse>(response.text);
    const gameMap = new Map(games.map((g) => [g.game_id, g]));
    const insightById = new Map<string, GameAIInsight>();

    for (const item of parsed.perGameInsights ?? []) {
      const g = gameMap.get(String(item.game_id));
      if (!g) continue;
      const rawPick = String(item.aiPick ?? '').toUpperCase();
      const normalizedPick = rawPick.includes(g.away.tricode)
        ? g.away.tricode
        : rawPick.includes(g.home.tricode)
        ? g.home.tricode
        : g.proj_winner;
      const conf = ['HIGH', 'MEDIUM', 'LOW'].includes(String(item.confidence).toUpperCase())
        ? (String(item.confidence).toUpperCase() as GameAIInsight['confidence'])
        : 'MEDIUM';
      const agr = ['AGREES', 'SLIGHT_LEAN_DIFF', 'CONTRARIAN'].includes(String(item.agreementWithModel).toUpperCase())
        ? (String(item.agreementWithModel).toUpperCase() as GameAIInsight['agreementWithModel'])
        : normalizedPick === g.proj_winner
        ? 'AGREES'
        : 'CONTRARIAN';

      insightById.set(g.game_id, {
        game_id: g.game_id,
        aiPick: normalizedPick,
        aiWinProb: Math.max(50, Math.min(99, Math.round(Number(item.aiWinProb) || g.winner_prob))),
        confidence: conf,
        agreementWithModel: agr,
        headlineInsight: String(item.headlineInsight || '').trim(),
        riskFactor: String(item.riskFactor || '').trim(),
      });
    }

    const completeInsights: GameAIInsight[] = games.map((g) => {
      const found = insightById.get(g.game_id);
      if (found) return found;
      return {
        game_id: g.game_id,
        aiPick: g.proj_winner,
        aiWinProb: g.winner_prob,
        confidence: g.winner_prob >= 68 ? 'HIGH' : g.winner_prob >= 58 ? 'MEDIUM' : 'LOW',
        agreementWithModel: 'AGREES',
        headlineInsight: g.summary_line,
        riskFactor: g.upset_tag ?? 'Monitor closing injury report before tipoff.',
      };
    });

    const result: AllGamesAIResponse = {
      slateHeadline: String(parsed.slateHeadline || `${games.length}-game slate analyzed.`).trim(),
      perGameInsights: completeInsights,
      topPicks: Array.isArray(parsed.topPicks) ? parsed.topPicks.slice(0, 4) : [],
      upsetWatch: parsed.upsetWatch ? String(parsed.upsetWatch).trim() : null,
    };
    ALL_GAMES_CACHE.set(cacheKey, { time: Date.now(), data: result });
    return result;
  });
}

export async function chatAcrossSlateWithAI(params: {
  games: GamePrediction[];
  dateLabel: string;
  question: string;
  history?: AIChatMessage[];
  focusGameId?: string | null;
}): Promise<string> {
  const ai = getAiClient();
  const { games, dateLabel, question, history = [], focusGameId } = params;

  // Enrich live/ended games on the active slate (prioritizing focused game & misses) with boxscore evidence
  const activeBoxTargets = games
    .filter((g) => g.state !== 'upcoming')
    .sort((a, b) => {
      if (a.game_id === focusGameId) return -1;
      if (b.game_id === focusGameId) return 1;
      if (a.model_correct === false && b.model_correct !== false) return -1;
      if (b.model_correct === false && a.model_correct !== false) return 1;
      return b.winner_prob - a.winner_prob;
    })
    .slice(0, 8);

  const [activeBoxResults, recentMissesRes] = await Promise.allSettled([
    Promise.allSettled(activeBoxTargets.map((g) => fetchGameBoxscoreEvidence(g.game_id, g.state === 'ended'))),
    getRecentMissedGamesContext(5, 6),
  ]);
  const activeBoxes =
    activeBoxResults.status === 'fulfilled'
      ? activeBoxResults.value.map((r) => (r.status === 'fulfilled' ? r.value : null))
      : activeBoxTargets.map(() => null);
  const recentMisses = recentMissesRes.status === 'fulfilled' ? recentMissesRes.value : [];

  const boxByGameId = new Map<string, GameBoxscoreEvidence | null>();
  activeBoxTargets.forEach((g, idx) => boxByGameId.set(g.game_id, activeBoxes[idx]));

  const slateBlock =
    games.length > 0
      ? games
          .map((g) => {
            const isFocus = g.game_id === focusGameId;
            const box = boxByGameId.get(g.game_id) ?? null;
            if (isFocus || g.model_correct === false) {
              return `${isFocus ? '[FOCUSED GAME]\n' : ''}${formatGameContext(g, box)}`;
            }
            const base = [
              `Matchup: ${g.away.tricode} (${g.away.record}, L5 ${g.away.l5}) @ ${g.home.tricode} (${g.home.record}, L5 ${g.home.l5}) [${g.state.toUpperCase()} · ${g.status_text}]`,
              `Model: ${g.proj_winner} ${g.winner_prob}% (proj ${g.proj_away_score}-${g.proj_home_score}, margin ${g.proj_margin}) | Spread ${g.odds.spread ?? 'N/A'} | O/U ${g.odds.over_under ?? 'N/A'}${g.upset_tag ? ` | ${g.upset_tag}` : ''}`,
              `Factors: ${g.reasons.slice(0, 5).join(' ; ')}`,
            ];
            if (g.state === 'ended' && g.actual_winner) {
              base.push(`Final: ${g.away.tricode} ${g.away.score} - ${g.home.tricode} ${g.home.score} (Winner ${g.actual_winner}, Model ${g.model_correct ? 'HIT' : 'MISS'})`);
            }
            if (box) base.push(formatBoxscoreEvidence(box));
            return base.join('\n');
          })
          .join('\n\n---\n\n')
      : 'No games on the selected date.';

  const priorMissesBlock =
    recentMisses.length > 0
      ? recentMisses
          .map(({ graded, evidence }) => {
            const lines = [
              `[PRIOR MISS ${graded.date_pht}] ${graded.matchup} | Model Picked: ${graded.proj_winner} (${graded.winner_prob}%, proj ${graded.proj_away_score}-${graded.proj_home_score}) | Actual Final: ${graded.score} (Winner: ${graded.actual_winner})`,
              `Pre-game Model Reasons: ${graded.reasons.slice(0, 5).join(' ; ')}`,
              formatBoxscoreEvidence(evidence),
            ];
            return lines.join('\n');
          })
          .join('\n\n')
      : 'No recent model misses recorded in the past 5 days.';

  const transcript = history
    .slice(-8)
    .map((m) => `${m.role === 'user' ? 'User' : 'Analyst'}: ${m.text}`)
    .join('\n');

  const prompt = [
    `ACTIVE SLATE (${dateLabel}, ${games.length} games):`,
    slateBlock,
    `\nRECENT PRIOR-DAY MODEL MISSES (Past 5 Days with Boxscore Evidence):`,
    priorMissesBlock,
    transcript ? `\nCONVERSATION HISTORY:\n${transcript}` : '',
    `\nUSER QUESTION: ${question}`,
  ]
    .filter(Boolean)
    .join('\n');

  const response = await generateWithRetryAndFallback((model) =>
    ai.models.generateContent({
      model,
      contents: prompt,
      config: {
        systemInstruction:
          'You are the HoopsEdge Slate AI Analyst with full visibility across every game on the current slate AND recent prior-day model misses with complete ESPN boxscores. Answer questions about any game, compare picks across the slate, highlight upset vulnerabilities, and perform rigorous post-game autopsies explaining why high-probability picks lost (both on the current slate and in recent prior games) using exact numbers from quarters, FG%/3PT%/FT%, turnover points, rebounding/ORB, paint/fast-break/bench scoring, top performers, and boxscore DNPs. Be direct, structured, and strictly grounded in the provided data—never invent stats.',
      },
    })
  );

  return (response.text ?? 'Unable to generate slate analysis right now.').trim();
}

export async function generateLossAutopsyWithAI(params: {
  game?: GamePrediction;
  gradedGame?: GradedGame;
  recentMisses?: GradedGame[];
}): Promise<LossAutopsyResult | RecentMissesAutopsyResult> {
  const ai = getAiClient();

  if (params.recentMisses && params.recentMisses.length > 0) {
    const misses = params.recentMisses.filter((g) => g.correct === false).slice(0, 6);
    if (misses.length === 0) {
      throw new Error('No missed games found in this window to analyze.');
    }
    const missesKey = misses.map((g) => g.game_id).sort().join('|');
    const cachedRecent = RECENT_MISSES_CACHE.get(missesKey);
    if (cachedRecent && Date.now() - cachedRecent.time < 10 * 60_000) {
      return cachedRecent.data;
    }

    return singleFlightAi(`recent_misses_ai:${missesKey}`, async () => {
      const boxResults = await Promise.allSettled(misses.map((g) => fetchGameBoxscoreEvidence(g.game_id, true)));
      const boxes = boxResults.map((r) => (r.status === 'fulfilled' ? r.value : null));
      const context = misses
        .map((g, i) =>
          [
            `[${i + 1}] ${g.date_pht} · ${g.matchup} | Model Picked: ${g.proj_winner} (${g.winner_prob}%, proj ${g.proj_away_score}-${g.proj_home_score}) | Actual: ${g.score} (Winner ${g.actual_winner})`,
            `Pre-game Factors: ${g.reasons?.slice(0, 5).join(' ; ') || 'N/A'}`,
            formatBoxscoreEvidence(boxes[i]),
          ].join('\n')
        )
        .join('\n\n');

      const response = await generateWithRetryAndFallback((model) =>
        ai.models.generateContent({
          model,
          contents: `Analyze these recent missed NBA model predictions and identify the recurring causes behind the upsets:\n\n${context}`,
          config: {
            systemInstruction:
              'You are the HoopsEdge Quantitative Model Auditor. Review recent missed predictions alongside full boxscore evidence and extract concrete recurring patterns (e.g., extreme 3PT shooting variance, late non-projected injury DNPs, turnover collapses, bench disparity, or over-reliance on season Net Rating). Cite real teams, probabilities, and boxscore figures from the prompt.',
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                summary: {
                  type: Type.STRING,
                  description: '2-3 crisp sentences summarizing why these recent model picks missed overall.',
                },
                patterns: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      pattern: { type: Type.STRING, description: 'Short pattern title (e.g. Opponent 3PT Shooting Outlier)' },
                      examples: { type: Type.STRING, description: 'Specific games & stats demonstrating this pattern' },
                      takeaway: { type: Type.STRING, description: 'Actionable handicapping / model calibration takeaway' },
                    },
                    required: ['pattern', 'examples', 'takeaway'],
                  },
                },
              },
              required: ['summary', 'patterns'],
            },
          },
        })
      );

      const parsed = safeParseModelJson<RecentMissesAutopsyResult>(response.text);
      const result: RecentMissesAutopsyResult = {
        summary: String(parsed.summary || 'Recent model misses analyzed.'),
        patterns: Array.isArray(parsed.patterns) ? parsed.patterns.slice(0, 5) : [],
      };
      RECENT_MISSES_CACHE.set(missesKey, { time: Date.now(), data: result });
      return result;
    });
  }

  const targetId = params.game?.game_id ?? params.gradedGame?.game_id;
  if (!targetId) {
    throw new Error('A valid game_id is required for loss autopsy.');
  }
  const cachedAutopsy = AUTOPSY_CACHE.get(targetId);
  if (cachedAutopsy) {
    return cachedAutopsy;
  }

  return singleFlightAi(`autopsy:${targetId}`, async () => {
    const evidence = await fetchGameBoxscoreEvidence(targetId, true);
    let context = '';
    if (params.game) {
      context = formatGameContext(params.game, evidence);
    } else if (params.gradedGame) {
      const gg = params.gradedGame;
      context = [
        `Date (PHT): ${gg.date_pht} | Matchup: ${gg.matchup}`,
        `Pre-game Model Pick: ${gg.proj_winner} (${gg.winner_prob}% win prob, proj ${gg.proj_away_score}-${gg.proj_home_score}, margin ${gg.proj_margin})`,
        `Actual Final Score: ${gg.score} (Actual Winner: ${gg.actual_winner} · Model MISS)`,
        `Pre-game Factors:\n${(gg.reasons ?? []).map((r) => `- ${r}`).join('\n')}`,
        formatBoxscoreEvidence(evidence),
      ].join('\n');
    }

    const response = await generateWithRetryAndFallback((model) =>
      ai.models.generateContent({
        model,
        contents: `Perform a quantitative post-game autopsy explaining why the favored model pick lost this game:\n\n${context}`,
        config: {
          systemInstruction:
            'You are the HoopsEdge Post-Game Quantitative Auditor. Explain clearly and concisely why the projected favorite lost based on actual boxscore swings versus pre-game assumptions. Never invent stats not present in the context.',
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              headline: {
                type: Type.STRING,
                description: 'One sharp sentence summarizing the upset.',
              },
              primaryCause: {
                type: Type.STRING,
                description: '1-2 sentences pinpointing the main basketball reason the favorite lost.',
              },
              boxscoreSwing: {
                type: Type.STRING,
                description: 'Concrete boxscore numbers (quarters, 3PT%, turnovers/TOV pts, ORB, paint, bench, top scorer, or DNPs) that flipped the game.',
              },
              modelBlindSpot: {
                type: Type.STRING,
                description: '1 sentence explaining what the pre-game quant model underweighted or could not foresee.',
              },
            },
            required: ['headline', 'primaryCause', 'boxscoreSwing', 'modelBlindSpot'],
          },
        },
      })
    );

    const parsed = safeParseModelJson<LossAutopsyResult>(response.text);
    const result: LossAutopsyResult = {
      headline: String(parsed.headline || 'Loss autopsy complete.'),
      primaryCause: String(parsed.primaryCause || ''),
      boxscoreSwing: String(parsed.boxscoreSwing || ''),
      modelBlindSpot: String(parsed.modelBlindSpot || ''),
    };
    AUTOPSY_CACHE.set(targetId, result);
    if (AUTOPSY_CACHE.size > 150) {
      const oldest = AUTOPSY_CACHE.keys().next().value;
      if (oldest) AUTOPSY_CACHE.delete(oldest);
    }
    return result;
  });
}
