import { chatJSON, aiAvailable } from '../../services/ai.service';
import { normalize, tokens } from '../../utils/text';
import { StepDef, KeywordSet } from '../types';

/**
 * Step 1 — Understand the research question.
 * Expand the question into keywords, synonyms, boolean search queries and
 * (when AI is on) inclusion/exclusion criteria. Falls back to a deterministic
 * keyword extractor when the LLM is unavailable.
 */

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'of', 'in', 'on', 'for', 'to', 'with', 'by',
  'from', 'as', 'at', 'is', 'are', 'was', 'were', 'be', 'been', 'this', 'that', 'it',
  'its', 'we', 'our', 'you', 'your', 'do', 'does', 'did', 'can', 'could', 'should',
  'would', 'may', 'might', 'will', 'shall', 'have', 'has', 'had', 'not', 'no', 'than',
  'too', 'very', 'into', 'over', 'under', 'about', 'via', 'using', 'use', 'used',
  'based', 'such', 'also', 'how', 'what', 'which', 'who', 'when', 'where', 'why',
  'between', 'both', 'each', 'any', 'all', 'some', 'most', 'other', 'i', 'he', 'she',
  'they', 'them', 'their', 'his', 'her', 'his', 'up', 'out', 'so', 'if',
]);

export const heuristicKeywords = (question: string): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of normalize(question).split(' ')) {
    if (t.length < 3 || STOPWORDS.has(t) || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
};

/** Single content words from the question, in order, stopwords removed. */
const contentWords = (question: string): string[] => {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of normalize(question).split(' ')) {
    if (t.length < 3 || STOPWORDS.has(t) || seen.has(t)) continue;
    seen.add(t);
    out.push(t);
  }
  return out;
};

/** Content words plus short noun-ish bigrams from the raw question. */
const heuristicKeywordsWithPhrases = (question: string): string[] => {
  const words = question
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter(Boolean);

  const phrases: string[] = [];
  for (let i = 0; i < words.length - 1; i++) {
    const a = words[i];
    const b = words[i + 1];
    if (STOPWORDS.has(a) || STOPWORDS.has(b) || a.length < 3 || b.length < 3) continue;
    phrases.push(`${a} ${b}`);
  }

  const singles = contentWords(question);
  return [...new Set([...phrases.slice(0, 4), ...singles])].filter(Boolean);
};

const heuristicSet = (question: string): KeywordSet => {
  const keywords = heuristicKeywordsWithPhrases(question);
  const singles = contentWords(question);

  const queries = [
    // Most search engines treat spaced terms as implicit AND + relevance ranking
    singles.slice(0, 6).join(' '),
    // Boolean form for engines that understand it (Crossref, PubMed, Europe PMC)
    singles.length >= 6
      ? `(${singles.slice(0, 4).join(' OR ')}) AND (${slices(singles, 4, 8).join(' OR ')})`
      : singles.slice(0, 8).join(' AND '),
    singles.slice(0, 10).join(' OR '),
  ].filter(q => q.trim().length > 3 && /\w/.test(q));

  return {
    keywords,
    synonyms: [],
    queries: [...new Set(queries)],
    inclusionCriteria: ['Studies directly addressing the research question'],
    exclusionCriteria: ['Studies outside the topic domain'],
    method: 'heuristic',
  };
};

const slices = (arr: string[], from: number, to: number): string[] => arr.slice(from, to);

const llmSet = async (question: string): Promise<KeywordSet | null> => {
  const system =
    'You are an academic search strategist preparing a systematic literature review. ' +
    'Always respond with a single JSON object and nothing else.';
  const user = `Research question:
"${question}"

Produce a search strategy as JSON with exactly these keys:
{
  "keywords": ["8-15 important keywords and key phrases from the question"],
  "synonyms": ["10-20 synonyms, abbreviations, alternative spellings and related terms a paper might use instead of the keywords"],
  "queries": ["5-8 ready-to-run academic search queries. Mix simple keyword queries with boolean queries using AND/OR and quoted phrases. Keep each query under 120 characters."],
  "inclusion_criteria": ["4-6 concrete inclusion criteria for screening"],
  "exclusion_criteria": ["3-5 concrete exclusion criteria for screening"]
}
Use field-neutral wording that works across arXiv, PubMed, OpenAlex and DBLP.`;

  const res = await chatJSON<Partial<KeywordSet>>(system, user, { maxTokens: 1800, temperature: 0.3 });
  if (!res || !Array.isArray(res.queries) || res.queries.length === 0) return null;

  const keywords = (res.keywords || []).map(String).filter(Boolean);
  const synonyms = (res.synonyms || []).map(String).filter(Boolean);
  const queries = (res.queries || []).map(String).map(q => q.trim()).filter(q => q.length > 3);

  if (keywords.length === 0) return null;
  return {
    keywords,
    synonyms,
    queries: queries.length ? queries : [keywords.slice(0, 6).join(' ')],
    inclusionCriteria: (res.inclusionCriteria || []).map(String),
    exclusionCriteria: (res.exclusionCriteria || []).map(String),
    method: 'llm',
  };
};

export const understandStep: StepDef = {
  no: 1,
  id: 'understand',
  name: 'Understand the research question',
  description: 'Generate keywords, synonyms and academic search queries.',
  async run(ctx) {
    let set: KeywordSet | null = null;
    let aiError: string | undefined;

    if (ctx.config.useAI && aiAvailable()) {
      try {
        set = await llmSet(ctx.question);
        if (!set) aiError = 'Model returned an unusable strategy; used heuristic fallback';
      } catch (err) {
        aiError = err instanceof Error ? err.message : String(err);
      }
    }
    if (!set) set = heuristicSet(ctx.question);

    ctx.state.keywordSet = set;

    return {
      summary:
        `${set.keywords.length} keywords, ${set.synonyms.length} synonyms, ` +
        `${set.queries.length} queries (${set.method === 'llm' ? 'AI-generated' : 'heuristic'})`,
      detail: { ...set, aiError },
    };
  },
};
