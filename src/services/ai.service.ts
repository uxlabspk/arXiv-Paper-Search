import { Paper } from './arxiv.service';
import {
  resolveChain,
  configuredProviders,
  describeProviders,
  aiMasterEnabled,
  localRuntimeReachable,
  warmupAI,
  ProviderError,
} from './ai/registry';
import type { AIProvider, ChatMessage, ChatResult } from './ai/providers';

/**
 * AI facade used by both the quick-search filter and the systematic-review
 * pipeline. All requests go through the provider chain in `ai/registry.ts`,
 * so OpenAI, Grok, Gemini, Groq, DeepSeek, OpenRouter, Mistral, Ollama,
 * llama.cpp, LM Studio or any OpenAI-compatible gateway can be used — with
 * automatic fallback to the next configured provider.
 *
 * Every entry point degrades gracefully: when AI is unavailable the caller
 * gets `null` / a fail-open result and uses its deterministic heuristic.
 */

interface AIConfig {
  apiKey: string;
  model: string;
  endpoint: string;
  enabled: boolean;
}

interface AIResponse {
  output: string;
  approved: boolean;
  reason?: string;
}

/* ------------------------------------------------------------------ */
/* Chain helpers                                                       */
/* ------------------------------------------------------------------ */

/** Cached chain so a request doesn't re-resolve on every call. */
let chainCache: { at: number; chain: AIProvider[] } | null = null;
const CHAIN_TTL_MS = 15_000;

const getChain = async (fresh = false): Promise<AIProvider[]> => {
  if (!fresh && chainCache && Date.now() - chainCache.at < CHAIN_TTL_MS) return chainCache.chain;
  const chain = await resolveChain();
  chainCache = { at: Date.now(), chain };
  return chain;
};

/** Drop the cached chain (used after env changes / warm-up). */
export const resetProviderCache = (): void => {
  chainCache = null;
};

/**
 * True when the AI layer can serve requests: master switch on and at least
 * one provider configured (or a reachable local runtime).
 */
export const aiAvailable = (): boolean => {
  if (!aiMasterEnabled()) return false;
  const configured = configuredProviders();
  const hasNonLocal = configured.some(p => p.id !== 'ollama' && p.id !== 'llamacpp' && p.id !== 'lmstudio');
  if (hasNonLocal) return true;
  // local runtime configured via env / explicit selection, or probed OK at startup
  return configured.length > 0 || localRuntimeReachable();
};

/** Status for the UI / startup log. */
export const aiStatus = (): { enabled: boolean; providers: { id: string; label: string; model: string }[] } => ({
  enabled: aiAvailable(),
  providers: describeProviders(),
});

/** Check if AI filtering is enabled (kept for existing callers/views). */
export const isAIEnabled = (): boolean => aiAvailable();

/* ------------------------------------------------------------------ */
/* Generic JSON chat used by the review pipeline                        */
/* ------------------------------------------------------------------ */

export interface ChatOptions {
  maxTokens?: number;
  temperature?: number;
  /** Retries per provider. */
  attempts?: number;
  timeoutMs?: number;
}

/**
 * Single-turn JSON chat completion across the configured provider chain.
 * Returns `null` when AI is disabled/unconfigured or every attempt failed —
 * callers fall back to deterministic heuristics.
 */
export const chatJSON = async <T = any>(
  system: string,
  user: string,
  options: ChatOptions = {}
): Promise<T | null> => {
  if (!aiMasterEnabled()) return null;

  const { maxTokens = 2500, temperature = 0.2, attempts = 2, timeoutMs = 90000 } = options;
  const chain = await getChain();
  if (!chain.length) return null;

  const messages: ChatMessage[] = [
    { role: 'system', content: system },
    { role: 'user', content: user },
  ];

  for (const provider of chain) {
    for (let attempt = 0; attempt < attempts; attempt++) {
      try {
        const res = await provider.chat({ messages, temperature, maxTokens, json: true, timeoutMs });
        const parsed = parseLooseJSON<T>(res.content);
        if (parsed !== null) return parsed;
        // Unparseable output — worth one more try on this provider
        console.warn(`[ai] ${provider.id} returned unparseable JSON (attempt ${attempt + 1})`);
      } catch (err) {
        const pe = err as ProviderError;
        const label = pe instanceof ProviderError ? `${pe.kind}${pe.status ? `/${pe.status}` : ''}` : 'error';
        console.warn(`[ai] ${provider.id} failed (${label}): ${pe.message?.slice(0, 160)}`);
        if (pe instanceof ProviderError && !pe.retryable) break; // next provider
        if (attempt === attempts - 1) break;
        await new Promise(r => setTimeout(r, 500 * 2 ** attempt));
      }
    }
  }
  return null;
};

