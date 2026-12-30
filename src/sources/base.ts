/**
 * Common types for every discovery source.
 */

export interface SourceQuery {
  /** Original research question. */
  question: string;
  /** Expanded queries produced in step 1 (already ordered by priority). */
  queries: string[];
  /** Keywords / synonyms produced in step 1. */
  keywords: string[];
  /** Max results requested from this source. */
  limit: number;
}

export interface SourcePaper {
  source: string;
  sourceId?: string;
  title: string;
  authors: string[];
  abstract?: string;
  year?: number;
  published?: string;
  url?: string;
  pdfUrl?: string;
  doi?: string | null;
  arxivId?: string | null;
  pmid?: string | null;
  dblpKey?: string | null;
  venue?: string;
  openAccess?: boolean;
  /** Anything source-specific worth keeping for later stages. */
  meta?: Record<string, any>;
}

export interface SourceAdapter {
  id: string;
  label: string;
  /** Returns false when required credentials are missing. */
  enabled(): boolean;
  search(query: SourceQuery): Promise<SourcePaper[]>;
}

/** Build a generic OR query from keywords/phrases, safely quoted. */
export const orQuery = (terms: string[], quote = true): string =>
  terms
    .filter(Boolean)
    .map(t => (quote ? `"${t.replace(/"/g, '')}"` : t))
    .join(' OR ');

/** Escape a string for use inside a quoted search phrase. */
export const escapePhrase = (s: string): string => s.replace(/["\\]/g, ' ').trim();
