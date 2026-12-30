import { getJSON } from '../utils/http';
import { extractDoi } from '../utils/text';
import { SourceAdapter, SourcePaper, SourceQuery, escapePhrase } from './base';

/**
 * DBLP — computer science bibliography, public JSON API.
 * https://dblp.org/search/publ/api
 */

const BUCKET = 'dblp';

interface DblpHit {
  info: {
    key?: string;
    title?: string;
    authors?: DblpAuthorList;
    year?: string;
    venue?: string;
    doi?: string;
    ee?: string;
    url?: string;
    type?: string;
    access?: string;
  };
}

interface DblpAuthorList {
  author?: { text?: string } | { text?: string }[];
}

const parseAuthors = (a: DblpAuthorList | undefined): string[] => {
  if (!a?.author) return [];
  const list = Array.isArray(a.author) ? a.author : [a.author];
  return list.map(x => (typeof x === 'string' ? x : x?.text || '')).filter(Boolean);
};

export const dblpAdapter: SourceAdapter = {
  id: 'dblp',
  label: 'DBLP',
  enabled: () => true,

  async search(query: SourceQuery): Promise<SourcePaper[]> {
    const q = escapePhrase(query.queries[0] || query.keywords.slice(0, 6).join(' '));
    const url =
      `https://dblp.org/search/publ/api?q=${encodeURIComponent(q)}` +
      `&format=json&h=${Math.min(query.limit, 40)}&sort=year`;

    let data: { result?: { hits?: { hit?: DblpHit[] } } };
    try {
      data = await getJSON<{ result?: { hits?: { hit?: DblpHit[] } } }>(url, {
        bucket: BUCKET,
        minIntervalMs: 400,
      });
    } catch (err: any) {
      const msg = String(err?.message || err);
      if (/doctype html|not a bot/i.test(msg)) {
        throw new Error('DBLP bot-protection challenge — blocked from this network');
      }
      throw err;
    }

    const hits = data.result?.hits?.hit || [];
    return hits.map((h): SourcePaper => {
      const info = h.info || {};
      const title = String(info.title || '').replace(/\s+/g, ' ').replace(/\.$/, '').trim();
      const ee = Array.isArray(info.ee) ? info.ee[0] : info.ee;
      const pdfUrl =
        typeof ee === 'string' && ee.endsWith('.pdf')
          ? ee
          : typeof info.url === 'string' && info.url.includes('doi.org')
            ? undefined
            : undefined;
      return {
        source: 'dblp',
        sourceId: info.key,
        title,
        authors: parseAuthors(info.authors),
        abstract: undefined, // DBLP has no abstracts — screening falls back to title
        year: info.year ? Number(info.year) : undefined,
        published: info.year,
        url: typeof ee === 'string' ? ee : info.url,
        pdfUrl,
        doi: extractDoi(typeof info.doi === 'string' ? info.doi : undefined),
        dblpKey: info.key,
        venue: info.venue,
        openAccess: info.access === 'open' || !!pdfUrl,
        meta: { dblpType: info.type, dblpUrl: info.url },
      };
    });
  },
};
