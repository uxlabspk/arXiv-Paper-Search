import fs from 'node:fs';
import path from 'node:path';
import { extractText, getDocumentProxy } from 'unpdf';
import { getBinary } from '../../utils/http';
import { oaPdfForDoi } from '../../sources/unpaywall';
import { getPapers, updatePapersBulk, fulltextDir, PaperRow } from './helpers';
import { cleanExtractedText, truncate } from '../../utils/text';
import { StepDef } from '../types';

/**
 * Step 5 — Retrieve full text.
 * Only legally accessible copies are fetched:
 *   1. arXiv / publisher PDF links already attached to the record
 *   2. Unpaywall best open-access location (by DOI)
 *   3. OpenAlex open-access URL captured during discovery
 * PDFs are size-capped, parsed with unpdf, and stored on disk under
 * data/fulltext/<reviewId>/<paperId>.txt.
 */

const MAX_BYTES = 40 * 1024 * 1024;
const CONCURRENCY = 3;

const isPdf = (buf: Uint8Array): boolean => {
  const head = String.fromCharCode(...buf.slice(0, 5));
  return head.startsWith('%PDF');
};

const candidateUrls = async (p: PaperRow): Promise<{ url: string; via: string }[]> => {
  const out: { url: string; via: string }[] = [];
  const meta = JSON.parse(p.meta || '{}');

  if (p.pdf_url) out.push({ url: p.pdf_url, via: 'record' });
  if (meta.oaUrl) out.push({ url: meta.oaUrl, via: 'openalex' });
  if (p.doi) {
    const oa = await oaPdfForDoi(p.doi);
    if (oa) out.push({ url: oa, via: 'unpaywall' });
  }
  // Direct PDF links only — HTML landing pages (often 403 for bots) are useless here
  if (p.url && /\.pdf(\?|$)/i.test(p.url) && !out.some(u => u.url === p.url)) {
    out.push({ url: p.url, via: 'direct pdf' });
  }

  // de-duplicate preserving order
  const seen = new Set<string>();
  return out.filter(o => (o.url && !seen.has(o.url) ? (seen.add(o.url), true) : false));
};

const extractPdfText = async (buf: Uint8Array): Promise<string> => {
  const pdf = await getDocumentProxy(buf, { useSystemFonts: true });
  const { totalPages, text } = await extractText(pdf, { mergePages: true });
  if (!text || text.trim().length < 40) {
    throw new Error(`extracted only ${text?.trim().length ?? 0} chars from ${totalPages} pages`);
  }
  return text;
};

const processPaper = async (
  p: PaperRow,
  dir: string
): Promise<{ status: string; chars: number; source: string | null; note?: string }> => {
  const urls = await candidateUrls(p);
  if (urls.length === 0) {
    return { status: 'no_access', chars: 0, source: null, note: 'No legally accessible copy found' };
  }

  let lastError = '';
  for (const { url, via } of urls) {
    try {
      const buf = await getBinary(url, {
        bucket: 'pdf',
        minIntervalMs: 250,
        maxBytes: MAX_BYTES,
        timeoutMs: 60000,
      });
      if (!isPdf(buf)) {
        lastError = `${via}: response was not a PDF`;
        continue;
      }
      const text = cleanExtractedText(await extractPdfText(buf));
      const file = path.join(dir, `${p.id}.txt`);
      fs.writeFileSync(file, text, 'utf8');
      return { status: 'downloaded', chars: text.length, source: via };
    } catch (err) {
      lastError = `${via}: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
  return { status: 'failed', chars: 0, source: null, note: truncate(lastError, 300) };
};

export const fulltextStep: StepDef = {
  no: 5,
  id: 'fulltext',
  name: 'Retrieve full text',
  description: 'Download legally accessible PDFs and extract their contents.',
  async run(ctx) {
    if (!ctx.config.extractFullText) {
      return {
        summary: 'Skipped (full-text retrieval disabled for this run)',
        detail: { skipped: true, reason: 'config.extractFullText = false' },
      };
    }

    const included = getPapers(ctx.reviewId, 'include');
    if (included.length === 0) {
      return { summary: 'No included papers to retrieve', detail: { downloaded: 0, attempted: 0 } };
    }

    const dir = fulltextDir(ctx.reviewId);
    const patches: { id: number; patch: Record<string, any> }[] = [];
    let downloaded = 0;
    let failed = 0;
    let noAccess = 0;
    let chars = 0;
    const log: { id: number; title: string; status: string; chars: number; note?: string }[] = [];

    let cursor = 0;
    const workers = Array.from({ length: Math.min(CONCURRENCY, included.length) }, async () => {
      while (cursor < included.length) {
        const p = included[cursor++];
        const res = await processPaper(p, dir).catch(err => ({
          status: 'failed',
          chars: 0,
          source: null,
          note: err instanceof Error ? err.message : String(err),
        }));

        if (res.status === 'downloaded') {
          downloaded++;
          chars += res.chars;
          patches.push({
            id: p.id,
            patch: {
              fulltext_status: 'downloaded',
              fulltext_path: path.join(dir, `${p.id}.txt`),
              fulltext_chars: res.chars,
              fulltext_source: res.source,
            },
          });
        } else if (res.status === 'no_access') {
          noAccess++;
          patches.push({ id: p.id, patch: { fulltext_status: 'no_access', fulltext_chars: 0 } });
        } else {
          failed++;
          patches.push({
            id: p.id,
            patch: { fulltext_status: 'failed', fulltext_chars: 0, fulltext_source: res.note ?? null },
          });
        }
        log.push({ id: p.id, title: p.title, status: res.status, chars: res.chars, note: res.note });
        ctx.log(`${res.status === 'downloaded' ? '✓' : '✗'} ${truncate(p.title, 70)} — ${res.status}${res.chars ? ` (${res.chars} chars)` : ''}`);
      }
    });

    await Promise.all(workers);
    updatePapersBulk(patches);

    const attempted = included.length;
    return {
      summary: `${downloaded}/${attempted} full texts retrieved (${(chars / 1000).toFixed(0)}k chars), ${noAccess} no OA copy, ${failed} failed`,
      detail: {
        attempted,
        downloaded,
        noAccess,
        failed,
        totalChars: chars,
        storage: dir,
        papers: log,
        note: 'Only legally accessible copies (publisher/arXiv/Unpaywall OA locations) were downloaded.',
      },
    };
  },
};

/** Read a paper's extracted full text (used by step 6). */
export const readFulltext = (p: PaperRow): string | null => {
  if (p.fulltext_status !== 'downloaded' || !p.fulltext_path) return null;
  try {
    return fs.readFileSync(p.fulltext_path, 'utf8');
  } catch {
    return null;
  }
};
