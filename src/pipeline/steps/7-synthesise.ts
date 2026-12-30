import { chatJSON, aiAvailable } from '../../services/ai.service';
import { getPapers, updatePapersBulk, setSynthesis, PaperRow } from './helpers';
import { truncate } from '../../utils/text';
import { StepDef } from '../types';

/**
 * Step 7 — Synthesise findings.
 * Groups included studies into themes, compares their findings, records
 * disagreements between studies, and proposes research gaps. AI-driven with a
 * single-cluster deterministic fallback.
 */

export interface Theme {
  name: string;
  overview: string;
  paperIds: number[];
  findings: string[];
  disagreements: { topic: string; positions: string[] }[];
}

export interface SynthesisData {
  themes: Theme[];
  crossCutting: string;
  researchGaps: { gap: string; support: string }[];
  methodologicalNotes: string;
  method: 'llm' | 'heuristic';
}

interface EvidenceLine {
  id: number;
  title: string;
  year?: number;
  evidence: any;
}

const evidenceLines = (papers: PaperRow[]): EvidenceLine[] =>
  papers.map(p => {
    let ev: any = {};
    try {
      ev = p.evidence ? JSON.parse(p.evidence) : {};
    } catch {
      ev = {};
    }
    return {
      id: p.id,
      title: p.title,
      year: p.year ?? undefined,
      evidence: {
        summary: ev.summary || truncate(p.abstract, 300),
        methodology: ev.methodology || 'Not reported',
        results: ev.results || [],
        limitations: ev.limitations || [],
      },
    };
  });

const llmSynthesis = async (question: string, lines: EvidenceLine[]): Promise<SynthesisData | null> => {
  const system =
    'You are a systematic-review synthesist. Base the synthesis strictly on the supplied evidence. ' +
    'Respond with a single JSON object only.';
  const user = `Research question: "${question}"

Evidence from ${lines.length} included studies (paper id → extracted evidence):
${lines
  .map(
    l =>
      `id: ${l.id} | ${l.title} (${l.year ?? 'n/a'})\n` +
      `summary: ${truncate(String(l.evidence.summary), 400)}\n` +
      `methodology: ${truncate(String(l.evidence.methodology), 250)}\n` +
      `results: ${(l.evidence.results || []).slice(0, 5).map((r: string) => `- ${truncate(String(r), 200)}`).join(' ') || 'n/a'}\n` +
      `limitations: ${(l.evidence.limitations || []).slice(0, 4).map((r: string) => `- ${truncate(String(r), 160)}`).join(' ') || 'n/a'}`
  )
  .join('\n\n')}

Respond with JSON:
{
  "themes": [
    {
      "name": "short theme name",
      "overview": "2-4 sentences",
      "paper_ids": [/* the ids belonging to this theme */],
      "findings": ["3-6 findings observed across these studies"],
      "disagreements": [ { "topic": "what conflicts", "positions": ["study A view", "study B view"] } ]
    }
  ],
  "cross_cutting": "3-5 sentences on patterns spanning all themes",
  "research_gaps": [ { "gap": "specific gap", "support": "which study ids suggest this" } ],
  "methodological_notes": "2-4 sentences on methodological strengths/weaknesses across studies"
}
Every included paper id must appear in exactly one theme.`;

  const res = await chatJSON<any>(system, user, { maxTokens: 3500, temperature: 0.3 });
  if (!res || !Array.isArray(res.themes) || res.themes.length === 0) return null;

  const validIds = new Set(lines.map(l => l.id));
  const themes: Theme[] = res.themes.map((t: any) => ({
    name: String(t.name || 'Untitled theme'),
    overview: String(t.overview || ''),
    paperIds: (Array.isArray(t.paper_ids) ? t.paper_ids : [])
      .map(Number)
      .filter((n: number) => validIds.has(n)),
    findings: (Array.isArray(t.findings) ? t.findings : []).map(String),
    disagreements: (Array.isArray(t.disagreements) ? t.disagreements : []).map((d: any) => ({
      topic: String(d.topic || ''),
      positions: (Array.isArray(d.positions) ? d.positions : []).map(String),
    })),
  }));

  // Safety net: any paper not assigned lands in an "Other" theme
  const assigned = new Set(themes.flatMap(t => t.paperIds));
  const missing = lines.filter(l => !assigned.has(l.id)).map(l => l.id);
  if (missing.length) {
    themes.push({
      name: 'Other studies',
      overview: 'Studies that did not fit the main themes.',
      paperIds: missing,
      findings: [],
      disagreements: [],
    });
  }

  return {
    themes,
    crossCutting: String(res.cross_cutting || ''),
    researchGaps: (Array.isArray(res.research_gaps) ? res.research_gaps : []).map((g: any) => ({
      gap: String(g.gap || ''),
      support: String(g.support || ''),
    })),
    methodologicalNotes: String(res.methodological_notes || ''),
    method: 'llm',
  };
};

