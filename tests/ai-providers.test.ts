/**
 * Provider-layer tests against mock servers (no real API keys needed).
 * Run: npm run test:ai
 */
import http from 'node:http';
import { chatJSON, resetProviderCache, aiAvailable, aiStatus } from '../src/services/ai.service';

type Handler = (url: string, body: any, req: http.IncomingMessage, res: http.ServerResponse) => void;

const requests: { url: string; headers: any; body: any }[] = [];
let handler: Handler = () => {};

const server = http.createServer((req, res) => {
  let raw = '';
  req.on('data', c => (raw += c));
  req.on('end', () => {
    let body: any = {};
    try { body = raw ? JSON.parse(raw) : {}; } catch { body = { _raw: raw }; }
    requests.push({ url: req.url || '', headers: req.headers, body });
    res.setHeader('Content-Type', 'application/json');
    handler(req.url || '', body, req, res);
  });
});

const json = (res: http.ServerResponse, status: number, payload: any) => {
  res.statusCode = status;
  res.end(JSON.stringify(payload));
};

const openAIReply = (content: any) =>
  JSON.stringify({ model: 'mock-model', choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }] });

let pass = 0;
let fail = 0;
const check = (name: string, cond: boolean, extra = '') => {
  if (cond) { pass++; console.log(`  ✓ ${name}`); }
  else { fail++; console.log(`  ✗ ${name} ${extra}`); }
};

const fresh = () => { requests.length = 0; resetProviderCache(); };

