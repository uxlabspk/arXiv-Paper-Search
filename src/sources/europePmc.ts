import { getJSON } from '../utils/http';
import { extractDoi } from '../utils/text';
import { SourceAdapter, SourcePaper, SourceQuery, escapePhrase } from './base';

/**
 * Europe PMC — life sciences, public API with full core metadata.
 * https://www.ebi.ac.uk/europepmc/webservices/rest/search
 */

const BUCKET = 'europepmc';

interface EpmcResult {
  id: string;
  source: string;
  pmid?: string;
  doi?: string;
  title: string;
  authorString?: string;
  journalTitle?: string;
  pubYear?: string;
  firstPublicationDate?: string;
  abstractText?: string;
  isOpenAccess?: string;
  fullTextUrlList?: { fullTextUrl?: { url?: string; documentStyle?: string }[] };
  citedByCount?: number;
}

export const europePmcAdapter: SourceAdapter = {
  id: 'europe_pmc',
  label: 'Europe PMC',
  enabled: () => true,

  async search(query: SourceQuery): Promise<SourcePaper[]> {
    const q = escapePhrase(query.queries[0] || query.keywords.slice(0, 6).join(' '));
    const url =
      `https://www.ebi.ac.uk/europepmc/webservices/rest/search` +
      `?query=${encodeURIComponent(q)}` +
      `&format=json&pageSize=${Math.min(query.limit, 50)}&resultType=core&sort=CITED%20desc`;

    const data = await getJSON<{ resultList?: { result?: EpmcResult[] } }>(url, {
      bucket: BUCKET,
      minIntervalMs: 300,
    });

    return (data.resultList?.result || []).map((r): SourcePaper => {
      const pdf = r.fullTextUrlList?.fullTextUrl?.find(
        u => u.documentStyle === 'pdf' || String(u.url).endsWith('.pdf')
      )?.url;
      return {
        source: 'europe_pmc',
        sourceId: r.id,
        title: (r.title || '').replace(/\s+/g, ' ').trim(),
        authors: (r.authorString || '').split(',').map(a => a.trim()).filter(Boolean),
        abstract: (r.abstractText || '').replace(/\s+/g, ' ').trim(),
        year: r.pubYear ? Number(r.pubYear) : undefined,
        published: r.firstPublicationDate || r.pubYear,
        url: `https://europepmc.org/article/${r.source}/${r.id}`,
        pdfUrl: pdf,
        doi: extractDoi(r.doi),
        pmid: r.pmid,
        venue: r.journalTitle,
        openAccess: r.isOpenAccess === 'Y',
        meta: { citations: r.citedByCount ?? 0, epmcId: r.id },
      };
    });
  },
};
