import { getJSON } from '../utils/http';
import { extractDoi } from '../utils/text';

/**
 * Unpaywall — open-access PDF discovery by DOI (not a search source).
 * https://api.unpaywall.org/v2/{doi}
 * Requires an email address (UNPAYWALL_EMAIL or CONTACT_EMAIL).
 */

const BUCKET = 'unpaywall';

export interface OaLocation {
  url_for_pdf?: string | null;
  url?: string | null;
  host_type?: string | null;
  version?: string | null;
  license?: string | null;
}

export interface UnpaywallResult {
  doi: string;
  is_oa: boolean;
  best_oa_location?: OaLocation | null;
  oa_locations?: OaLocation[];
}

export const unpaywallEmail = (): string =>
  process.env.UNPAYWALL_EMAIL || process.env.CONTACT_EMAIL || '';

/**
 * Look up the best legal open-access PDF for a DOI.
 * Returns null when unpaywall is not configured or nothing is open access.
 */
export const findOpenAccessPdf = async (doi: string): Promise<UnpaywallResult | null> => {
  const email = unpaywallEmail();
  if (!email || !doi) return null;
  try {
    const url = `https://api.unpaywall.org/v2/${encodeURIComponent(doi)}?email=${encodeURIComponent(email)}`;
    const data = await getJSON<UnpaywallResult>(url, { bucket: BUCKET, minIntervalMs: 200 });
    return data && typeof data.doi === 'string' ? data : null;
  } catch {
    return null;
  }
};

/** Convenience: return a direct PDF URL for a DOI if one exists. */
export const oaPdfForDoi = async (doi: string): Promise<string | null> => {
  const res = await findOpenAccessPdf(doi);
  if (!res?.is_oa) return null;
  return res.best_oa_location?.url_for_pdf || res.best_oa_location?.url || null;
};

/** Extract a DOI out of any candidate string (helper for other adapters). */
export const doiFrom = extractDoi;
