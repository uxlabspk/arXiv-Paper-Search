import { SourceAdapter } from './base';
import { arxivAdapter } from './arxiv';
import { openalexAdapter } from './openalex';
import { crossrefAdapter } from './crossref';
import { semanticScholarAdapter } from './semanticScholar';
import { pubmedAdapter } from './pubmed';
import { europePmcAdapter } from './europePmc';
import { dblpAdapter } from './dblp';
import { openreviewAdapter } from './openreview';
import { coreAdapter } from './core';

/**
 * Registry of discovery sources.
 * Adapters whose `enabled()` returns false (missing API key) are skipped.
 */
export const SOURCES: SourceAdapter[] = [
  arxivAdapter,
  openalexAdapter,
  semanticScholarAdapter,
  crossrefAdapter,
  pubmedAdapter,
  europePmcAdapter,
  dblpAdapter,
  openreviewAdapter,
  coreAdapter,
];

export const enabledSources = (): SourceAdapter[] => SOURCES.filter(s => s.enabled());

export const sourceLabels = (): Record<string, string> =>
  Object.fromEntries(SOURCES.map(s => [s.id, s.label]));

export type { SourceAdapter, SourcePaper, SourceQuery } from './base';
