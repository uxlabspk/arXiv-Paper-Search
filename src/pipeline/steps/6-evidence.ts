import { chatJSON, aiAvailable } from '../../services/ai.service';
import { getPapers, updatePapersBulk, PaperRow } from './helpers';
import { readFulltext } from './5-fulltext';
import { truncate, cleanExtractedText } from '../../utils/text';
import { StepDef } from '../types';

/**
 * Step 6 — Extract research evidence.
 * For every included paper, extract methodology, datasets, results,
 * contributions, limitations and verbatim key quotes. Full text is preferred;
 * the abstract is used when no legal full text was available. Falls back to a
 * deterministic abstract-based extraction when AI is off.
 */

export interface Evidence {
  methodology: string;
  dataset: string;
  results: string[];
  contributions: string[];
  limitations: string[];
  keyQuotes: string[];
  summary: string;
  source: 'fulltext' | 'abstract' | 'heuristic';
}

const MAX_CONTEXT_CHARS = 16000;

const heuristicEvidence = (p: PaperRow, text: string): Evidence => {
  const base = cleanExtractedText(text || p.abstract);
  const sentences = base
    .split(/(?<=[.!?])\s+/)
    .map(s => s.trim())
    .filter(s => s.length > 40);
  return {
    methodology: sentences.find(s => /method|approach|we propose|we present|framework|experiment/i.test(s)) || 'Not identified (AI extraction disabled).',
    dataset: sentences.find(s => /dataset|corpus|benchmark|data set|we use/i.test(s)) || 'Not identified (AI extraction disabled).',
    results: sentences.filter(s => /outperform|accuracy|result|improve|state-of-the-art|we find/i.test(s)).slice(0, 3),
    contributions: sentences.filter(s => /contribut|novel|first|we introduce|propose/i.test(s)).slice(0, 3),
    limitations: sentences.filter(s => /limitation|future work|however|remain|fail/i.test(s)).slice(0, 3),
    keyQuotes: [],
    summary: truncate(base, 600),
    source: 'heuristic',
  };
};

const llmEvidence = async (p: PaperRow, text: string, source: 'fulltext' | 'abstract'): Promise<Evidence | null> => {
  const system =
    'You are a systematic-review data extractor. Extract evidence faithfully from the supplied paper text. ' +
    'Never invent details; use "Not reported" where the text is silent. Respond with a single JSON object only.';
  const user = `Extract research evidence from this paper.

TITLE: ${p.title}
AUTHORS: ${p.authors || 'n/a'}
YEAR: ${p.year ?? 'n/a'}   VENUE: ${p.venue ?? 'n/a'}

TEXT (${source}):
"""
${truncate(text, MAX_CONTEXT_CHARS)}
"""

Respond with JSON:
{
  "methodology": "1-3 sentences describing the research design / methods",
  "dataset": "datasets, corpora or participants used, or 'Not reported'",
  "results": ["3-6 key quantitative or qualitative findings"],
  "contributions": ["2-5 stated contributions or novel aspects"],
  "limitations": ["2-5 limitations, caveats or future-work items"],
  "keyQuotes": ["up to 4 short verbatim quotes (max 30 words each) that best support the results"],
  "summary": "a 3-4 sentence objective summary of what the paper did and found"
}`;

  const res = await chatJSON<Partial<Evidence>>(system, user, { maxTokens: 2200, temperature: 0.1 });
  if (!res) return null;

  const str = (v: any, fb = ''): string => (typeof v === 'string' && v.trim() ? v.trim() : fb);
  const arr = (v: any): string[] => (Array.isArray(v) ? v.map(x => String(x).trim()).filter(Boolean) : []);

  return {
    methodology: str(res.methodology, 'Not reported'),
    dataset: str(res.dataset, 'Not reported'),
    results: arr(res.results),
    contributions: arr(res.contributions),
    limitations: arr(res.limitations),
    keyQuotes: arr(res.keyQuotes).slice(0, 4),
    summary: str(res.summary, truncate(text, 400)),
    source,
  };
};

export const evidenceStep: StepDef = {
  no: 6,
  id: 'evidence',
  name: 'Extract research evidence',
  description: 'Identify methodology, datasets, results, contributions and limitations.',
  async run(ctx) {
    const included = getPapers(ctx.reviewId, 'include');
    if (included.length === 0) {
      return { summary: 'No included papers to extract evidence from', detail: { extracted: 0 } };
    }

    const patches: { id: number; patch: Record<string, any> }[] = [];
    let llmCount = 0;
    let heuristicCount = 0;
    let abstractOnly = 0;

    const detailPapers: { id: number; title: string; source: string; results: number; limitations: number }[] = [];

    for (const p of included) {
      const full = readFulltext(p);
      const text = full || p.abstract;
      const source: 'fulltext' | 'abstract' = full ? 'fulltext' : 'abstract';
      if (!full) abstractOnly++;

      let ev: Evidence | null = null;
      if (ctx.config.useAI && aiAvailable() && text) {
        ev = await llmEvidence(p, text, source).catch(() => null);
      }
      if (ev) llmCount++;
      else {
        ev = heuristicEvidence(p, text);
        heuristicCount++;
      }

      patches.push({ id: p.id, patch: { evidence: JSON.stringify(ev) } });
      detailPapers.push({
        id: p.id,
        title: p.title,
        source: ev.source,
        results: ev.results.length,
        limitations: ev.limitations.length,
      });
      ctx.log(`Evidence: ${truncate(p.title, 60)} — ${ev.results.length} results, ${ev.limitations.length} limitations (${ev.source})`);
    }

    updatePapersBulk(patches);

    return {
      summary:
        `Evidence extracted from ${included.length} papers ` +
        `(${llmCount} via AI, ${heuristicCount} heuristic; ${abstractOnly} abstract-only)`,
      detail: {
        papers: detailPapers,
        llmExtracted: llmCount,
        heuristicExtracted: heuristicCount,
        abstractOnly,
      },
    };
  },
};
