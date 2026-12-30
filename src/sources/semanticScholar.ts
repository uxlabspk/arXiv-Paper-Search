import { getJSON } from '../utils/http';
import { extractArxivId, extractDoi } from '../utils/text';
import { SourceAdapter, SourcePaper, SourceQuery, escapePhrase } from './base';

/**
 * Semantic Scholar — papers + citation relationships.
 * Limited public API (unauthenticated ~1 req/s, low burst quota).
 * https://api.semanticscholar.org/graph/v1
 */

const BUCKET = 's2';

interface S2Paper {
  paperId: string;
  title: string;
  abstract?: string | null;
  year?: number | null;
  publicationDate?: string | null;
  venue?: string | null;
  url?: string;
  externalIds?: Record<string, string | null> | null;
  openAccessPdf?: { url?: string } | null;
  authors?: { name: string }[];
  citationCount?: number;
  publicationTypes?: string[];
}

export const semanticScholarAdapter: SourceAdapter = {
  id: 'semantic_scholar',
  label: 'Semantic Scholar',
  enabled: () => true,

  async search(query: SourceQuery): Promise<SourcePaper[]> {
    const q = escapePhrase(query.queries[0] || query.keywords.slice(0, 6).join(' '));
    const fields =
      'title,abstract,year,publicationDate,venue,url,externalIds,openAccessPdf,authors,citationCount,publicationTypes';
    const apiKey = process.env.SEMANTIC_SCHOLAR_API_KEY;
    const url =
      `https://api.semanticscholar.org/graph/v1/paper/search?query=${encodeURIComponent(q)}` +
      `&limit=${Math.min(query.limit, 25)}&fields=${fields}`;

    const data = await getJSON<{ data?: S2Paper[] }>(url, {
      bucket: BUCKET,
      minIntervalMs: apiKey ? 400 : 2000, // unauthenticated quota is ~1 req/s with bursts
      retries: 4,
      ...(apiKey ? { headers: { 'x-api-key': apiKey } } : {}),
    });

    return (data.data || []).map((p): SourcePaper => {
      const ext = p.externalIds || {};
      return {
        source: 'semantic_scholar',
        sourceId: p.paperId,
        title: (p.title || '').replace(/\s+/g, ' ').trim(),
        authors: (p.authors || []).map(a => a.name),
        abstract: p.abstract || undefined,
        year: p.year ?? undefined,
        published: p.publicationDate || undefined,
        url: p.url || `https://www.semanticscholar.org/paper/${p.paperId}`,
        pdfUrl: p.openAccessPdf?.url || undefined,
        doi: extractDoi(ext.DOI || undefined),
        arxivId: extractArxivId(ext.ArXiv || undefined),
        pmid: ext.PubMed || undefined,
        venue: p.venue || undefined,
        openAccess: !!p.openAccessPdf?.url,
        meta: { citations: p.citationCount ?? 0, s2Types: p.publicationTypes ?? [] },
      };
    });
  },
};
