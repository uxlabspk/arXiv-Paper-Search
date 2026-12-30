import axios from 'axios';

/**
 * Provider-agnostic chat layer.
 *
 * Two transports:
 *  - openAICompatible(): everything that speaks the OpenAI chat-completions
 *    protocol (OpenAI, xAI/Grok, Groq, DeepSeek, OpenRouter, Mistral,
 *    Ollama, llama.cpp server, LM Studio, custom gateways…)
 *  - geminiProvider(): Google's native generateContent API.
 *
 * Every failure is classified so the caller can decide whether to retry the
 * same provider, fall back to the next one, or give up.
 */

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface ChatParams {
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  /** Ask the provider to return machine-readable JSON. */
  json?: boolean;
  timeoutMs?: number;
}

export interface ChatResult {
  content: string;
  model: string;
  provider: string;
}

export type ProviderErrorKind =
  | 'auth'        // 401/403 — bad key
  | 'billing'     // 402 / quota exhausted
  | 'rate-limit'  // 429
  | 'bad-request' // 400/422 — usually an unsupported parameter
  | 'server'      // 5xx
  | 'network'     // DNS/connection/timeout
  | 'empty';      // 200 but no usable content

export class ProviderError extends Error {
  readonly status?: number;
  readonly kind: ProviderErrorKind;
  readonly provider: string;
  /** Worth retrying this provider (possibly after a delay). */
  readonly retryable: boolean;

  constructor(
    message: string,
    opts: { status?: number; kind: ProviderErrorKind; provider: string; retryable?: boolean }
  ) {
    super(message);
    this.name = 'ProviderError';
    this.status = opts.status;
    this.kind = opts.kind;
    this.provider = opts.provider;
    this.retryable = opts.retryable ?? (opts.kind === 'rate-limit' || opts.kind === 'server' || opts.kind === 'network');
  }
}

export interface AIProvider {
  id: string;
  label: string;
  /** Resolved model name (for display / logging). */
  model(): string;
  /** Whether this provider can be used without further configuration. */
  configured(): boolean;
  chat(params: ChatParams): Promise<ChatResult>;
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

const classifyStatus = (status: number | undefined, provider: string, body: string): ProviderError => {
  const snippet = body.slice(0, 300);
  if (status === 401 || status === 403) return new ProviderError(`auth failed (${provider}): ${snippet}`, { status, kind: 'auth', provider });
  if (status === 402) return new ProviderError(`billing/quota (${provider}): ${snippet}`, { status, kind: 'billing', provider, retryable: false });
  if (status === 429) return new ProviderError(`rate limited (${provider}): ${snippet}`, { status, kind: 'rate-limit', provider });
  if (status === 400 || status === 422) return new ProviderError(`bad request (${provider}): ${snippet}`, { status, kind: 'bad-request', provider, retryable: false });
  if (status && status >= 500) return new ProviderError(`server error ${status} (${provider}): ${snippet}`, { status, kind: 'server', provider });
  return new ProviderError(`request failed (${provider}): ${snippet}`, { status, kind: 'network', provider });
};

const errBody = (err: any): string => {
  const data = err?.response?.data;
  if (!data) return err?.message || String(err);
  if (typeof data === 'string') return data;
  try {
    return JSON.stringify(data);
  } catch {
    return String(data);
  }
};

/* ------------------------------------------------------------------ */
/* OpenAI-compatible transport                                         */
/* ------------------------------------------------------------------ */

export interface CompatOptions {
  id: string;
  label: string;
  /** Hard-coded default base URL (no trailing slash). */
  defaultBaseUrl: string;
  defaultModel: string;
  /** Env var names. */
  env: {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
  };
  /** Local servers usually need no key. */
  requiresKey: boolean;
  /** Local runtimes: only "configured" when their base URL env var is set
   *  (auto-discovery happens by probing instead). */
  local?: boolean;
}

export const openAICompatible = (opts: CompatOptions): AIProvider => {
  const resolve = () => {
    const raw = (opts.env.baseUrl ? process.env[opts.env.baseUrl] : '') || opts.defaultBaseUrl;
    return {
      // Tolerate full endpoint URLs (e.g. MISTRAL_ENDPOINT=.../chat/completions)
      baseUrl: raw.replace(/\/chat\/completions\/?$/, '').replace(/\/+$/, ''),
      apiKey: opts.env.apiKey ? process.env[opts.env.apiKey] || '' : '',
      model: (opts.env.model ? process.env[opts.env.model] : '') || opts.defaultModel,
    };
  };

  const joinUrl = (base: string, path: string): string =>
    base.replace(/\/+$/, '') + path;

  return {
    id: opts.id,
    label: opts.label,
    model: () => resolve().model,

    configured(): boolean {
      const { baseUrl, apiKey } = resolve();
      if (!baseUrl) return false;
      if (opts.local && opts.env.baseUrl && !process.env[opts.env.baseUrl]) return false;
      if (opts.requiresKey && !apiKey) return false;
      return true;
    },

    async chat(params: ChatParams): Promise<ChatResult> {
      const { baseUrl, apiKey, model } = resolve();
      const url = joinUrl(baseUrl, '/chat/completions');
      const temperature = params.temperature ?? 0.2;
      const maxTokens = params.maxTokens ?? 2500;
      const timeoutMs = params.timeoutMs ?? 90000;

      const headers: Record<string, string> = { 'Content-Type': 'application/json' };
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

      let useJsonFormat = !!params.json;
      let useMaxCompletionTokens = false;

      const buildBody = () => {
        const body: Record<string, any> = {
          model,
          messages: params.messages,
          temperature,
        };
        body[useMaxCompletionTokens ? 'max_completion_tokens' : 'max_tokens'] = maxTokens;
        if (useJsonFormat) body.response_format = { type: 'json_object' };
        return body;
      };

      const send = async () => {
        let lastErr: ProviderError | null = null;
        // Up to 3 HTTP attempts: parameter adaptation + one retry on 429/5xx
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const res = await axios.post(url, buildBody(), {
              headers,
              timeout: timeoutMs,
              transitional: { clarifyTimeoutError: true },
            });
            const content =
              res.data?.choices?.[0]?.message?.content ??
              res.data?.choices?.[0]?.text; // some local servers
            if (typeof content !== 'string' || !content.trim()) {
              throw new ProviderError(`empty completion from ${opts.id}`, { kind: 'empty', provider: opts.id, retryable: false });
            }
            return { content, model: res.data?.model || model, provider: opts.id };
          } catch (err: any) {
            if (err instanceof ProviderError) throw err;
            const status: number | undefined = err?.response?.status;
            const body = errBody(err);

            // 400 on response_format → some servers don't support JSON mode
            if (status === 400 && useJsonFormat && /response_format|json_object|json mode/i.test(body)) {
              useJsonFormat = false;
              lastErr = classifyStatus(status, opts.id, body);
              continue;
            }
            // Newer OpenAI models renamed max_tokens
            if (status === 400 && !useMaxCompletionTokens && /max_tokens/i.test(body) && /max_completion_tokens/i.test(body)) {
              useMaxCompletionTokens = true;
              lastErr = classifyStatus(status, opts.id, body);
              continue;
            }
            const perr = classifyStatus(status, opts.id, body);
            if (perr.retryable && attempt < 2) {
              lastErr = perr;
              await sleep(600 * 2 ** attempt + Math.random() * 300);
              continue;
            }
            throw perr;
          }
        }
        throw lastErr || new ProviderError(`${opts.id} failed`, { kind: 'server', provider: opts.id });
      };

      return send();
    },
  };
};

