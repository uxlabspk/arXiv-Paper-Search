import { chatJSON, aiAvailable } from '../../services/ai.service';
import { getPapers, setReport, PaperRow } from './helpers';
import { getSynthesis } from '../../db/database';
import { truncate } from '../../utils/text';
import { StepDef, KeywordSet, ReviewConfig } from '../types';
import { SynthesisData } from './7-synthesise';

/**
 * Step 8 — Generate the literature review.
 * Produces a structured Markdown document with numbered, traceable citations
 * ([n] → included paper). The citation map is persisted so step 9 can verify
 * every reference. AI-drafted with a deterministic template fallback.
 */

export interface CitationEntry {
  n: number;
  paperId: number;
  title: string;
  authors: string;
  year?: number;
  venue?: string;
  doi?: string | null;
  url?: string | null;
}

const buildCitations = (papers: PaperRow[]): CitationEntry[] =>
  papers.map((p, i) => ({
    n: i + 1,
    paperId: p.id,
    title: p.title,
    authors: p.authors,
    year: p.year ?? undefined,
    venue: p.venue ?? undefined,
    doi: p.doi,
    url: p.url,
  }));

const referenceList = (cites: CitationEntry[]): string =>
  cites
    .map(
      c =>
        `[${c.n}] ${c.authors ? c.authors + '. ' : ''}**${c.title}**. ` +
        (c.year ? `${c.year}. ` : '') +
        (c.venue ? `${c.venue}. ` : '') +
        (c.doi ? `https://doi.org/${c.doi}` : c.url || '')
    )
    .join('\n');

const llmReview = async (
  question: string,
  kw: KeywordSet,
  config: ReviewConfig,
  papers: PaperRow[],
  cites: CitationEntry[],
  synthesis: SynthesisData | null
): Promise<string | null> => {
  const system =
    'You are an expert academic writer producing a systematic literature review. ' +
    'Use ONLY the supplied evidence and cite it with the exact [n] markers given. ' +
    'Never invent papers, results or citations. ' +
    'Respond with a single JSON object: {"review": "<the full review as Markdown text>"} and nothing else.';
  const user = `Write a systematic literature review answering:

"${question}"

Search strategy: keywords: ${kw.keywords.slice(0, 12).join(', ')}${kw.synonyms.length ? `; synonyms: ${kw.synonyms.slice(0, 12).join(', ')}` : ''}

Inclusion criteria: ${kw.inclusionCriteria.join('; ') || 'n/a'}

Included studies (cite with [n]):
${papers
  .map((p, i) => {
    let ev: any = {};
    try { ev = p.evidence ? JSON.parse(p.evidence) : {}; } catch { ev = {}; }
    return (
      `[${i + 1}] ${p.title} (${p.year ?? 'n/a'})${p.venue ? `, ${p.venue}` : ''}\n` +
      `  methodology: ${truncate(String(ev.methodology || 'Not reported'), 300)}\n` +
      `  results: ${(ev.results || []).slice(0, 5).map((r: string) => truncate(String(r), 180)).join(' | ') || 'n/a'}\n` +
      `  limitations: ${(ev.limitations || []).slice(0, 3).map((r: string) => truncate(String(r), 150)).join(' | ') || 'n/a'}`
    );
  })
  .join('\n')}

${
  synthesis
    ? `Prior synthesis:
Themes: ${synthesis.themes.map(t => `${t.name} [${t.paperIds.map(id => cites.find(c => c.paperId === id)?.n).filter(Boolean).join(',')}]`).join('; ')}
Cross-cutting: ${truncate(synthesis.crossCutting, 600)}
Research gaps: ${synthesis.researchGaps.map(g => g.gap).join(' | ') || 'n/a'}
Disagreements: ${synthesis.themes.flatMap(t => t.disagreements.map(d => d.topic)).join(' | ') || 'n/a'}`
    : ''
}

Required structure (Markdown headings, ${config.maxInclude} studies max):
# Literature Review: ${question}
## Abstract
## 1. Introduction
## 2. Search Strategy (sources searched, keywords, inclusion/exclusion)
## 3. Study Selection (how many found, deduplicated, included)
## 4. Thematic Synthesis (use ### subheadings per theme; compare findings and cite studies inline like [3], [5])
## 5. Methodological Assessment (strengths, limitations of the evidence base)
## 6. Disagreements and Conflicting Evidence
## 7. Research Gaps and Future Directions
## 8. Conclusion
## References (use exactly the numbered list supplied below — do not add, drop or renumber)

Cite every claim about a study with its [n]. Every [n] used in the text must be one of: ${cites.map(c => c.n).join(', ')}.

References (verbatim, ready to paste):
${referenceList(cites)}`;

  const md = await chatJSON<{ review?: string } | string>(
    system,
    user,
    { maxTokens: 7000, temperature: 0.4, attempts: 2 }
  ).catch(() => null);

  if (!md) return null;
  const text = typeof md === 'string' ? md : md.review;
  if (!text || text.length < 400) return null;
  return text.replace(/^```(?:markdown)?\s*/i, '').replace(/\s*```$/, '').trim();
};

