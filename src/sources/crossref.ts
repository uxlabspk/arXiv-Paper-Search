import { getJSON } from '../utils/http';
import { extractDoi } from '../utils/text';
import { SourceAdapter, SourcePaper, SourceQuery, escapePhrase } from './base';

/**
 * Crossref — DOI + publication metadata, public API (polite pool via mailto).
 * https://api.crossref.org/works
 */

const BUCKET = 'crossref';

interface CrossrefItem {
  DOI: string;
  title?: string[];
  abstract?: string;
  author?: { given?: string; family?: string; name?: string }[];
  issued?: { 'date-parts'?: number[][] };
  published?: { 'date-parts'?: number[][] };
  'container-title'?: string[];
  URL?: string;
  type?: string;
  link?: { URL?: string; 'content-type'?: string }[];
  'is-referenced-by-count'?: number;
}

const stripTags = (s: string): string => s.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();

export const crossrefAdapter: SourceAdapter = {
  id: 'crossref',
  label: 'Crossref',
  enabled: () => true,

  async search(query: SourceQuery): Promise<SourcePaper[]> {
    const mailto = process.env.CONTACT_EMAIL || process.env.UNPAYWALL_EMAIL;
    const q = escapePhrase(query.queries[0] || query.keywords.slice(0, 6).join(' '));
    const url =
      `https://api.crossref.org/works?query.bibliographic=${encodeURIComponent(q)}` +
      `&rows=${Math.min(query.limit, 40)}` +
      `&select=DOI,title,abstract,author,issued,published,container-title,URL,type,link,is-referenced-by-count` +
      (mailto ? `&mailto=${encodeURIComponent(mailto)}` : '');

    const data = await getJSON<{ message?: { items?: CrossrefItem[] } }>(url, {
      bucket: BUCKET,
      minIntervalMs: 300,
    });

    return (data.message?.items || []).map((it): SourcePaper => {
      const dateParts = it.published?.['date-parts']?.[0] || it.issued?.['date-parts']?.[0];
      const year = dateParts?.[0];
      const pdfLink = it.link?.find(l => l['content-type'] === 'application/pdf')?.URL;
      return {
        source: 'crossref',
        sourceId: it.DOI,
        title: (it.title?.[0] || '').replace(/\s+/g, ' ').trim(),
        authors: (it.author || []).map(a =>
          a.name || [a.given, a.family].filter(Boolean).join(' ')
        ).filter(Boolean),
        abstract: it.abstract ? stripTags(it.abstract) : undefined,
        year,
        published: dateParts
          ? `${dateParts[0]}${dateParts[1] ? '-' + String(dateParts[1]).padStart(2, '0') : ''}${dateParts[2] ? '-' + String(dateParts[2]).padStart(2, '0') : ''}`
          : undefined,
        url: it.URL || `https://doi.org/${it.DOI}`,
        pdfUrl: pdfLink,
        doi: extractDoi(it.DOI),
        venue: it['container-title']?.[0],
        openAccess: !!pdfLink,
        meta: { crossrefType: it.type, citations: it['is-referenced-by-count'] ?? 0 },
      };
    });
  },
};
