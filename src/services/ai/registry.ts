import axios from 'axios';
import { AIProvider, openAICompatible, geminiProvider, ProviderError } from './providers';

/**
 * Provider registry + chain resolution.
 *
 * Selection (first match wins):
 *   1. AI_PROVIDERS=openai,gemini,ollama   — explicit ordered chain (comma list)
 *   2. AI_PROVIDER=openai                  — single explicit provider
 *   3. auto-detect                         — every configured provider, in
 *                                            canonical order; local runtimes
 *                                            (Ollama / llama.cpp) are probed
 *                                            only when nothing cloud-based is
 *                                            configured.
 *
 * `AI_FILTER_ENABLED=false` disables the whole AI layer (default: enabled).
 */

const PROVIDERS: Record<string, AIProvider> = {};
const register = (p: AIProvider) => (PROVIDERS[p.id] = p);

/* --- cloud / hosted, OpenAI-compatible --- */

register(
  openAICompatible({
    id: 'openai',
    label: 'OpenAI',
    defaultBaseUrl: 'https://api.openai.com/v1',
    defaultModel: 'gpt-4o-mini',
    env: { baseUrl: 'OPENAI_BASE_URL', apiKey: 'OPENAI_API_KEY', model: 'OPENAI_MODEL' },
    requiresKey: true,
  })
);

register(
  openAICompatible({
    id: 'xai',
    label: 'xAI (Grok)',
    defaultBaseUrl: 'https://api.x.ai/v1',
    defaultModel: 'grok-4',
    env: { baseUrl: 'XAI_BASE_URL', apiKey: 'XAI_API_KEY', model: 'XAI_MODEL' },
    requiresKey: true,
  })
);

register(geminiProvider());

register(
  openAICompatible({
    id: 'mistral',
    label: 'Mistral AI',
    defaultBaseUrl: 'https://api.mistral.ai/v1',
    defaultModel: 'mistral-small-latest',
    env: { baseUrl: 'MISTRAL_ENDPOINT', apiKey: 'MISTRAL_API_KEY', model: 'MISTRAL_MODEL' },
    requiresKey: true,
  })
);

// MISTRAL_ENDPOINT historically pointed at the full chat/completions URL;
// openAICompatible() strips a trailing /chat/completions automatically.

register(
  openAICompatible({
    id: 'groq',
    label: 'Groq',
    defaultBaseUrl: 'https://api.groq.com/openai/v1',
    defaultModel: 'llama-3.3-70b-versatile',
    env: { baseUrl: 'GROQ_BASE_URL', apiKey: 'GROQ_API_KEY', model: 'GROQ_MODEL' },
    requiresKey: true,
  })
);

register(
  openAICompatible({
    id: 'deepseek',
    label: 'DeepSeek',
    defaultBaseUrl: 'https://api.deepseek.com/v1',
    defaultModel: 'deepseek-chat',
    env: { baseUrl: 'DEEPSEEK_BASE_URL', apiKey: 'DEEPSEEK_API_KEY', model: 'DEEPSEEK_MODEL' },
    requiresKey: true,
  })
);

register(
  openAICompatible({
    id: 'openrouter',
    label: 'OpenRouter',
    defaultBaseUrl: 'https://openrouter.ai/api/v1',
    defaultModel: 'openai/gpt-4o-mini',
    env: { baseUrl: 'OPENROUTER_BASE_URL', apiKey: 'OPENROUTER_API_KEY', model: 'OPENROUTER_MODEL' },
    requiresKey: true,
  })
);

/* --- local runtimes (no key required) --- */

register(
  openAICompatible({
    id: 'ollama',
    label: 'Ollama (local)',
    defaultBaseUrl: 'http://localhost:11434/v1',
    defaultModel: 'llama3.1',
    env: { baseUrl: 'OLLAMA_BASE_URL', model: 'OLLAMA_MODEL' },
    requiresKey: false,
    local: true,
  })
);

register(
  openAICompatible({
    id: 'llamacpp',
    label: 'llama.cpp (local)',
    defaultBaseUrl: 'http://localhost:8080/v1',
    defaultModel: 'local-model',
    env: { baseUrl: 'LLAMACPP_BASE_URL', model: 'LLAMACPP_MODEL' },
    requiresKey: false,
    local: true,
  })
);

register(
  openAICompatible({
    id: 'lmstudio',
    label: 'LM Studio (local)',
    defaultBaseUrl: 'http://localhost:1234/v1',
    defaultModel: 'local-model',
    env: { baseUrl: 'LMSTUDIO_BASE_URL', model: 'LMSTUDIO_MODEL' },
    requiresKey: false,
    local: true,
  })
);

/* --- generic escape hatch --- */

register(
  openAICompatible({
    id: 'custom',
    label: 'Custom (OpenAI-compatible)',
    defaultBaseUrl: '',
    defaultModel: 'custom-model',
    env: { baseUrl: 'CUSTOM_AI_BASE_URL', apiKey: 'CUSTOM_AI_API_KEY', model: 'CUSTOM_AI_MODEL' },
    requiresKey: false,
  })
);

/* ------------------------------------------------------------------ */
/* Chain resolution                                                    */
/* ------------------------------------------------------------------ */

