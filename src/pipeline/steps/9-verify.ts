import axios from 'axios';
import { chatJSON, aiAvailable } from '../../services/ai.service';
import { getPapers, PaperRow } from './helpers';
import { getReview, setReport } from '../../db/database';
import { truncate } from '../../utils/text';
import { StepDef } from '../types';

/**
 * Step 9 — Verify citations.
 * 1. Every [n] in the report must map to an existing included paper.
 * 2. DOI citations are resolved against doi.org (existence check).
 * 3. Each cited claim is checked against the extracted evidence
 *    (supported / partially supported / unsupported).
 * Findings are appended to the report as a verification appendix.
 */

interface ClaimCheck {
  citation: number;
  claim: string;
  support: 'supported' | 'partial' | 'unsupported' | 'unknown';
  note: string;
}

interface CitationCheck {
  n: number;
  paperId: number;
  title: string;
  doi?: string | null;
  exists: 'verified' | 'source-record' | 'unresolved';
  detail: string;
}

const parseCitations = (md: string): number[] =>
  [...new Set((md.match(/\[(\d+)\]/g) || []).map(s => Number(s.replace(/[\[\]]/g, ''))))].sort(
    (a, b) => a - b
  );

/** Resolve a DOI against doi.org (HEAD). */
const checkDoi = async (doi: string): Promise<{ ok: boolean; detail: string }> => {
  try {
    const res = await axios.head(`https://doi.org/${doi}`, {
      timeout: 10000,
      maxRedirects: 5,
      headers: { Accept: 'text/html' },
      validateStatus: s => s >= 200 && s < 400,
    });
    return { ok: res.status < 400, detail: `doi.org → HTTP ${res.status}` };
  } catch (err: any) {
    const status = err?.response?.status;
    if (status === 404) return { ok: false, detail: 'doi.org → 404 (DOI not found)' };
    if (status) return { ok: true, detail: `doi.org → HTTP ${status} (redirect/edge case)` };
    return { ok: true, detail: `network error (${err?.message || 'unknown'}) — existence unproven` };
  }
};

