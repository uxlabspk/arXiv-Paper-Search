import { getJSON } from '../utils/http';
import { extractDoi } from '../utils/text';
import { SourceAdapter, SourcePaper, SourceQuery, escapePhrase } from './base';

/**
 * OpenAlex — multidisciplinary, free (polite pool with mailto).
 * https://api.openalex.org/works
 */

const BUCKET = 'openalex';

interface OpenAlexWork {
  id: string;
  doi: string | null;
  title: string | null;
  display_name: string | null;
  publication_year: number | null;
  publication_date: string | null;
  primary_location?: {
    source?: { display_name?: string | null } | null;
    landing_page_url?: string | null;
    pdf_url?: string | null;
  } | null;
  best_oa_location?: { pdf_url?: string | null; landing_page_url?: string | null } | null;
  open_access?: { is_oa?: boolean; oa_url?: string | null };
  authorships?: { author?: { display_name?: string } }[];
  abstract_inverted_index?: Record<string, number[]> | null;
  type?: string;
}

/** Reconstruct an abstract from OpenAlex's inverted index. */
const rebuildAbstract = (inv: Record<string, number[]> | null | undefined): string => {
  if (!inv) return '';
  const positions: { w: string; i: number }[] = [];
  for (const [word, idxs] of Object.entries(inv)) {
    for (const i of idxs) positions.push({ w: word, i });
  }
  positions.sort((a, b) => a.i - b.i);
  return positions.map(p => p.w).join(' ').trim();
};

export const openalexAdapter: SourceAdapter = {
  id: 'openalex',
  label: 'OpenAlex',
  enabled: () => true,

  async search(query: SourceQuery): Promise<SourcePaper[]> {
    const mailto = process.env.CONTACT_EMAIL || process.env.UNPAYWALL_EMAIL;
    const q = escapePhrase(query.queries[0] || query.keywords.slice(0, 6).join(' '));
    const url =
      `https://api.openalex.org/works?search=${encodeURIComponent(q)}` +
      `&per-page=${Math.min(query.limit, 50)}` +
      `&sort=relevance_score:desc` +
      (mailto ? `&mailto=${encodeURIComponent(mailto)}` : '');

    const data = await getJSON<{ results?: OpenAlexWork[] }>(url, {
      bucket: BUCKET,
      minIntervalMs: 200,
    });

    return (data.results || []).map((w): SourcePaper => {
      const oa = w.open_access?.oa_url || w.best_oa_location?.pdf_url || null;
      return {
        source: 'openalex',
        sourceId: w.id,
        title: (w.title || w.display_name || '').replace(/\s+/g, ' ').trim(),
        authors: (w.authorships || []).map(a => a.author?.display_name || '').filter(Boolean),
        abstract: rebuildAbstract(w.abstract_inverted_index),
        year: w.publication_year ?? undefined,
        published: w.publication_date ?? undefined,
        url: w.primary_location?.landing_page_url || w.id,
        pdfUrl: oa || undefined,
        doi: extractDoi(w.doi || undefined),
        venue: w.primary_location?.source?.display_name || w.type || undefined,
        openAccess: !!w.open_access?.is_oa,
        meta: { openalexType: w.type, oaUrl: oa },
      };
    });
  },
};
