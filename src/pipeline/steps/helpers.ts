import {
  getPapers as dbGetPapers,
  insertPaper as dbInsertPaper,
  updatePaper as dbUpdatePaper,
  updatePapersBulk as dbUpdatePapersBulk,
  PaperRow,
  NewPaper,
} from '../../db/database';
import { SourcePaper } from '../../sources/base';
import { extractArxivId, extractDoi, titleKey, toAuthorList } from '../../utils/text';

/** Persist a discovered source record. */
export const insertPaper = (reviewId: string, sp: SourcePaper): number =>
  dbInsertPaper({
    review_id: reviewId,
    doi: extractDoi(sp.doi || undefined),
    arxiv_id: sp.arxivId || extractArxivId(sp.url),
    openalex_id: sp.source === 'openalex' ? sp.sourceId : null,
    s2_id: sp.source === 'semantic_scholar' ? sp.sourceId : null,
    pmid: sp.pmid || null,
    dblp_key: sp.dblpKey || null,
    title: sp.title.trim(),
    title_norm: titleKey(sp.title),
    authors: toAuthorList(sp.authors).join(', '),
    abstract: (sp.abstract || '').trim(),
    year: sp.year ?? null,
    published: sp.published ?? null,
    url: sp.url ?? null,
    pdf_url: sp.pdfUrl ?? null,
    venue: sp.venue ?? null,
    is_oa: sp.openAccess ? 1 : 0,
    sources: [sp.source],
    meta: { ...(sp.meta || {}), sourceId: sp.sourceId },
  });

export const getPapers = dbGetPapers;
export const updatePaper = dbUpdatePaper;
export const updatePapersBulk = dbUpdatePapersBulk;
export { fulltextDir, setSynthesis, setReport, getSynthesis, getReview } from '../../db/database';
export type { PaperRow, NewPaper };