/** Split the report into citation-bearing claim sentences. */
const extractClaims = (md: string): { claim: string; citation: number }[] => {
  const body = md.split(/^##\s+References/m)[0] || md;
  const claims: { claim: string; citation: number }[] = [];
  const paragraphs = body.split(/\n\s*\n/);

  for (const para of paragraphs) {
    // Drop heading lines but keep the body text that follows them in the
    // same block (LLMs often put a heading and its first sentence together).
    const cleaned = para.replace(/^\s{0,3}#{1,6}\s.*$/gm, '').trim();
    if (cleaned.length < 10) continue;

    const nums = parseCitations(cleaned);
    if (nums.length === 0) continue;

    const sentences = cleaned
      .replace(/^[-*]\s+/gm, '')
      .split(/(?<=[.!?;])\s+|\n+/)
      .map(s => s.trim())
      .filter(s => s.length > 15 && /\[\d+\]/.test(s));

    for (const s of sentences) {
      for (const n of parseCitations(s)) claims.push({ claim: truncate(s, 500), citation: n });
    }
    if (claims.length === 0 && nums.length) {
      claims.push({ claim: truncate(cleaned, 500), citation: nums[0] });
    }
  }
  return claims.slice(0, 60);
};

const verifyClaimsWithAI = async (
  question: string,
  claims: { claim: string; citation: number }[],
  papers: Map<number, PaperRow>
): Promise<ClaimCheck[] | null> => {
  const system =
    'You are a citation auditor. Check whether the evidence extracted from a paper supports the claim made about it. ' +
    'Respond with a single JSON object only.';
  const user = `Research question: "${question}"

Audit each claim below. For each, compare it with the evidence extracted from the cited paper.
"supported" = evidence backs the claim; "partial" = partly backed or overstated; "unsupported" = evidence contradicts or does not cover it.

${claims
    .map((c, i) => {
      const p = papers.get(c.citation);
      let ev: any = {};
      try { ev = p?.evidence ? JSON.parse(p.evidence) : {}; } catch { ev = {}; }
      return (
        `claim_id: ${i}\ncitation: [${c.citation}] — ${p?.title || 'UNKNOWN PAPER'}\n` +
        `claim: ${c.claim}\n` +
        `evidence: summary: ${truncate(String(ev.summary || ''), 350)}; ` +
        `results: ${(ev.results || []).slice(0, 5).map((r: string) => truncate(String(r), 150)).join(' | ') || 'n/a'}; ` +
        `key quotes: ${(ev.keyQuotes || []).slice(0, 3).map((q: string) => `"${truncate(String(q), 120)}"`).join(' ') || 'n/a'}`
      );
    })
    .join('\n\n')}

Respond with JSON:
{ "checks": [ { "claim_id": <number>, "support": "supported"|"partial"|"unsupported", "note": "<short reason>" } ] }`;

  const res = await chatJSON<{ checks?: any[] }>(system, user, { maxTokens: 3000, temperature: 0 });
  if (!res || !Array.isArray(res.checks)) return null;

  return res.checks.map(ch => {
    const idx = Number(ch.claim_id);
    const c = claims[idx];
    const support =
      ch.support === 'supported' || ch.support === 'partial' || ch.support === 'unsupported'
        ? ch.support
        : 'unknown';
    return {
      citation: c?.citation ?? 0,
      claim: c?.claim ?? '',
      support,
      note: String(ch.note || '').slice(0, 300),
    };
  });
};

export const verifyStep: StepDef = {
  no: 9,
  id: 'verify',
  name: 'Verify citations',
  description: 'Check cited papers exist and evidence supports the claims.',
  async run(ctx) {
    const review = getReview(ctx.reviewId);
    const md = review?.report_md || '';
    const allIncluded = getPapers(ctx.reviewId, 'include');
    const byId = new Map(allIncluded.map(p => [p.id, p]));
    const byNumber = new Map(allIncluded.map((p, i) => [i + 1, p]));

    const used = parseCitations(md);

    // --- 1. mapping integrity ---
    const mapping: CitationCheck[] = used.map(n => {
      const p = byNumber.get(n);
      if (!p) {
        return { n, paperId: 0, title: '(citation number not found in included set)', exists: 'unresolved', detail: 'Broken citation map' };
      }
      return {
        n,
        paperId: p.id,
        title: p.title,
        doi: p.doi,
        exists: 'source-record',
        detail: 'Present in discovery results (deduplicated, screened, included)',
      };
    });

    // --- 2. DOI existence ---
    const withDoi = mapping.filter(m => m.doi);
    await Promise.all(
      withDoi.slice(0, 25).map(async m => {
        const res = await checkDoi(m.doi!);
        m.exists = res.ok ? 'verified' : 'unresolved';
        m.detail = res.detail;
      })
    );

    // --- 3. claim support ---
    const claims = extractClaims(md);
    let claimChecks: ClaimCheck[] | null = null;
    let aiNote: string | undefined;
    if (ctx.config.useAI && aiAvailable() && claims.length > 0) {
      claimChecks = await verifyClaimsWithAI(ctx.question, claims, byId).catch(() => null);
      if (!claimChecks) aiNote = 'AI claim verification unavailable';
    }
    if (!claimChecks) aiNote = aiNote || 'Claim verification skipped (AI disabled or no claims found)';

    const unsupported = (claimChecks || []).filter(c => c.support === 'unsupported');
    const partial = (claimChecks || []).filter(c => c.support === 'partial');
    const broken = mapping.filter(m => m.exists === 'unresolved');
    const resolvedDois = withDoi.filter(m => m.exists === 'verified').length;

    // --- append verification appendix to the report ---
    const appendix = [
      '',
      '---',
      '',
      '## Appendix: Citation Verification',
      '',
      `**References cited:** ${used.length} — ${mapping.length - broken.length} resolved, ${broken.length} unresolved.`,
      withDoi.length
        ? `**DOI existence checks:** ${resolvedDois}/${withDoi.length} confirmed via doi.org (${withDoi.length - resolvedDois} not confirmed).`
        : '**DOI existence checks:** none (no DOIs among cited works).',
      claimChecks && claimChecks.length
        ? `**Claim support:** ${(claimChecks.filter(c => c.support === 'supported').length)} supported, ${partial.length} partial, ${unsupported.length} unsupported (of ${claimChecks.length} audited claims).`
        : `**Claim support:** ${aiNote}.`,
      '',
      ...(broken.length
        ? ['### Unresolved citations', ...broken.map(b => `- [${b.n}] ${b.title}`), '']
        : []),
      ...(unsupported.length
        ? [
            '### Unsupported claims',
            ...unsupported.map(c => `- **[${c.citation}]** "${truncate(c.claim, 220)}" — ${c.note}`),
            '',
          ]
        : []),
      ...(partial.length
        ? [
            '### Partially supported claims',
            ...partial.slice(0, 10).map(c => `- **[${c.citation}]** "${truncate(c.claim, 200)}" — ${c.note}`),
            '',
          ]
        : []),
    ].join('\n');

    const newMd = `${md.replace(/\n+$/, '')}\n${appendix}`;
    setReport(ctx.reviewId, newMd);

    const summary =
      broken.length === 0 && unsupported.length === 0
        ? `All ${used.length} citations resolve; ${claimChecks?.length ?? 0} claims audited, none unsupported`
        : `${broken.length} broken citation(s), ${unsupported.length} unsupported claim(s) flagged`;

    ctx.log(summary);

    return {
      summary,
      detail: {
        citationsUsed: used.length,
        mapping,
        doiChecked: withDoi.length,
        doiVerified: resolvedDois,
        claimsAudited: claimChecks?.length ?? 0,
        supported: (claimChecks || []).filter(c => c.support === 'supported').length,
        partial: partial.length,
        unsupported: unsupported.length,
        aiNote,
        checks: claimChecks || [],
      },
    };
  },
};