const heuristicReview = (
  question: string,
  kw: KeywordSet,
  papers: PaperRow[],
  cites: CitationEntry[],
  synthesis: SynthesisData | null
): string => {
  const byTheme = new Map<string, CitationEntry[]>();
  for (const c of cites) {
    const p = papers.find(pp => pp.id === c.paperId)!;
    const key = p.theme || 'Other studies';
    const arr = byTheme.get(key) || [];
    arr.push(c);
    byTheme.set(key, arr);
  }

  const sections = [...byTheme.entries()]
    .map(([theme, list]) => {
      const rows = list
        .map(c => {
          const p = papers.find(pp => pp.id === c.paperId)!;
          let ev: any = {};
          try { ev = p.evidence ? JSON.parse(p.evidence) : {}; } catch { ev = {}; }
          const findings = (ev.results || []).slice(0, 3).map((r: string) => `- ${r}`).join('\n');
          return `### [${c.n}] ${c.title} (${c.year ?? 'n/a'})\n${findings || '- No extracted results'}`;
        })
        .join('\n\n');
      return `### Theme: ${theme}\n\n${rows}`;
    })
    .join('\n\n');

  return `# Literature Review: ${question}

## Abstract
This review screened ${papers.length} studies retrieved from the configured academic sources
using the keywords: ${kw.keywords.slice(0, 10).join(', ')}.

## 1. Introduction
The review addresses: "${question}".

## 2. Search Strategy
Keywords: ${kw.keywords.join(', ')}.
Synonyms: ${kw.synonyms.join(', ') || 'n/a'}.
Queries: ${kw.queries.map(q => `\`${q}\``).join('; ')}.

## 3. Study Selection
${papers.length} studies were included after deduplication and relevance screening.

## 4. Thematic Synthesis
${synthesis?.crossCutting || 'AI synthesis was unavailable for this run.'}

${sections}

## 5. Methodological Assessment
${synthesis?.methodologicalNotes || 'Not assessed (AI synthesis unavailable).'}

## 6. Disagreements and Conflicting Evidence
${
  synthesis?.themes.flatMap(t => t.disagreements).length
    ? synthesis.themes
        .flatMap(t => t.disagreements)
        .map(d => `- **${d.topic}:** ${d.positions.join(' vs ')}`)
        .join('\n')
    : 'No explicit disagreements identified.'
}

## 7. Research Gaps and Future Directions
${
  synthesis?.researchGaps.length
    ? synthesis.researchGaps.map(g => `- ${g.gap} _(${g.support})_`).join('\n')
    : 'Not identified (AI synthesis unavailable).'
}

## 8. Conclusion
${papers.length} studies were synthesised; see thematic sections above.

## References
${referenceList(cites)}
`;
};

export const reviewStep: StepDef = {
  no: 8,
  id: 'review',
  name: 'Generate literature review',
  description: 'Produce a structured document with traceable citations and research gaps.',
  async run(ctx) {
    const papers = getPapers(ctx.reviewId, 'include');
    if (papers.length === 0) {
      const md = `# Literature Review: ${ctx.question}\n\n_No studies passed screening, so no review could be generated._\n`;
      setReport(ctx.reviewId, md);
      return { summary: 'No included studies — empty review generated', detail: { citations: 0, method: 'none' } };
    }

    const kw: KeywordSet = ctx.state.keywordSet;
    const synthesis = getSynthesis(ctx.reviewId) as SynthesisData | null;
    const cites = buildCitations(papers);

    let md: string | null = null;
    let method = 'heuristic';
    if (ctx.config.useAI && aiAvailable()) {
      md = await llmReview(ctx.question, kw, ctx.config, papers, cites, synthesis).catch(() => null);
      if (md) method = 'llm';
    }
    if (!md) md = heuristicReview(ctx.question, kw, papers, cites, synthesis);

    setReport(ctx.reviewId, md);

    // Persist citation map for the verification step
    const used = [...new Set((md.match(/\[(\d+)\]/g) || []).map(s => Number(s.replace(/[\[\]]/g, ''))))]
      .sort((a, b) => a - b);
    const valid = new Set(cites.map(c => c.n));
    const unknown = used.filter(n => !valid.has(n));

    ctx.log(`Review generated with ${used.length} distinct citations${unknown.length ? `, ${unknown.length} unknown!` : ''}`);

    return {
      summary: `${method === 'llm' ? 'AI-drafted' : 'templated'} review, ${used.length} citations, ${md.length} chars`,
      detail: {
        method,
        chars: md.length,
        citations: cites,
        usedCitations: used,
        unknownCitations: unknown,
        words: md.split(/\s+/).length,
      },
    };
  },
};
