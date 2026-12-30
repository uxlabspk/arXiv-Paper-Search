/**
 * Shared types for the systematic review pipeline.
 */

export interface ReviewConfig {
  /** Max results requested per source. */
  maxPerSource: number;
  /** Max papers that may pass screening. */
  maxInclude: number;
  /** Use Mistral AI for LLM-heavy stages. */
  useAI: boolean;
  /** Source ids selected for this run. */
  sources: string[];
  /** Attempt full-text download for included papers. */
  extractFullText: boolean;
}

export const DEFAULT_CONFIG: ReviewConfig = {
  maxPerSource: 25,
  maxInclude: 30,
  useAI: true,
  sources: [],
  extractFullText: true,
};

export interface KeywordSet {
  keywords: string[];
  synonyms: string[];
  /** Ready-to-run search queries, ordered by priority. */
  queries: string[];
  inclusionCriteria: string[];
  exclusionCriteria: string[];
  method: 'llm' | 'heuristic';
}

export interface SourceRun {
  source: string;
  label: string;
  query: string;
  count: number;
  error?: string;
  ms: number;
}

export interface StepContext {
  reviewId: string;
  question: string;
  config: ReviewConfig;
  /** Persisted across steps (also reloaded from DB on resume). */
  state: Record<string, any>;
  log: (message: string) => void;
}

export interface StepDef {
  no: number;
  id: string;
  name: string;
  description: string;
  run: (ctx: StepContext) => Promise<{ summary: string; detail: any }>;
}

export const STEP_DEFS: Omit<StepDef, 'run'>[] = [
  { no: 1, id: 'understand', name: 'Understand the research question', description: 'Generate keywords, synonyms and academic search queries.' },
  { no: 2, id: 'discover', name: 'Discover papers', description: 'Search multiple repositories concurrently.' },
  { no: 3, id: 'dedup', name: 'Remove duplicates', description: 'Match papers using DOI, identifiers and title similarity.' },
  { no: 4, id: 'screen', name: 'Screen papers', description: 'Rank relevance and record inclusion or exclusion reasons.' },
  { no: 5, id: 'fulltext', name: 'Retrieve full text', description: 'Download legally accessible PDFs and extract their contents.' },
  { no: 6, id: 'evidence', name: 'Extract research evidence', description: 'Identify methodology, datasets, results, contributions and limitations.' },
  { no: 7, id: 'synthesise', name: 'Synthesise findings', description: 'Group related studies, compare findings and identify disagreements.' },
  { no: 8, id: 'review', name: 'Generate literature review', description: 'Produce a structured document with traceable citations and research gaps.' },
  { no: 9, id: 'verify', name: 'Verify citations', description: 'Check cited papers exist and evidence supports the claims.' },
];
