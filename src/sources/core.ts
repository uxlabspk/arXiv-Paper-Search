import { getJSON } from '../utils/http';
import { extractDoi } from '../utils/text';
import { SourceAdapter, SourcePaper, SourceQuery, escapePhrase } from './base';

/**
 * CORE — open-access aggregation. Requires a free API key.
 * https://api.core.ac.uk/v3/search/works
 * Disabled automatically when CORE_API_KEY is not configured.
 */

const BUCKET = 'core';

interface CoreWork {
  id: number;
  doi?: string;
  title?: string;
  abstract?: string;
  authors?: string[];
  yearPublished?: number;
  publishedDate?: string;
  downloadUrl?: string;
  fullTextLink?: string;
  sourceFulltextUrls?: string[];
  publisher?: string;
  genres?: string[];
  documentType?: string;
  oai?: string;
}

export const coreAdapter: SourceAdapter = {
  id: 'core',
  label: 'CORE',
  enabled: () => !!process.env.CORE_API_KEY,

  async search(query: SourceQuery): Promise<SourcePaper[]> {
    const apiKey = process.env.CORE_API_KEY;
    if (!apiKey) return [];

    const q = escapePhrase(query.queries[0] || query.keywords.slice(0, 6).join(' '));
    const url =
      `https://api.core.ac.uk/v3/search/works?q=${encodeURIComponent(q)}` +
      `&limit=${Math.min(query.limit, 50)}&sort=relevance`;

    const data = await getJSON<{ results?: CoreWork[] }>(url, {
      bucket: BUCKET,
      minIntervalMs: 500,
      headers: { Authorization: `Bearer ${apiKey}` },
    });

    return (data.results || []).map((w): SourcePaper => {
      const pdf =
        w.downloadUrl ||
        w.sourceFulltextUrls?.find(u => u.endsWith('.pdf')) ||
        w.fullTextLink;
      return {
        source: 'core',
        sourceId: String(w.id),
        title: (w.title || '').replace(/\s+/g, ' ').trim(),
        authors: Array.isArray(w.authors) ? w.authors : [],
        abstract: (w.abstract || '').replace(/\s+/g, ' ').trim(),
        year: w.yearPublished,
        published: w.publishedDate,
        url: `https://core.ac.uk/works/${w.id}`,
        pdfUrl: pdf,
        doi: extractDoi(w.doi),
        venue: w.publisher,
        openAccess: true,
        meta: { coreType: w.documentType, oai: w.oai },
      };
    });
  },
};
