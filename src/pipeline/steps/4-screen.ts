import { chatJSON, aiAvailable } from '../../services/ai.service';
import { getPapers, updatePapersBulk, PaperRow } from './helpers';
import { normalize, truncate } from '../../utils/text';
import { StepDef, KeywordSet } from '../types';

/**
 * Step 4 — Screen papers.
 * Every unique paper gets a deterministic relevance score (weighted keyword /
 * synonym coverage of title + abstract), then the top candidates are ranked by
 * an AI screen that returns include/exclude decisions with reasons. Falls back
 * to the heuristic ranking when AI is off or fails.
 */

interface ScreenDecision {
  id: number;
  decision: 'include' | 'exclude';
  reason: string;
  score: number;
}

const coverage = (text: string, terms: { term: string; weight: number }[]): number => {
  if (!text || terms.length === 0) return 0;
  const hay = ` ${normalize(text)} `;
  let hit = 0;
  let total = 0;
  for (const { term, weight } of terms) {
    total += weight;
    const phrase = ` ${normalize(term)} `;
    if (hay.includes(phrase) || hay.includes(phrase.trim())) hit += weight;
  }
  return total ? hit / total : 0;
};

export const heuristicScore = (paper: PaperRow, kw: KeywordSet): number => {
  const terms = [
    ...kw.keywords.map(t => ({ term: t, weight: 1 })),
    ...kw.synonyms.map(t => ({ term: t, weight: 0.6 })),
  ];
  const titleCov = coverage(paper.title, terms);
  const abstractCov = coverage(paper.abstract, terms);
  const venueCov = coverage(paper.venue || '', terms);
  const score = titleCov * 0.6 + abstractCov * 0.35 + venueCov * 0.05;
  return Math.round(score * 1000) / 1000;
};

const screenBatchWithAI = async (
  papers: PaperRow[],
  question: string,
  kw: KeywordSet
): Promise<ScreenDecision[] | null> => {
  const system =
    'You are a systematic-review screener. Decide whether papers meet the review criteria. ' +
    'Respond with a single JSON object only.';
  const user = `Research question: "${question}"

Inclusion criteria:
${kw.inclusionCriteria.map(c => `- ${c}`).join('\n') || '- Directly relevant to the research question'}

Exclusion criteria:
${kw.exclusionCriteria.map(c => `- ${c}`).join('\n') || '- Not related to the research question'}

Screen these papers (use each paper's numeric "id" exactly as given):
${papers
  .map(
    p =>
      `id: ${p.id}\ntitle: ${p.title}\nauthors: ${p.authors}\nyear: ${p.year ?? 'n/a'}\nabstract: ${truncate(p.abstract || '(no abstract — judge from title)', 700)}`
  )
  .join('\n\n---\n\n')}

Respond with JSON:
{ "decisions": [ { "id": <number>, "decision": "include"|"exclude", "score": <0..1>, "reason": "<one short sentence>" } ] }
Screen strictly: include only papers genuinely answering the research question.`;

  const res = await chatJSON<{ decisions?: ScreenDecision[] }>(system, user, {
    maxTokens: 2000,
    temperature: 0,
  });
  if (!res || !Array.isArray(res.decisions)) return null;
  return res.decisions
    .filter(d => d && typeof d.id === 'number')
    .map(d => ({
      id: d.id,
      decision: d.decision === 'include' ? 'include' : 'exclude',
      reason: String(d.reason || '').slice(0, 300),
      score: typeof d.score === 'number' ? Math.max(0, Math.min(1, d.score)) : 0.5,
    }));
};

export const screenStep: StepDef = {
  no: 4,
  id: 'screen',
  name: 'Screen papers',
  description: 'Rank relevance and record inclusion or exclusion reasons.',
  async run(ctx) {
    const kw: KeywordSet = ctx.state.keywordSet;
    const candidates = getPapers(ctx.reviewId).filter(p => !p.duplicate_of);

    // 1) deterministic relevance score for every candidate
    const scored = candidates
      .map(p => ({ paper: p, score: heuristicScore(p, kw) }))
      .sort((a, b) => b.score - a.score || b.paper.id - a.paper.id);

    const maxInclude = ctx.config.maxInclude;
    const aiBudget = Math.min(scored.length, Math.max(maxInclude * 3, 40));
    const toScreen = scored.slice(0, aiBudget);

    const decisions = new Map<number, ScreenDecision>();
    let aiUsed = false;
    let aiError: string | undefined;

    if (ctx.config.useAI && aiAvailable() && toScreen.length > 0) {
      const batchSize = 8;
      const batches: PaperRow[][] = [];
      for (let i = 0; i < toScreen.length; i += batchSize) {
        batches.push(toScreen.slice(i, i + batchSize).map(s => s.paper));
      }
      ctx.log(`AI screening ${toScreen.length} candidates in ${batches.length} batches…`);

      const results = await Promise.all(
        batches.map(b => screenBatchWithAI(b, ctx.question, kw).catch(() => null))
      );
      for (const batch of results) {
        if (!batch) continue;
        aiUsed = true;
        for (const d of batch) decisions.set(d.id, d);
      }
      if (!aiUsed) aiError = 'AI screening unavailable; used heuristic ranking';
    }

    // 2) assemble decisions
    const patches: { id: number; patch: Record<string, any> }[] = [];
    let included = 0;
    let excluded = 0;
    const heuristicCutoff = 0.12;

    for (const { paper, score } of scored) {
      const ai = decisions.get(paper.id);
      let decision: 'include' | 'exclude';
      let reason: string;
      let finalScore = score;

      if (ai) {
        decision = ai.decision;
        reason = ai.reason || (decision === 'include' ? 'AI: relevant to the research question' : 'AI: not relevant');
        finalScore = ai.score;
      } else {
        decision = score >= heuristicCutoff ? 'include' : 'exclude';
        reason =
          decision === 'include'
            ? `Heuristic: keyword coverage ${score.toFixed(2)} ≥ ${heuristicCutoff}`
            : `Heuristic: keyword coverage ${score.toFixed(2)} < ${heuristicCutoff}`;
      }

      if (decision === 'include' && included >= maxInclude) {
        decision = 'exclude';
        reason = `Excluded after reaching the max inclusion limit (${maxInclude})`;
      }

      if (decision === 'include') included++;
      else excluded++;

      patches.push({
        id: paper.id,
        patch: {
          decision,
          reason,
          relevance_score: finalScore,
        },
      });
    }

    updatePapersBulk(patches);

    const includedPapers = scored
      .slice(0, maxInclude)
      .filter(s => patches.find(p => p.id === s.paper.id)?.patch.decision === 'include');

    ctx.log(`Screening complete: ${included} included, ${excluded} excluded`);

    return {
      summary: `${included} included / ${excluded} excluded of ${scored.length} unique papers (${aiUsed ? 'AI screen' : 'heuristic screen'})`,
      detail: {
        candidates: scored.length,
        included,
        excluded,
        screeningMethod: aiUsed ? 'llm' : 'heuristic',
        aiError,
        maxInclude,
        topExcluded: scored
          .map(s => s.paper)
          .filter(p => patches.find(x => x.id === p.id)?.patch.decision === 'exclude')
          .slice(0, 15)
          .map(p => ({ id: p.id, title: p.title, reason: patches.find(x => x.id === p.id)?.patch.reason })),
      },
    };
  },
};
