import 'dotenv/config';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import {
  analyzePlayerProp,
  fetchInjuries,
  getAccuracyReport,
  getNewsWithSchedule,
  getPlayersList,
  getTodayGames,
  searchPlayers,
} from './server/nbaEngine.ts';
import {
  analyzeAllGamesWithAI,
  askGameFollowUp,
  chatAcrossSlateWithAI,
  generateGameAIPrediction,
  generateLossAutopsyWithAI,
  generateSlateDigestWithAI,
} from './server/aiAnalyst.ts';
import type { AIChatMessage, GamePrediction, GradedGame } from './src/types/nba.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json({ limit: '5mb' }));
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (err && req.path.startsWith('/api/')) {
      const status = typeof err.status === 'number' ? err.status : 400;
      return res.status(status).json({ error: String(err.message || 'Invalid JSON request payload.') });
    }
    return next(err);
  });

  app.get('/api/today-games', async (req, res) => {
    try {
      const dateParam = typeof req.query.date === 'string' ? req.query.date.trim() : '';
      if (dateParam && !/^\d{4}-\d{2}-\d{2}$/.test(dateParam)) {
        return res.status(400).json({ error: 'Invalid date format. Use YYYY-MM-DD.', games: [] });
      }
      const data = await getTodayGames(dateParam || undefined);
      res.json(data);
    } catch (e: any) {
      res.status(500).json({ error: String(e?.message ?? e), games: [] });
    }
  });

  app.get('/api/injuries', async (_req, res) => {
    try {
      const data = await fetchInjuries();
      res.json(data);
    } catch (e: any) {
      res.status(500).json({ error: String(e?.message ?? e), injuries: [], official_meta: {} });
    }
  });

  app.get('/api/news', async (_req, res) => {
    try {
      const data = await getNewsWithSchedule();
      res.json(data);
    } catch (e: any) {
      res.status(500).json({ error: String(e?.message ?? e), articles: [], transactions: [] });
    }
  });

  app.get('/api/accuracy', async (req, res) => {
    try {
      const daysRaw = Number(req.query.days ?? 5);
      const days = Number.isFinite(daysRaw) ? Math.max(1, Math.min(14, Math.round(daysRaw))) : 5;
      const data = await getAccuracyReport(days);
      res.json(data);
    } catch (e: any) {
      res.status(500).json({ error: String(e?.message ?? e) });
    }
  });

  app.get('/api/players/list', async (_req, res) => {
    try {
      const data = await getPlayersList();
      res.json(data);
    } catch (e: any) {
      res.status(500).json({ error: String(e?.message ?? e), players: [], teams: [] });
    }
  });

  app.get('/api/players/search', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const players = await searchPlayers(q);
      res.json({ players });
    } catch (e: any) {
      res.status(500).json({ error: String(e?.message ?? e), players: [] });
    }
  });

  app.post('/api/player-analysis', async (req, res) => {
    try {
      const result = await analyzePlayerProp(req.body ?? {});
      res.json(result);
    } catch (e: any) {
      const msg = String(e?.message ?? e);
      const status = msg.includes('No active NBA player') || msg.includes('No games played') ? 404 : 400;
      res.status(status).json({ error: msg });
    }
  });

  function extractAiError(e: any): { status: number; message: string } {
    const raw = String(e?.message ?? e);
    if (raw.includes('GEMINI_API_KEY')) {
      return { status: 503, message: raw };
    }
    if (raw.includes('429') || raw.includes('RESOURCE_EXHAUSTED') || raw.includes('quota')) {
      return {
        status: 429,
        message: 'Daily Gemini free-tier request limit reached for today. Retry later or upgrade your Gemini API quota.',
      };
    }
    if (raw.includes('503') || raw.includes('UNAVAILABLE') || raw.includes('high demand')) {
      return {
        status: 503,
        message: 'The AI analyst is temporarily busy due to high demand. Please retry in a few seconds.',
      };
    }
    return { status: 500, message: raw };
  }

  app.post('/api/ai/predict-game', async (req, res) => {
    try {
      const { game, question, history } = req.body as {
        game?: GamePrediction;
        question?: string;
        history?: AIChatMessage[];
      };
      if (!game || !game.game_id) {
        return res.status(400).json({ error: 'Valid game payload is required.' });
      }
      if (question && question.trim().length > 0) {
        const answer = await askGameFollowUp(game, question.trim(), history ?? []);
        return res.json({ answer });
      }
      const prediction = await generateGameAIPrediction(game);
      return res.json({ prediction });
    } catch (e: any) {
      const err = extractAiError(e);
      return res.status(err.status).json({ error: err.message });
    }
  });

  app.post('/api/ai/predict-slate', async (req, res) => {
    try {
      const { games, dateLabel } = req.body as { games?: GamePrediction[]; dateLabel?: string };
      if (!Array.isArray(games) || games.length === 0) {
        return res.status(400).json({ error: 'No games provided for slate analysis.' });
      }
      const digest = await generateSlateDigestWithAI(games, dateLabel || 'Current Slate');
      return res.json({ digest });
    } catch (e: any) {
      const err = extractAiError(e);
      return res.status(err.status).json({ error: err.message });
    }
  });

  app.post('/api/ai/analyze-all-games', async (req, res) => {
    try {
      const { games, dateLabel } = req.body as { games?: GamePrediction[]; dateLabel?: string };
      if (!Array.isArray(games) || games.length === 0) {
        return res.status(400).json({ error: 'No games provided for full-slate AI analysis.' });
      }
      const analysis = await analyzeAllGamesWithAI(games, dateLabel || 'Current Slate');
      return res.json({ analysis });
    } catch (e: any) {
      const err = extractAiError(e);
      return res.status(err.status).json({ error: err.message });
    }
  });

  app.post('/api/ai/slate-chat', async (req, res) => {
    try {
      const { games, dateLabel, question, history, focusGameId } = req.body as {
        games?: GamePrediction[];
        dateLabel?: string;
        question?: string;
        history?: AIChatMessage[];
        focusGameId?: string | null;
      };
      if (!question || question.trim().length === 0) {
        return res.status(400).json({ error: 'A question is required for Slate AI Analyst.' });
      }
      const answer = await chatAcrossSlateWithAI({
        games: Array.isArray(games) ? games : [],
        dateLabel: dateLabel || 'Current Slate',
        question: question.trim(),
        history: Array.isArray(history) ? history : [],
        focusGameId: focusGameId ?? null,
      });
      return res.json({ answer });
    } catch (e: any) {
      const err = extractAiError(e);
      return res.status(err.status).json({ error: err.message });
    }
  });

  app.post('/api/ai/loss-autopsy', async (req, res) => {
    try {
      const { game, gradedGame, recentMisses } = req.body as {
        game?: GamePrediction;
        gradedGame?: GradedGame;
        recentMisses?: GradedGame[];
      };
      if (!game?.game_id && !gradedGame?.game_id && (!Array.isArray(recentMisses) || recentMisses.length === 0)) {
        return res.status(400).json({ error: 'Provide a game, gradedGame, or recentMisses array for autopsy.' });
      }
      const result = await generateLossAutopsyWithAI({ game, gradedGame, recentMisses });
      return res.json(
        recentMisses && recentMisses.length > 0 ? { recentSummary: result } : { autopsy: result }
      );
    } catch (e: any) {
      const err = extractAiError(e);
      return res.status(err.status).json({ error: err.message });
    }
  });

  app.all('/api/*', (_req, res) => {
    res.status(404).json({ error: 'API endpoint not found.' });
  });

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`HoopsEdge server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