(async () => {
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as any).port;
  const base = `http://127.0.0.1:${port}/v1`;

  process.env.AI_FILTER_ENABLED = 'true';
  process.env.OPENAI_API_KEY = 'test-key';
  process.env.OPENAI_MODEL = 'mock-gpt';
  process.env.OPENAI_BASE_URL = base;

  /* ---------- 1. plain OpenAI-compatible success ---------- */
  console.log('\n[1] OpenAI-compatible chat + JSON mode');
  handler = (url, body, _req, res) => {
    if (!url.endsWith('/chat/completions')) return json(res, 404, { error: 'not found' });
    json(res, 200, JSON.parse(openAIReply({ ok: true, saw_system: body.messages?.[0]?.role === 'system' })));
  };
  fresh();
  process.env.AI_PROVIDER = 'openai';
  const r1 = await chatJSON<{ ok: boolean; saw_system: boolean }>('system prompt', 'user prompt', { attempts: 1 });
  check('returns parsed JSON', r1?.ok === true && r1?.saw_system === true, JSON.stringify(r1));
  check('POSTs to /v1/chat/completions', requests[0]?.url === '/v1/chat/completions', requests[0]?.url);
  check('sends Bearer token', requests[0]?.headers?.authorization === 'Bearer test-key');
  check('requests json_object mode', requests[0]?.body?.response_format?.type === 'json_object');
  check('uses configured model', requests[0]?.body?.model === 'mock-gpt');

  /* ---------- 2. provider rejects response_format → adapts ---------- */
  console.log('\n[2] 400 on response_format → retry without JSON mode');
  handler = (url, body, _req, res) => {
    if (body.response_format) return json(res, 400, { error: { message: 'response_format json_object is not supported by this model' } });
    json(res, 200, JSON.parse(openAIReply({ adapted: true })));
  };
  fresh();
  const r2 = await chatJSON<{ adapted: boolean }>('s', 'u', { attempts: 1 });
  check('second attempt succeeds', r2?.adapted === true, JSON.stringify(r2));
  check('exactly 2 HTTP calls', requests.length === 2, String(requests.length));
  check('2nd call dropped response_format', !('response_format' in (requests[1]?.body || {})));

  /* ---------- 3. rate limit then success ---------- */
  console.log('\n[3] 429 → retry on same provider');
  let calls = 0;
  handler = (url, _body, _req, res) => {
    calls++;
    if (calls === 1) return json(res, 429, { error: 'rate limited' });
    json(res, 200, JSON.parse(openAIReply({ recovered: true })));
  };
  fresh();
  const r3 = await chatJSON<{ recovered: boolean }>('s', 'u', { attempts: 2 });
  check('recovers after 429', r3?.recovered === true, JSON.stringify(r3));

  /* ---------- 4. chain fallback: primary billing-dead → Gemini ---------- */
  console.log('\n[4] AI_PROVIDERS=openai,gemini → falls back to Gemini');
  const geminiSeen: any[] = [];
  handler = (url, body, req, res) => {
    if (url.includes(':generateContent')) {
      geminiSeen.push({ url, apiKey: req.headers['x-goog-api-key'], body });
      return json(res, 200, { candidates: [{ content: { parts: [{ text: JSON.stringify({ from: 'gemini' }) }] } }] });
    }
    json(res, 402, { error: { message: 'You need a subscription to access this API.' } });
  };
  fresh();
  process.env.AI_PROVIDERS = 'openai,gemini';
  delete process.env.AI_PROVIDER;
  process.env.GEMINI_API_KEY = 'gem-key';
  process.env.GEMINI_MODEL = 'mock-gemini';
  process.env.GEMINI_BASE_URL = `http://127.0.0.1:${port}/v1beta`;
  const r4 = await chatJSON<{ from: string }>('sys', 'usr', { attempts: 1 });
  check('gemini answered', r4?.from === 'gemini', JSON.stringify(r4));
  check('called :generateContent', /:generateContent$/.test(geminiSeen[0]?.url || ''), geminiSeen[0]?.url);
  check('sent x-goog-api-key', geminiSeen[0]?.apiKey === 'gem-key');
  check('has systemInstruction', typeof geminiSeen[0]?.body?.systemInstruction?.parts?.[0]?.text === 'string');
  check('asked for JSON mime type', geminiSeen[0]?.body?.generationConfig?.responseMimeType === 'application/json');
  check('mapped user message role', geminiSeen[0]?.body?.contents?.[0]?.role === 'user');

  /* ---------- 5. local llama.cpp / Ollama, no key ---------- */
  console.log('\n[5] Local OpenAI-compatible server (no API key)');
  handler = (url, body, _req, res) => {
    json(res, 200, {
      model: body.model,
      choices: [{ message: { content: JSON.stringify({ local: true, model: body.model }) } }],
    });
  };
  fresh();
  delete process.env.AI_PROVIDERS;
  process.env.AI_PROVIDER = 'llamacpp';
  process.env.LLAMACPP_BASE_URL = base;
  process.env.LLAMACPP_MODEL = 'qwen2.5-7b-instruct';
  const r5 = await chatJSON<{ local: boolean; model: string }>('s', 'u', { attempts: 1 });
  check('local model answered', r5?.local === true, JSON.stringify(r5));
  check('no Authorization header sent', !requests[0]?.headers?.authorization);
  check('uses LLAMACPP_MODEL', r5?.model === 'qwen2.5-7b-instruct');

  /* ---------- 6. availability / status reporting ---------- */
  console.log('\n[6] Availability + status');
  check('aiAvailable() true with provider configured', aiAvailable() === true);
  const status = aiStatus();
  check('status lists selected provider', status.providers.some(p => p.id === 'llamacpp'), JSON.stringify(status.providers));
  process.env.AI_FILTER_ENABLED = 'false';
  resetProviderCache();
  check('AI_FILTER_ENABLED=false disables everything', aiAvailable() === false);
  process.env.AI_FILTER_ENABLED = 'true';
  delete process.env.AI_PROVIDER;
  delete process.env.OPENAI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.LLAMACPP_BASE_URL;
  resetProviderCache();
  check('no keys → aiAvailable false', aiAvailable() === false, JSON.stringify(aiStatus().providers));

  server.close();
  console.log(`\nRESULT: ${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(err => {
  console.error('TEST HARNESS ERROR:', err);
  server.close();
  process.exit(2);
});