/* ------------------------------------------------------------------ */
/* Quick-search relevance filter (fail-open)                           */
/* ------------------------------------------------------------------ */

/**
 * Checks if a paper should be approved by AI based on the user's query.
 * Fails open: any AI error approves the paper so results are never blocked.
 */
export const checkPaperWithAI = async (
  paper: Paper,
  query: string,
  _config: Partial<AIConfig> = {}
): Promise<AIResponse> => {
  if (!aiAvailable()) {
    return { output: 'AI filtering disabled or no AI provider configured', approved: true };
  }

  const prompt = `You are an academic paper relevance filter. Determine if this arXiv paper is relevant to the user's search query.

User's search query: "${query}"

Paper details:
- Title: ${paper.title}
- Authors: ${paper.authors}
- Abstract: ${paper.abstract}
- Published Date: ${paper.date}

Respond with ONLY a JSON object:
{ "approved": true/false, "reason": "brief explanation of your decision" }

Be strict but fair. Only approve papers that are genuinely relevant.`;

  try {
    const parsed = await chatJSON<{ approved?: boolean; reason?: string }>(
      'You are an academic paper relevance filter. Respond with a single JSON object only.',
      prompt,
      { maxTokens: 500, temperature: 0.3, attempts: 1, timeoutMs: 30000 }
    );

    if (parsed) {
      return {
        output: parsed.reason || 'AI approved the paper',
        approved: parsed.approved === true,
        reason: parsed.reason,
      };
    }

    // Fail-open: no usable AI answer
    return {
      output: 'AI evaluation unavailable — failing open',
      approved: true,
      reason: 'AI unavailable - failing open',
    };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : 'Unknown AI error';
    console.error('AI evaluation error:', errorMessage);
    return {
      output: `AI evaluation failed: ${errorMessage}`,
      approved: true, // Fail-open
      reason: 'AI service error - failing open',
    };
  }
};

/**
 * Filter an array of papers through AI evaluation (parallel).
 */
export const filterPapersWithAI = async (
  papers: Paper[],
  query: string,
  config: Partial<AIConfig> = {}
): Promise<{ approved: Paper[]; rejected: Paper[]; results: AIResponse[] }> => {
  if (!aiAvailable()) {
    return {
      approved: [...papers],
      rejected: [],
      results: papers.map(() => ({ output: 'AI filtering disabled', approved: true })),
    };
  }

  const results = await Promise.all(papers.map(paper => checkPaperWithAI(paper, query, config)));

  const approved: Paper[] = [];
  const rejected: Paper[] = [];
  results.forEach((result, index) => {
    if (result.approved) approved.push(papers[index]);
    else rejected.push(papers[index]);
  });

  return { approved, rejected, results };
};

/* ------------------------------------------------------------------ */
/* Misc                                                                */
/* ------------------------------------------------------------------ */

/** Parse JSON, tolerating markdown fences and trailing commentary. */
export function parseLooseJSON<T>(text: string): T | null {
  if (typeof text !== 'string') return null;
  const cleaned = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  try {
    return JSON.parse(cleaned) as T;
  } catch {
    const start = cleaned.search(/[{[]/);
    if (start >= 0) {
      const end = Math.max(cleaned.lastIndexOf('}'), cleaned.lastIndexOf(']'));
      if (end > start) {
        try {
          return JSON.parse(cleaned.slice(start, end + 1)) as T;
        } catch {
          /* fall through */
        }
      }
    }
    return null;
  }
}

/** Legacy config view (first configured provider). */
export const getAIConfig = (): AIConfig => {
  const providers = configuredProviders();
  const first = providers[0];
  return {
    apiKey: first ? 'configured' : '',
    model: first ? first.model() : '',
    endpoint: first ? first.label : '',
    enabled: aiAvailable(),
  };
};

export { warmupAI };
export type { AIConfig, AIResponse, ChatResult, AIProvider };
