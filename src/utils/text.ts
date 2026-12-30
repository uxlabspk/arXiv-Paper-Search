/**
 * Text normalisation, similarity and lightweight keyword utilities
 * used by deduplication and heuristic screening.
 */

const STOPWORDS = new Set([
  'a', 'an', 'the', 'and', 'or', 'but', 'if', 'then', 'of', 'in', 'on', 'for', 'to',
  'with', 'without', 'by', 'from', 'as', 'at', 'is', 'are', 'was', 'were', 'be', 'been',
  'being', 'this', 'that', 'these', 'those', 'it', 'its', 'we', 'our', 'you', 'your',
  'i', 'he', 'she', 'they', 'them', 'their', 'his', 'her', 'do', 'does', 'did', 'can',
  'could', 'should', 'would', 'may', 'might', 'will', 'shall', 'have', 'has', 'had',
  'not', 'no', 'than', 'too', 'very', 'into', 'over', 'under', 'about', 'via', 'using',
  'use', 'used', 'based', 'such', 'also', 'how', 'what', 'which', 'who', 'when', 'where',
  'why', 'all', 'any', 'some', 'more', 'most', 'other', 'between', 'both', 'each',
]);

/** Lowercase, strip diacritics, collapse whitespace, drop punctuation. */
export const normalize = (s: string): string =>
  (s || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Key used for exact/near-exact title matching. */
export const titleKey = (title: string): string => normalize(title);

/** Token set with stopwords removed. */
export const tokens = (s: string): Set<string> =>
  new Set(normalize(s).split(' ').filter(t => t.length > 2 && !STOPWORDS.has(t)));

/** Jaccard similarity between two token sets (0..1). */
export const jaccard = (a: Set<string>, b: Set<string>): number => {
  if (a.size === 0 && b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
};

/** Dice coefficient over character bigrams — robust to small wording changes. */
export const bigramDice = (a: string, b: string): number => {
  const x = normalize(a);
  const y = normalize(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const grams = (s: string) => {
    const out: string[] = [];
    for (let i = 0; i < s.length - 1; i++) out.push(s.slice(i, i + 2));
    return out;
  };
  const gx = grams(x);
  const gy = grams(y);
  if (gx.length === 0 || gy.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const g of gx) counts.set(g, (counts.get(g) || 0) + 1);
  let inter = 0;
  for (const g of gy) {
    const c = counts.get(g) || 0;
    if (c > 0) {
      inter++;
      counts.set(g, c - 1);
    }
  }
  return (2 * inter) / (gx.length + gy.length);
};

/**
 * Combined title similarity (0..1). Titles are considered duplicates when
 * either the token overlap or the bigram dice score is very high.
 */
export const titleSimilarity = (a: string, b: string): number => {
  const jac = jaccard(tokens(a), tokens(b));
  const dice = bigramDice(a, b);
  return Math.max(jac, dice);
};

export const isDuplicateTitle = (a: string, b: string): boolean =>
  titleSimilarity(a, b) >= 0.92;

/** Extract a DOI from a URL or bare identifier. */
export const extractDoi = (s: string | undefined | null): string | null => {
  if (!s) return null;
  const m = String(s)
    .trim()
    .match(/10\.\d{4,9}\/[-._;()/:A-Z0-9]+/i);
  return m ? m[0].replace(/[.,;]+$/, '').toLowerCase() : null;
};

/** Extract an arXiv id (old or new style) from a URL or identifier. */
export const extractArxivId = (s: string | undefined | null): string | null => {
  if (!s) return null;
  const str = String(s).trim();
  const m =
    str.match(/arxiv\.org\/(?:abs|pdf)\/([a-z0-9.\-]+)(?:v\d+)?\/?$/i) ||
    str.match(/^(?:arxiv:)?([a-z0-9.\-]+(?:v\d+)?)$/i);
  if (!m) return null;
  const id = m[1].replace(/\.pdf$/i, '');
  // Guard against matching arbitrary words
  return /\d/.test(id) ? id.toLowerCase() : null;
};

/** Split a multi-author string/array into a list. */
export const toAuthorList = (authors: string | string[] | undefined): string[] => {
  if (!authors) return [];
  if (Array.isArray(authors)) return authors.map(a => String(a).trim()).filter(Boolean);
  return String(authors)
    .split(/,| and /)
    .map(a => a.trim())
    .filter(Boolean);
};

/** Truncate to n characters on a word boundary. */
export const truncate = (s: string, n: number): string => {
  if (!s || s.length <= n) return s || '';
  const cut = s.slice(0, n);
  const sp = cut.lastIndexOf(' ');
  return (sp > n * 0.5 ? cut.slice(0, sp) : cut) + '…';
};

/** Remove repeated whitespace / control chars from extracted PDF text. */
export const cleanExtractedText = (s: string): string =>
  (s || '')
    .replace(/\u0000/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .split('\n')
    .map(l => l.trim())
    .join('\n')
    .trim();
