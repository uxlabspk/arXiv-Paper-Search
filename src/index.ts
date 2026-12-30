import dotenv from 'dotenv';
dotenv.config();

import express from 'express';
import path from 'path';
import { searchArxiv, SortCriterion, AIFilterResult } from './services/arxiv.service';
import { isAIEnabled, aiStatus, warmupAI } from './services/ai.service';
import { marked } from 'marked';

import { fileURLToPath } from 'url';
import { dirname } from 'path';

import {
  getReview,
  listReviews,
  getSteps,
  getPapers,
  getSynthesis,
} from './db/database';
import { startReview, isRunning } from './pipeline/runner';
import { reviewBus } from './pipeline/events';
import { enabledSources } from './sources';
import { STEP_DEFS, DEFAULT_CONFIG } from './pipeline/types';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

// Resolve the AI provider chain (probes Ollama / llama.cpp if nothing else is
// configured) and report what is active.
await warmupAI();
const AI_STATUS = aiStatus();
if (AI_STATUS.enabled) {
  console.log(
    `AI stages ENABLED: ${AI_STATUS.providers.map(p => `${p.label} (${p.model})`).join(' → ')}`
  );
} else {
  console.log('AI stages DISABLED — deterministic fallbacks will be used');
}
console.log(`Discovery sources enabled: ${enabledSources().map(s => s.label).join(', ') || 'none'}`);
if (!process.env.CONTACT_EMAIL && !process.env.UNPAYWALL_EMAIL) {
  console.warn(
    '⚠ CONTACT_EMAIL not set — Crossref polite-pool and Unpaywall OA-PDF lookup are disabled. ' +
    'Add CONTACT_EMAIL=you@example.org to .env to improve full-text retrieval.'
  );
}

app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '../views'));
app.use(express.static(path.join(__dirname, '../public')));
app.use(express.urlencoded({ extended: true }));
app.use(express.json());

/* --------------------------- Existing search --------------------------- */

app.get('/', (req, res) => {
  res.render('landing', {
    query: '',
    maxResults: 20,
    sortBy: SortCriterion.SubmittedDate,
    viewMode: 'Cards',
    error: null,
    aiEnabled: isAIEnabled(),
    hasReviews: listReviews().length > 0,
  });
});

app.get('/search', async (req, res) => {
  const query = req.query.query as string;
  const maxResults = parseInt(req.query.max_results as string) || 20;
  const sortBy = (req.query.sort_by as string) as SortCriterion || SortCriterion.SubmittedDate;
  const viewMode = (req.query.view_as as string) || 'Cards';
  const useAIFilter = req.query.ai_filter !== 'false' && req.query.ai_filter !== '0';

  if (!query || query.trim() === '') {
    return res.render('landing', {
      query: '',
      maxResults,
      sortBy,
      viewMode,
      error: 'Please enter a search query',
      aiEnabled: isAIEnabled(),
      hasReviews: listReviews().length > 0,
    });
  }

  try {
    const result: AIFilterResult = await searchArxiv(query, maxResults, sortBy, useAIFilter);

    res.render('index', {
      papers: result.papers,
      query: result.query,
      maxResults,
      sortBy,
      viewMode,
      error: null,
      aiEnabled: result.aiEnabled,
      aiStats: {
        approvedCount: result.approvedCount,
        rejectedCount: result.rejectedCount,
        totalFiltered: result.rejectedCount > 0 ? result.approvedCount + result.rejectedCount : 0,
      },
      aiResults: result.aiResults
    });
  } catch (error) {
    res.render('index', {
      papers: [],
      query,
      maxResults,
      sortBy,
      viewMode,
      error: 'Error searching arXiv. Please try again.',
      aiEnabled: isAIEnabled(),
      aiStats: null
    });
  }
});

/* ------------------------ Systematic review ------------------------ */

const parseDetail = (raw: string): any => {
  try {
    return JSON.parse(raw || '{}');
  } catch {
    return {};
  }
};

/** New review form + review list. */
app.get('/review', (req, res) => {
  const reviews = listReviews().map(r => ({
    ...r,
    configObj: parseDetail(r.config),
    steps: getSteps(r.id),
  }));
  res.render('review-new', {
    reviews,
    sources: enabledSources().map(s => ({ id: s.id, label: s.label })),
    defaults: DEFAULT_CONFIG,
    aiEnabled: isAIEnabled(),
    aiProviders: AI_STATUS.providers,
    error: null,
  });
});