/* ------------------------------------------------------------------ */
/* Google Gemini (native generateContent)                              */
/* ------------------------------------------------------------------ */

export const geminiProvider = (): AIProvider => {
  const resolve = () => ({
    baseUrl: (process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, ''),
    apiKey: process.env.GEMINI_API_KEY || '',
    model: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
  });

  return {
    id: 'gemini',
    label: 'Google Gemini',
    model: () => resolve().model,
    configured: () => !!resolve().apiKey,

    async chat(params: ChatParams): Promise<ChatResult> {
      const { baseUrl, apiKey, model } = resolve();
      const url = `${baseUrl}/models/${encodeURIComponent(model)}:generateContent`;

      const contents = params.messages
        .filter(m => m.role !== 'system')
        .map(m => ({ role: m.role === 'assistant' ? 'model' : 'user', parts: [{ text: m.content }] }));
      const systemText = params.messages
        .filter(m => m.role === 'system')
        .map(m => m.content)
        .join('\n\n');

      const body: Record<string, any> = { contents };
      if (systemText) body.systemInstruction = { parts: [{ text: systemText }] };
      let maxOutputTokens = params.maxTokens ?? 2500;
      body.generationConfig = {
        temperature: params.temperature ?? 0.2,
        maxOutputTokens,
        ...(params.json ? { responseMimeType: 'application/json' } : {}),
      };

      let lastErr: ProviderError | null = null;
      for (let attempt = 0; attempt < 4; attempt++) {
        body.generationConfig.maxOutputTokens = maxOutputTokens;
        try {
          const res = await axios.post(url, body, {
            headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
            timeout: params.timeoutMs ?? 90000,
            transitional: { clarifyTimeoutError: true },
          });
          const parts = res.data?.candidates?.[0]?.content?.parts || [];
          const content = parts.map((p: any) => p.text || '').join('').trim();
          if (!content) {
            const reason = String(res.data?.candidates?.[0]?.finishReason || 'no content');
            // Gemini's thinking tokens count against maxOutputTokens — bump the
            // budget and try again instead of failing the whole call.
            if (/MAX_TOKENS/i.test(reason) && maxOutputTokens < 8192) {
              maxOutputTokens = Math.min(8192, Math.max(4096, maxOutputTokens * 4));
              lastErr = new ProviderError(`gemini hit MAX_TOKENS — retrying with ${maxOutputTokens}`, {
                kind: 'empty', provider: 'gemini', retryable: true,
              });
              continue;
            }
            throw new ProviderError(`gemini returned no content (${reason})`, { kind: 'empty', provider: 'gemini', retryable: false });
          }
          return { content, model, provider: 'gemini' };
        } catch (err: any) {
          if (err instanceof ProviderError) {
            lastErr = err;
            if (err.retryable) continue;
            throw err;
          }
          const status: number | undefined = err?.response?.status;
          const perr = classifyStatus(status, 'gemini', errBody(err));
          if (perr.retryable && attempt < 3) {
            lastErr = perr;
            await sleep(600 * 2 ** attempt + Math.random() * 300);
            continue;
          }
          throw perr;
        }
      }
      throw lastErr || new ProviderError('gemini failed', { kind: 'server', provider: 'gemini' });
    },
  };
};