/** Canonical order used for auto-detection. */
export const PROVIDER_ORDER = [
  'openai',
  'xai',
  'gemini',
  'groq',
  'deepseek',
  'openrouter',
  'mistral',
  'ollama',
  'llamacpp',
  'lmstudio',
  'custom',
];

const LOCAL_IDS = new Set(['ollama', 'llamacpp', 'lmstudio']);

export const allProviders = (): AIProvider[] =>
  PROVIDER_ORDER.map(id => PROVIDERS[id]).filter(Boolean);

/** Master switch — AI is on unless explicitly disabled. */
export const aiMasterEnabled = (): boolean =>
  (process.env.AI_FILTER_ENABLED ?? 'true').toLowerCase() !== 'false';

const parseExplicit = (): string[] =>
  (process.env.AI_PROVIDERS || process.env.AI_PROVIDER || '')
    .split(',')
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);

/* Local runtime reachability cache (probed lazily, refreshed every 60s). */
const probeCache = new Map<string, { ok: boolean; at: number }>();

const probeLocal = async (provider: AIProvider): Promise<boolean> => {
  const cached = probeCache.get(provider.id);
  if (cached && Date.now() - cached.at < 60_000) return cached.ok;

  const base = (
    provider.id === 'ollama'
      ? process.env.OLLAMA_BASE_URL || 'http://localhost:11434/v1'
      : provider.id === 'llamacpp'
        ? process.env.LLAMACPP_BASE_URL || 'http://localhost:8080/v1'
        : process.env.LMSTUDIO_BASE_URL || 'http://localhost:1234/v1'
  ).replace(/\/+$/, '');

  let ok = false;
  try {
    await axios.get(`${base}/models`, { timeout: 1500, validateStatus: s => s < 500 });
    ok = true;
  } catch {
    ok = false;
  }
  probeCache.set(provider.id, { ok, at: Date.now() });
  return ok;
};

/**
 * Resolve the ordered provider chain to try for a request.
 * Local runtimes are probed only when they are explicitly selected or when no
 * cloud provider is configured (keeps fast paths fast).
 */
export const resolveChain = async (): Promise<AIProvider[]> => {
  if (!aiMasterEnabled()) return [];

  const explicit = parseExplicit();
  if (explicit.length) {
    const chain: AIProvider[] = [];
    for (const id of explicit) {
      const p = PROVIDERS[id];
      if (!p) {
        console.warn(`[ai] unknown provider "${id}" in AI_PROVIDER(S) — known: ${PROVIDER_ORDER.join(', ')}`);
        continue;
      }
      chain.push(p);
    }
    if (chain.length) return chain;
  }

  const configured = allProviders().filter(p => p.configured());
  const cloud = configured.filter(p => !LOCAL_IDS.has(p.id));
  if (cloud.length) return cloud;

  // Nothing cloud-based configured — probe local runtimes (Ollama/llama.cpp/LM
  // Studio are reachable at their default URLs even without env overrides)
  const locals: AIProvider[] = [];
  for (const p of allProviders().filter(p => LOCAL_IDS.has(p.id))) {
    if (await probeLocal(p)) locals.push(p);
  }
  return locals;
};

/** Synchronous view for UI badges: configured providers (local ones only if
 *  explicitly selected or their env override is set). */
export const configuredProviders = (): AIProvider[] => {
  const explicit = parseExplicit();
  const all = allProviders();
  if (explicit.length) return explicit.map(id => PROVIDERS[id]).filter(Boolean);
  return all.filter(p => p.configured());
};

export const getProvider = (id: string): AIProvider | undefined => PROVIDERS[id];

/** Human-readable summary for the UI / startup log. */
export const describeProviders = (): { id: string; label: string; model: string }[] =>
  configuredProviders().map(p => ({ id: p.id, label: p.label, model: p.model() }));

/** True when a local runtime (Ollama / llama.cpp / LM Studio) answered a probe. */
export const localRuntimeReachable = (): boolean => {
  for (const [id, v] of probeCache) {
    if (LOCAL_IDS.has(id) && v.ok) return true;
  }
  return false;
};

/**
 * Startup warm-up: resolve the chain, probe local runtimes if relevant,
 * and log what is active. Safe to call multiple times.
 */
export const warmupAI = async (): Promise<void> => {
  if (!aiMasterEnabled()) {
    console.log('AI layer DISABLED (AI_FILTER_ENABLED=false)');
    return;
  }
  try {
    const chain = await resolveChain();
    if (!chain.length) {
      console.log('AI layer: no provider configured — heuristic fallbacks will be used');
      return;
    }
    console.log(
      `AI chain: ${chain.map(p => `${p.label} (${p.model()})`).join(' → ')}`
    );
    const local = chain.find(p => LOCAL_IDS.has(p.id));
    if (local) {
      const ok = probeCache.get(local.id)?.ok;
      console.log(ok ? `Local runtime ${local.label} reachable` : `Local runtime ${local.label} NOT reachable`);
    }
  } catch (err) {
    console.error('AI warm-up failed:', err instanceof Error ? err.message : err);
  }
};

export { ProviderError };
export type { AIProvider };
export type { ChatParams, ChatResult, ChatMessage } from './providers';
