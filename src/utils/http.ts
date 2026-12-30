import axios, { AxiosRequestConfig } from 'axios';

/**
 * Small HTTP helper with:
 *  - per-source minimum interval (gentle rate limiting)
 *  - retry with exponential backoff on 429 / 5xx / network errors
 */

const lastCallAt = new Map<string, number>();

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

export interface RequestOptions {
  /** Bucket name for rate limiting (usually the source id). */
  bucket?: string;
  /** Minimum ms between calls in the same bucket. Default 300. */
  minIntervalMs?: number;
  /** Retries on retryable failures. Default 3. */
  retries?: number;
  timeoutMs?: number;
  headers?: Record<string, string>;
}

export async function request<T = any>(url: string, options: RequestOptions = {}): Promise<T> {
  const {
    bucket = 'default',
    minIntervalMs = 300,
    retries = 3,
    timeoutMs = 25000,
    headers = {},
  } = options;

  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    // Rate limit: ensure min interval between calls in this bucket
    const prev = lastCallAt.get(bucket) || 0;
    const wait = prev + minIntervalMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastCallAt.set(bucket, Date.now());

    try {
      const config: AxiosRequestConfig = {
        url,
        method: 'GET',
        timeout: timeoutMs,
        headers: {
          'User-Agent':
            'arxiv-paper-search/1.0 (systematic review pipeline; mailto:' +
            (process.env.CONTACT_EMAIL || process.env.UNPAYWALL_EMAIL || 'research@example.org') +
            ')',
          ...headers,
        },
        // Some APIs return non-utf8 or html error pages
        responseType: 'text',
        transitional: { clarifyTimeoutError: true },
      };
      const res = await axios.request<string>(config);
      return res.data as unknown as T;
    } catch (err: any) {
      lastError = err;
      const status = err?.response?.status;
      const retryable =
        !status || status === 429 || status === 408 || (status >= 500 && status < 600);
      if (!retryable || attempt === retries) break;
      const retryAfter = Number(err?.response?.headers?.['retry-after']);
      const backoff = Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : Math.min(15000, 1500 * 2 ** attempt) + Math.random() * 400;
      await sleep(backoff);
    }
  }
  throw lastError;
}

export const getJSON = async <T = any>(url: string, options: RequestOptions = {}): Promise<T> => {
  const data = await request<unknown>(url, { ...options, responseType: 'text' } as RequestOptions);
  if (typeof data === 'string') {
    const trimmed = data.trim();
    if (!trimmed) return {} as T;
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      throw new Error(`Invalid JSON response from ${url.split('?')[0]}: ${trimmed.slice(0, 120)}`);
    }
  }
  return data as T;
};

/** GET with axios but return an ArrayBuffer (for PDF downloads). */
export async function getBinary(
  url: string,
  options: RequestOptions & { maxBytes?: number } = {}
): Promise<Uint8Array> {
  const { bucket = 'default', minIntervalMs = 300, retries = 2, timeoutMs = 60000, maxBytes = 40 * 1024 * 1024 } = options;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt++) {
    const prev = lastCallAt.get(bucket) || 0;
    const wait = prev + minIntervalMs - Date.now();
    if (wait > 0) await sleep(wait);
    lastCallAt.set(bucket, Date.now());

    try {
      const res = await axios.get<ArrayBuffer | Uint8Array>(url, {
        timeout: timeoutMs,
        responseType: 'arraybuffer',
        maxContentLength: maxBytes,
        maxBodyLength: maxBytes,
        headers: {
          'User-Agent':
            'arxiv-paper-search/1.0 (systematic review pipeline; mailto:' +
            (process.env.CONTACT_EMAIL || 'research@example.org') + ')',
          ...(options.headers || {}),
        },
        transitional: { clarifyTimeoutError: true },
      });
      const buf = res.data instanceof Uint8Array ? res.data : new Uint8Array(res.data);
      if (buf.byteLength > maxBytes) throw Object.assign(new Error('File too large'), { response: { status: 413 } });
      const type = String(res.headers?.['content-type'] || '');
      if (type.includes('text/html')) {
        throw Object.assign(new Error('Expected PDF, got HTML'), { response: { status: 415 } });
      }
      return buf;
    } catch (err: any) {
      lastError = err;
      const status = err?.response?.status;
      const retryable = !status || status === 429 || status === 408 || (status >= 500 && status < 600);
      if (!retryable || attempt === retries) break;
      await sleep(Math.min(6000, 500 * 2 ** attempt) + Math.random() * 250);
    }
  }
  throw lastError;
}