/** Create a review and start the pipeline in the background. */
app.post('/review/new', async (req, res) => {
  const question = String(req.body.question || '').trim();
  const maxInclude = Math.max(1, Math.min(200, parseInt(req.body.max_include) || DEFAULT_CONFIG.maxInclude));
  const maxPerSource = Math.max(5, Math.min(100, parseInt(req.body.max_per_source) || DEFAULT_CONFIG.maxPerSource));
  const useAI = req.body.use_ai === 'on' || req.body.use_ai === 'true';
  const extractFullText = req.body.extract_fulltext !== 'false';
  const sources = Array.isArray(req.body.sources) ? (req.body.sources as string[]) : [];

  if (!question || question.length < 10) {
    const reviews = listReviews().map(r => ({ ...r, configObj: parseDetail(r.config), steps: getSteps(r.id) }));
    return res.render('review-new', {
      reviews,
      sources: enabledSources().map(s => ({ id: s.id, label: s.label })),
      defaults: DEFAULT_CONFIG,
      aiEnabled: isAIEnabled(),
      aiProviders: AI_STATUS.providers,
      error: 'Please enter a research question of at least 10 characters.',
    });
  }

  // Fire-and-forget inside startReview — the browser follows progress over SSE.
  const id = await startReview({
    question,
    config: { maxInclude, maxPerSource, useAI, extractFullText, sources },
  });
  res.redirect(`/review/${id}`);
});

/** Review detail page (progress + all stage outputs). */
app.get('/review/:id', async (req, res) => {
  const id = req.params.id as string;
  const review = getReview(id);
  if (!review) return res.status(404).render('404', { error: 'Review not found' });

  const steps = getSteps(id).map(s => ({ ...s, detailObj: parseDetail(s.detail) }));
  const allPapers = getPapers(id);
  const included = allPapers.filter(p => p.decision === 'include');
  const excluded = allPapers.filter(p => p.decision === 'exclude' && !p.duplicate_of);
  const duplicates = allPapers.filter(p => p.duplicate_of);

  const withEvidence = included.map(p => {
    let evidence: any = null;
    try {
      evidence = p.evidence ? JSON.parse(p.evidence) : null;
    } catch { evidence = null; }
    return { ...p, evidence };
  });

  let reportHtml = '';
  if (review.report_md) {
    try {
      reportHtml = await marked.parse(review.report_md);
    } catch {
      reportHtml = '<p>Report could not be rendered.</p>';
    }
  }

  const synthesis = getSynthesis(id);

  res.render('review', {
    review: { ...review, configObj: parseDetail(review.config) },
    steps,
    stepDefs: STEP_DEFS,
    papers: withEvidence,
    excluded: excluded.slice(0, 50),
    duplicateCount: duplicates.length,
    totalCount: allPapers.length,
    synthesis,
    reportHtml,
    reportMd: review.report_md || '',
    running: isRunning(id) || review.status === 'running' || review.status === 'pending',
    aiEnabled: isAIEnabled(),
  });
});

/** Live progress over Server-Sent Events. */
app.get('/api/review/:id/events', (req, res) => {
  const id = req.params.id as string;
  const review = getReview(id);
  if (!review) return res.status(404).end();

  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const send = (payload: unknown) => {
    try {
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    } catch {
      /* client gone */
    }
  };

  // Initial snapshot so a reload restores the full picture
  send({
    type: 'snapshot',
    status: isRunning(id) ? 'running' : review.status,
    steps: getSteps(id),
  });

  const onEvent = (event: any) => send(event);
  reviewBus.on(id, onEvent);

  const keepAlive = setInterval(() => res.write(': ping\n\n'), 15000);

  const cleanup = () => {
    clearInterval(keepAlive);
    reviewBus.off(id, onEvent);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
});

/** Machine-readable state (used by polling fallback). */
app.get('/api/review/:id/state', (req, res) => {
  const id = req.params.id as string;
  const review = getReview(id);
  if (!review) return res.status(404).json({ error: 'not found' });
  res.json({
    id: review.id,
    status: isRunning(id) ? 'running' : review.status,
    steps: getSteps(id),
    reportReady: !!review.report_md,
  });
});

app.listen(PORT, () => {
  console.log(`Server is running at http://localhost:${PORT}`);
  console.log(`Systematic review pipeline: http://localhost:${PORT}/review`);
});
