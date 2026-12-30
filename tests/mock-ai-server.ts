/**
 * Mock OpenAI-compatible server used to exercise every AI stage of the
 * review pipeline without a real API key.
 * Run: npx tsx data/tmp/mock-ai-server.ts 8099
 */
import http from 'node:http';

const port = Number(process.argv[2] || 8099);

const reply = (content: any) =>
  JSON.stringify({
    model: 'mock-llm',
    choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }],
  });

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', c => (raw += c));
  req.on('end', () => {
    const body = raw ? JSON.parse(raw) : {};
    const user = (body.messages || []).map((m: any) => m.content).join('\n');
    const system = (body.messages || []).find((m: any) => m.role === 'system')?.content || '';

    let payload: any;

    if (/decisions/.test(user) && /Screen these papers/.test(user)) {
      const ids = [...user.matchAll(/\bid: (\d+)/g)].map(m => Number(m[1]));
      payload = {
        decisions: ids.map((id, i) => ({
          id,
          decision: i % 5 === 4 ? 'exclude' : 'include',
          score: i % 5 === 4 ? 0.2 : 0.85,
          reason: i % 5 === 4 ? 'mock: off-topic aspect' : 'mock: directly addresses the question',
        })),
      };
    } else if (/Extract research evidence/.test(user)) {
      payload = {
        methodology: 'Mock methodology: randomised controlled simulation with 40 participants.',
        dataset: 'Mock dataset: 12k annotated samples from three centres.',
        results: ['Mock result: 12% improvement over baseline (p<0.01).', 'Mock result: latency reduced by 30%.'],
        contributions: ['Mock contribution: a novel evaluation protocol.'],
        limitations: ['Mock limitation: single-site sample.'],
        keyQuotes: ['"we observe a consistent improvement across sites"'],
        summary: 'Mock summary of the study design and findings.',
      };
    } else if (/search strategy|inclusion_criteria/.test(user)) {
      payload = {
        keywords: ['retrieval augmented generation', 'factual consistency', 'medical question answering'],
        synonyms: ['RAG', 'hallucination mitigation', 'clinical QA'],
        queries: [
          '"retrieval augmented generation" AND "factual consistency"',
          'RAG clinical question answering',
        ],
        inclusion_criteria: ['Studies evaluating RAG for medical QA'],
        exclusion_criteria: ['Studies without an evaluation'],
      };
    } else if (/Write a systematic literature review/.test(user)) {
      payload = {
        review: [
          '# Literature Review: mock question',
          '',
          '## Abstract',
          'Mock abstract citing [1] and [2].',
          '',
          '## 1. Introduction',
          'Mock introduction.',
          '',
          '## 2. Search Strategy',
          'Mock search strategy.',
          '',
          '## 3. Study Selection',
          'Mock selection numbers.',
          '',
          '## 4. Thematic Synthesis',
          '### Mock theme A',
          'Study [1] reports improvements; study [2] partially agrees [1][2].',
          'A disagreement exists on effect size [1] versus [2].',
          '',
          '## 5. Methodological Assessment',
          'Mock assessment.',
          '',
          '## 6. Disagreements and Conflicting Evidence',
          'Mock disagreement paragraph [1].',
          '',
          '## 7. Research Gaps and Future Directions',
          'Mock gaps [2].',
          '',
          '## 8. Conclusion',
          'Mock conclusion [1][2].',
          '',
          '## References',
          '[1] Mock Author One. **Mock Paper One**. 2024.',
          '[2] Mock Author Two. **Mock Paper Two**. 2023.',
        ].join('\n'),
      };
    } else if (/citation auditor|Audit each claim/.test(system + user)) {
      const claimIds = [...user.matchAll(/\bclaim_id: (\d+)/g)].map(m => Number(m[1]));
      payload = {
        checks: claimIds.map((id, i) => ({
          claim_id: id,
          support: i === 0 ? 'partial' : 'supported',
          note: 'mock audit note',
        })),
      };
    } else if (/synthesist|included studies/.test(system + user)) {
      const ids = [...user.matchAll(/\bid: (\d+)/g)].map(m => Number(m[1]));
      const half = Math.max(1, Math.ceil(ids.length / 2));
      payload = {
        themes: [
          {
            name: 'Mock theme A',
            overview: 'Studies grouped by mock vocabulary overlap.',
            paper_ids: ids.slice(0, half),
            findings: ['Mock cross-study finding 1.'],
            disagreements: [{ topic: 'Effect size', positions: ['paper 1 reports +12%', 'paper 2 reports +4%'] }],
          },
          {
            name: 'Mock theme B',
            overview: 'Remaining studies.',
            paper_ids: ids.slice(half),
            findings: ['Mock cross-study finding 2.'],
            disagreements: [],
          },
        ],
        cross_cutting: 'Mock cross-cutting analysis spanning all studies.',
        research_gaps: [{ gap: 'No longitudinal evaluation exists.', support: 'all study ids' }],
        methodological_notes: 'Mock methodological note.',
      };
    } else {
      payload = { ok: true, echo: user.slice(0, 80) };
    }

    res.setHeader('Content-Type', 'application/json');
    res.end(reply(payload));
  });
});

server.listen(port, '127.0.0.1', () => console.log(`mock AI listening on http://127.0.0.1:${port}/v1`));
