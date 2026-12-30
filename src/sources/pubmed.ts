import { XMLParser } from 'fast-xml-parser';
import { getJSON, request } from '../utils/http';
import { extractDoi } from '../utils/text';
import { SourceAdapter, SourcePaper, SourceQuery, escapePhrase } from './base';

/**
 * PubMed (NCBI E-utilities) — medical & biological research. Public API.
 * Step 1: esearch for PMIDs, step 2: efetch abstracts.
 */

const BUCKET = 'pubmed';
const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_' });

const eutils = (path: string, params: Record<string, string | number>): string => {
  const qs = new URLSearchParams({ ...params, tool: 'arxiv-paper-search', email: process.env.CONTACT_EMAIL || 'research@example.org' });
  return `https://eutils.ncbi.nlm.nih.gov/entrez/eutils/${path}?${qs.toString()}`;
};

export const pubmedAdapter: SourceAdapter = {
  id: 'pubmed',
  label: 'PubMed',
  enabled: () => true,

  async search(query: SourceQuery): Promise<SourcePaper[]> {
    const q = escapePhrase(query.queries[0] || query.keywords.slice(0, 6).join(' '));
    const limit = Math.min(query.limit, 50);

    const searchUrl = eutils('esearch.fcgi', {
      db: 'pubmed',
      term: q,
      retmode: 'json',
      retmax: limit,
      sort: 'relevance',
    });

    const search = await getJSON<{ esearchresult?: { idlist?: string[] } }>(searchUrl, {
      bucket: BUCKET,
      minIntervalMs: 400,
    });
    const pmids = search.esearchresult?.idlist || [];
    if (pmids.length === 0) return [];

    const fetchUrl = eutils('efetch.fcgi', {
      db: 'pubmed',
      id: pmids.join(','),
      retmode: 'xml',
      rettype: 'abstract',
    });

    const xml = await request<string>(fetchUrl, { bucket: BUCKET, minIntervalMs: 400 });
    const json = parser.parse(xml);
    let articles = json?.PubmedArticleSet?.PubmedArticle;
    if (!articles) return [];
    if (!Array.isArray(articles)) articles = [articles];

    return articles.map((art: any): SourcePaper => {
      const med = art?.MedlineCitation || {};
      const pmid = String(med.PMID?.['#text'] ?? med.PMID ?? '');
      const article = med.Article || {};
      const journal = article.Journal || {};
      const authorsList = Array.isArray(article.AuthorList?.Author)
        ? article.AuthorList.Author
        : article.AuthorList?.Author
          ? [article.AuthorList.Author]
          : [];
      const authors = authorsList.map((a: any) =>
        [a.ForeName, a.LastName].filter(Boolean).join(' ') || a.CollectiveName || ''
      ).filter(Boolean);

      const abstractParts = Array.isArray(article.Abstract?.AbstractText)
        ? article.Abstract.AbstractText
        : article.Abstract?.AbstractText
          ? [article.Abstract.AbstractText]
          : [];
      const abstract = abstractParts
        .map((p: any) => {
          const label = p['@_Label'] ? `${p['@_Label']}: ` : '';
          return label + (p['#text'] ?? p);
        })
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim();

      const ids = (art.PubmedData?.ArticleIdList?.ArticleId || []) as any[];
      const doiNode = Array.isArray(ids)
        ? ids.find(i => i['@_IdType'] === 'doi')
        : undefined;
      const doi = doiNode ? extractDoi(String(doiNode['#text'] ?? doiNode)) : null;

      const year =
        journal.JournalIssue?.PubDate?.Year
          ? Number(journal.JournalIssue.PubDate.Year)
          : undefined;

      return {
        source: 'pubmed',
        sourceId: pmid,
        title: String(article.ArticleTitle || '').replace(/\s+/g, ' ').trim(),
        authors,
        abstract,
        year,
        published: journal.JournalIssue?.PubDate?.Year
          ? String(journal.JournalIssue.PubDate.Year)
          : undefined,
        url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
        doi,
        pmid,
        venue: journal.Title || undefined,
        openAccess: false,
        meta: { pubmedType: article.PublicationTypeList?.PublicationType ?? [] },
      };
    });
  },
};