/**
 * Deterministic fallback: greedy agglomerative clustering over the token sets
 * of titles + extracted summaries, so themes exist even when AI is off.
 */
const heuristicSynthesis = (question: string, lines: EvidenceLine[]): SynthesisData => {
  const tokenSets = lines.map(l =>
    new Set(
      `${l.title} ${l.evidence.summary || ''}`.toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter(t => t.length > 3)
    )
  );

  const jac = (a: Set<string>, b: Set<string>): number => {
    if (!a.size || !b.size) return 0;
    let inter = 0;
    for (const t of a) if (b.has(t)) inter++;
    return inter / (a.size + b.size - inter);
  };

  // clusters: arrays of line indices
  let clusters: number[][] = lines.map((_, i) => [i]);
  let merged = true;
  while (merged) {
    merged = false;
    outer: for (let i = 0; i < clusters.length; i++) {
      for (let j = i + 1; j < clusters.length; j++) {
        const centroidOf = (idxs: number[]) => {
          const set = new Set<string>();
          for (const k of idxs) for (const t of tokenSets[k]) set.add(t);
          return set;
        };
        const sim = jac(centroidOf(clusters[i]), centroidOf(clusters[j]));
        if (sim >= 0.16) {
          clusters[i] = [...clusters[i], ...clusters[j]];
          clusters.splice(j, 1);
          merged = true;
          break outer;
        }
      }
    }
  }

  const themes: Theme[] = clusters.map((idxs, ti) => {
    // most frequent tokens across the cluster = theme signal
    const freq = new Map<string, number>();
    for (const k of idxs) for (const t of tokenSets[k]) freq.set(t, (freq.get(t) || 0) + 1);
    const top = [...freq.entries()]
      .filter(([, n]) => n > 1 || idxs.length === 1)
      .sort((a, b) => b[1] - a[1])
      .map(([t]) => t)
      .slice(0, 4);

    return {
      name: top.slice(0, 3).join(', ') || `Theme ${ti + 1}`,
      overview:
        `${idxs.length} included ${idxs.length === 1 ? 'study' : 'studies'} clustered by shared topical vocabulary ` +
        `(${top.slice(0, 6).join(', ') || 'n/a'}).`,
      paperIds: idxs.map(k => lines[k].id),
      findings: idxs.flatMap(k => (lines[k].evidence.results || []).slice(0, 1)).slice(0, 6),
      disagreements: [],
    };
  });

  return {
    themes,
    crossCutting:
      `Automatic clustering grouped ${lines.length} studies into ${themes.length} theme(s). ` +
      'Enable AI synthesis for comparative analysis, disagreements and research gaps.',
    researchGaps: [],
    methodologicalNotes: 'AI synthesis unavailable — clustering is vocabulary-based, not analytical.',
    method: 'heuristic',
  };
};

export const synthesiseStep: StepDef = {
  no: 7,
  id: 'synthesise',
  name: 'Synthesise findings',
  description: 'Group related studies, compare findings and identify disagreements.',
  async run(ctx) {
    const included = getPapers(ctx.reviewId, 'include');
    if (included.length === 0) {
      const empty: SynthesisData = {
        themes: [], crossCutting: '', researchGaps: [], methodologicalNotes: '', method: 'heuristic',
      };
      setSynthesis(ctx.reviewId, empty);
      return { summary: 'No included studies to synthesise', detail: empty };
    }

    const lines = evidenceLines(included);

    let synthesis: SynthesisData | null = null;
    if (ctx.config.useAI && aiAvailable()) {
      synthesis = await llmSynthesis(ctx.question, lines).catch(() => null);
    }

    if (!synthesis) {
      synthesis = heuristicSynthesis(ctx.question, lines);
    }

    // Persist the theme back onto each paper
    const themeOf = new Map<number, string>();
    for (const t of synthesis.themes) for (const id of t.paperIds) themeOf.set(id, t.name);
    updatePapersBulk(
      [...themeOf.entries()].map(([id, theme]) => ({ id, patch: { theme } }))
    );

    setSynthesis(ctx.reviewId, synthesis);

    const totalDisagreements = synthesis.themes.reduce((n, t) => n + t.disagreements.length, 0);
    ctx.log(
      `Synthesis: ${synthesis.themes.length} themes, ${synthesis.researchGaps.length} gaps, ${totalDisagreements} disagreements`
    );

    return {
      summary:
        `${synthesis.themes.length} themes, ${synthesis.researchGaps.length} research gaps, ` +
        `${totalDisagreements} disagreements (${synthesis.method === 'llm' ? 'AI' : 'heuristic'})`,
      detail: synthesis,
    };
  },
};
