import { XMLParser } from 'fast-xml-parser';
import { request } from '../utils/http';
import { extractArxivId, extractDoi } from '../utils/text';
import { SourceAdapter, SourcePaper, SourceQuery, orQuery, escapePhrase } from './base';

/**
 * arXiv — free API, no key. AI/CS/math/physics coverage.
 * http://export.arxiv.org/api/query
 */

const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });

const BUCKET = 'arxiv';

export const arxivAdapter: SourceAdapter = {
  id: 'arxiv',
  label: 'arXiv',
  enabled: () => true,

  async search(query: SourceQuery): Promise<SourcePaper[]> {
    // arXiv's parser dislikes long boolean strings. Build an AND query from the
    // most important single-word keywords, falling back to a quoted OR query.
    const singles = query.keywords
      .map(k => k.replace(/["\\]/g, ' ').trim())
      .filter(k => k && !k.includes(' '))
      .slice(0, 5);

    const andQuery = singles
      .map(k => k.split(/[^a-zA-Z0-9]+/).filter(Boolean).map(t => `all:${t}`).join(' AND '))
      .filter(Boolean)
      .join(' AND ');

    const fallback = orQuery(query.keywords.slice(0, 8).map(escapePhrase));

    const run = async (sq: string): Promise<SourcePaper[]> => {
      const url =
        `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(sq)}` +
        `&start=0&max_results=${Math.min(query.limit, 100)}&sortBy=relevance&sortOrder=descending`;

      const xml = await request<string>(url, { bucket: BUCKET, minIntervalMs: 3000 });
      const json = parser.parse(xml);

      let entries = json?.feed?.entry;
      if (!entries) return [];
      if (!Array.isArray(entries)) entries = [entries];
      return entries.map(parseEntry);
    };

    const primary = andQuery || fallback;
    let papers = await run(primary);
    if (papers.length === 0 && fallback && fallback !== primary) {
      papers = await run(fallback);
    }
    return papers;
  },
};

const parseEntry = (entry: any): SourcePaper => {
  const authors = Array.isArray(entry.author)
    ? entry.author.map((a: any) => a.name)
    : entry.author
      ? [entry.author.name]
      : [];
  const links = Array.isArray(entry.link) ? entry.link : entry.link ? [entry.link] : [];
  const pdfLink = links.find(
    (l: any) => l['@_title'] === 'pdf' || l['@_type'] === 'application/pdf'
  );
  const absUrl = String(entry.id || '');
  const arxivId = extractArxivId(absUrl);
  const doi = typeof entry['arxiv:doi'] === 'string' ? extractDoi(entry['arxiv:doi']) : null;

  return {
    source: 'arxiv',
    sourceId: arxivId || absUrl,
    title: String(entry.title || '').replace(/\s+/g, ' ').trim(),
    authors,
    abstract: String(entry.summary || '').replace(/\s+/g, ' ').trim(),
    year: entry.published ? Number(String(entry.published).slice(0, 4)) : undefined,
    published: entry.published ? String(entry.published).slice(0, 10) : undefined,
    url: absUrl,
    pdfUrl: pdfLink ? pdfLink['@_href'] : absUrl.replace('/abs/', '/pdf/'),
    doi,
    arxivId,
    venue: 'arXiv',
    openAccess: true,
    meta: { categories: entry.category?.map?.((c: any) => c['@_term']) ?? [] },
  };
};
