import { getJSON } from '../utils/http';
import { extractDoi } from '../utils/text';
import { SourceAdapter, SourcePaper, SourceQuery, escapePhrase } from './base';

/**
 * OpenReview — conference papers & peer reviews (ICLR, NeurIPS, ...).
 * https://api2.openreview.net/notes/search
 */

const BUCKET = 'openreview';

interface ORNote {
  id: string;
  forum?: string;
  content?: Record<string, { value?: any } | undefined>;
  invitations?: string[];
  cdate?: number;
}

const val = (c: ORNote['content'], key: string): any => {
  const node = c?.[key];
  if (node === undefined || node === null) return undefined;
  return typeof node === 'object' && 'value' in node ? node.value : node;
};

export const openreviewAdapter: SourceAdapter = {
  id: 'openreview',
  label: 'OpenReview',
  enabled: () => true,

  async search(query: SourceQuery): Promise<SourcePaper[]> {
    const q = escapePhrase(query.queries[0] || query.keywords.slice(0, 6).join(' '));
    const url =
      `https://api2.openreview.net/notes/search?term=${encodeURIComponent(q)}` +
      `&limit=${Math.min(query.limit, 50)}`;

    const data = await getJSON<{ notes?: ORNote[] }>(url, {
      bucket: BUCKET,
      minIntervalMs: 500,
    });

    return (data.notes || []).map((n): SourcePaper => {
      const c = n.content || {};
      const title = String(val(c, 'title') || '').replace(/\s+/g, ' ').trim();
      const authors = (val(c, 'authors') as string[] | undefined) || [];
      const abstract = String(val(c, 'abstract') || '').replace(/\s+/g, ' ').trim();
      const pdf = val(c, 'pdf');
      const venue = val(c, 'venue') || val(c, 'venueid');
      const forum = n.forum || n.id;

      return {
        source: 'openreview',
        sourceId: n.id,
        title,
        authors: Array.isArray(authors) ? authors : [String(authors)],
        abstract,
        year: n.cdate ? new Date(n.cdate).getFullYear() : undefined,
        published: n.cdate ? new Date(n.cdate).toISOString().slice(0, 10) : undefined,
        url: `https://openreview.net/forum?id=${forum}`,
        pdfUrl: pdf ? `https://openreview.net/pdf?id=${forum}` : undefined,
        doi: extractDoi(val(c, 'doi')),
        venue: venue ? String(venue) : undefined,
        openAccess: true,
        meta: { invitations: n.invitations ?? [] },
      };
    });
  },
};
