import { getPapers, updatePapersBulk, PaperRow } from './helpers';
import { titleSimilarity, titleKey, extractDoi } from '../../utils/text';
import { StepDef } from '../types';

/**
 * Step 3 — Remove duplicates.
 * Matching order:
 *   1. exact DOI / PMID / OpenAlex / Semantic Scholar / DBLP / arXiv id match
 *   2. exact normalised title match
 *   3. near-duplicate titles (token Jaccard or bigram Dice >= 0.92) within ±1 year
 * The richest record survives; duplicate rows keep `duplicate_of` pointing at it
 * and their source lists are merged into the survivor.
 */

interface Cluster {
  papers: PaperRow[];
}

const richness = (p: PaperRow): number =>
  (p.abstract ? 4 : 0) +
  (p.doi ? 2 : 0) +
  (p.pdf_url ? 1 : 0) +
  (p.venue ? 1 : 0) +
  JSON.parse(p.sources || '[]').length;

const mergePapers = (keep: PaperRow, drop: PaperRow): void => {
  const keepSources = new Set(JSON.parse(keep.sources || '[]'));
  const dropSources = JSON.parse(drop.sources || '[]');
  for (const s of dropSources) keepSources.add(s);

  const keepMeta = JSON.parse(keep.meta || '{}');
  const dropMeta = JSON.parse(drop.meta || '{}');
  const mergedMeta = { ...dropMeta, ...keepMeta };

  updatePapersBulk([
    {
      id: keep.id,
      patch: {
        sources: JSON.stringify([...keepSources]),
        meta: JSON.stringify(mergedMeta),
        abstract: keep.abstract || drop.abstract,
        doi: keep.doi || drop.doi,
        arxiv_id: keep.arxiv_id || drop.arxiv_id,
        pmid: keep.pmid || drop.pmid,
        openalex_id: keep.openalex_id || drop.openalex_id,
        s2_id: keep.s2_id || drop.s2_id,
        dblp_key: keep.dblp_key || drop.dblp_key,
        pdf_url: keep.pdf_url || drop.pdf_url,
        url: keep.url || drop.url,
        venue: keep.venue || drop.venue,
        year: keep.year || drop.year,
        is_oa: keep.is_oa || drop.is_oa,
        authors: keep.authors || drop.authors,
      },
    },
    { id: drop.id, patch: { duplicate_of: keep.id } },
  ]);
};

export const dedupStep: StepDef = {
  no: 3,
  id: 'dedup',
  name: 'Remove duplicates',
  description: 'Match papers using DOI, identifiers and title similarity.',
  async run(ctx) {
    const papers = getPapers(ctx.reviewId);
    const total = papers.length;

    // --- pass 1: identifier + exact-title keys ---
    const clusters = new Map<string, Cluster>();
    const uniques: PaperRow[] = [];

    const keysFor = (p: PaperRow): string[] => {
      const keys: string[] = [];
      if (p.doi) keys.push(`doi:${p.doi}`);
      if (p.arxiv_id) keys.push(`arxiv:${p.arxiv_id}`);
      if (p.pmid) keys.push(`pmid:${p.pmid}`);
      if (p.openalex_id) keys.push(`oa:${p.openalex_id}`);
      if (p.s2_id) keys.push(`s2:${p.s2_id}`);
      if (p.dblp_key) keys.push(`dblp:${p.dblp_key}`);
      if (p.title_norm) keys.push(`t:${p.title_norm}`);
      return keys;
    };

    const index = new Map<string, PaperRow[]>();
    for (const p of papers) {
      for (const k of keysFor(p)) {
        const arr = index.get(k) || [];
        arr.push(p);
        index.set(k, arr);
      }
    }

    // Union-find over shared keys
    const parent = new Map<number, number>();
    const find = (x: number): number => {
      let r = x;
      while (parent.get(r) !== r) r = parent.get(r)!;
      parent.set(x, r);
      return r;
    };
    const union = (a: number, b: number) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent.set(ra, rb);
    };
    for (const p of papers) parent.set(p.id, p.id);

    for (const group of index.values()) {
      for (let i = 1; i < group.length; i++) union(group[0].id, group[i].id);
    }

    // --- pass 2: fuzzy title match among remaining roots ---
    const byKey = new Map<number, PaperRow>();
    for (const p of papers) if (find(p.id) === p.id) byKey.set(p.id, p);
    const roots = [...byKey.values()];

    // Bucket by first title token to keep comparisons cheap
    const buckets = new Map<string, PaperRow[]>();
    for (const p of roots) {
      const first = p.title_norm.split(' ')[0] || '#';
      const arr = buckets.get(first) || [];
      arr.push(p);
      buckets.set(first, arr);
    }

    let fuzzyMatches = 0;
    for (const bucket of buckets.values()) {
      for (let i = 0; i < bucket.length; i++) {
        for (let j = i + 1; j < bucket.length; j++) {
          const a = bucket[i];
          const b = bucket[j];
          if (find(a.id) !== find(b.id)) continue;
          if (a.title_norm === b.title_norm) continue; // already unioned
          const yearGap =
            a.year && b.year ? Math.abs(a.year - b.year) : 0;
          if (yearGap > 1) continue;
          if (titleSimilarity(a.title, b.title) >= 0.92) {
            union(a.id, b.id);
            fuzzyMatches++;
          }
        }
      }
    }

    // --- collapse clusters ---
    const groups = new Map<number, PaperRow[]>();
    for (const p of papers) {
      const root = find(p.id);
      const arr = groups.get(root) || [];
      arr.push(p);
      groups.set(root, arr);
    }

    let duplicates = 0;
    const sourceCounts: Record<string, number> = {};
    const keptIds: number[] = [];

    for (const group of groups.values()) {
      const sorted = [...group].sort((x, y) => richness(y) - richness(x) || x.id - y.id);
      const keep = sorted[0];
      keptIds.push(keep.id);
      for (const src of JSON.parse(keep.sources || '[]')) sourceCounts[src] = (sourceCounts[src] || 0) + 1;
      for (let i = 1; i < sorted.length; i++) {
        mergePapers(keep, sorted[i]);
        duplicates++;
      }
    }

    const unique = groups.size;
    ctx.log(`Merged ${duplicates} duplicate records into ${unique} unique papers`);

    return {
      summary: `${total} records → ${unique} unique papers (${duplicates} duplicates removed, ${fuzzyMatches} fuzzy title matches)`,
      detail: {
        totalRecords: total,
        uniquePapers: unique,
        duplicatesRemoved: duplicates,
        fuzzyTitleMatches: fuzzyMatches,
        survivingSources: sourceCounts,
        method: ['DOI/PMID/OpenAlex/S2/DBLP/arXiv id', 'normalised title', 'title similarity ≥ 0.92 within ±1 year'],
      },
    };
  },
};
