import { enabledSources } from '../../sources';
import { SourcePaper, SourceQuery } from '../../sources/base';
import { insertPaper } from './helpers';
import { StepDef, SourceRun, KeywordSet } from '../types';

/**
 * Step 2 — Discover papers.
 * Fans out to every selected source concurrently (2 queries per source max),
 * with per-source rate limiting and graceful failure: one broken source never
 * takes down the run.
 */

const flatten = (papers: SourcePaper[]): SourcePaper[] => papers;

export const discoverStep: StepDef = {
  no: 2,
  id: 'discover',
  name: 'Discover papers',
  description: 'Search multiple repositories concurrently.',
  async run(ctx) {
    const kw: KeywordSet = ctx.state.keywordSet;
    const selected = ctx.config.sources?.length
      ? enabledSources().filter(s => ctx.config.sources.includes(s.id))
      : enabledSources();

    const sourceQuery: SourceQuery = {
      question: ctx.question,
      queries: kw.queries,
      keywords: [...kw.keywords, ...kw.synonyms],
      limit: ctx.config.maxPerSource,
    };

    ctx.log(`Searching ${selected.length} sources concurrently…`);

    const runs: (SourceRun & { _papers: SourcePaper[] })[] = await Promise.all(
      selected.map(async adapter => {
        const started = Date.now();
        const queriesToRun = sourceQuery.queries.slice(0, 2);
        try {
          let collected: SourcePaper[] = [];
          let lastQuery = queriesToRun[0] || ctx.question;
          for (const q of queriesToRun) {
            lastQuery = q;
            const found = await adapter.search({ ...sourceQuery, queries: [q] });
            collected = collected.concat(found);
            if (collected.length >= ctx.config.maxPerSource) break;
          }
          collected = flatten(collected).slice(0, ctx.config.maxPerSource);
          return {
            source: adapter.id,
            label: adapter.label,
            query: lastQuery,
            count: collected.length,
            ms: Date.now() - started,
            ...(collected.length === 0 ? { error: 'no results' } : {}),
            _papers: collected,
          } as SourceRun & { _papers: SourcePaper[] };
        } catch (err) {
          return {
            source: adapter.id,
            label: adapter.label,
            query: queriesToRun[0] || ctx.question,
            count: 0,
            ms: Date.now() - started,
            error: err instanceof Error ? err.message : String(err),
            _papers: [],
          } as SourceRun & { _papers: SourcePaper[] };
        }
      })
    );

    // Persist every hit (dedup happens in step 3)
    let total = 0;
    for (const run of runs) {
      const papers = (run as any)._papers as SourcePaper[];
      for (const p of papers) {
        if (!p.title) continue;
        insertPaper(ctx.reviewId, p);
        total++;
      }
      ctx.log(
        `${run.label}: ${run.count} result${run.count === 1 ? '' : 's'}` +
          (run.error && run.count === 0 ? ` (${run.error})` : '') +
          ` in ${(run.ms / 1000).toFixed(1)}s`
      );
    }

    const cleanRuns: SourceRun[] = runs.map(({ _papers, ...rest }) => rest);
    const okSources = cleanRuns.filter(r => !r.error || r.count > 0).length;

    return {
      summary: `${total} records from ${okSources}/${cleanRuns.length} sources`,
      detail: { total, sources: cleanRuns, concurrent: true },
    };
  },
};
