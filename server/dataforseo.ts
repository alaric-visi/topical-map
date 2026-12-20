/**
 * Minimal DataForSEO client (keyword data and live Google SERPs) using fetch
 * and HTTP Basic auth. Every response reports its own cost in USD.
 */

export interface DataForSeoAuth {
  login: string;
  password: string;
}

export type DataErrorCode = 'misconfigured' | 'no_credit' | 'bad_request' | 'overloaded' | 'upstream';

export class DataError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: DataErrorCode
  ) {
    super(message);
  }
}

const BASE = 'https://api.dataforseo.com/v3';

function errorFor(code: number, message: string): DataError {
  const m = message || 'DataForSEO request failed.';
  if (code === 401 || code === 403 || (code >= 40100 && code < 40200)) return new DataError(`DataForSEO rejected the login: ${m}`, code, 'misconfigured');
  if (code === 402 || (code >= 40200 && code < 40300 && code !== 40202)) return new DataError(`DataForSEO account needs funds: ${m}`, code, 'no_credit');
  if (code === 429 || code === 40202 || code >= 50000 || (code >= 500 && code < 600)) return new DataError(m, code, 'overloaded');
  if (code >= 40000 && code < 50000) return new DataError(`DataForSEO rejected the request: ${m}`, code, 'bad_request');
  return new DataError(m, code || 503, 'upstream');
}

async function call(
  auth: DataForSeoAuth,
  path: string,
  task: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
  signal?: AbortSignal
): Promise<{ result: Record<string, any>[]; cost: number }> {
  let res: Response;
  try {
    res = await fetchImpl(`${BASE}/${path}`, {
      method: 'POST',
      headers: { authorization: `Basic ${btoa(`${auth.login}:${auth.password}`)}`, 'content-type': 'application/json' },
      body: JSON.stringify([task]),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new DataError('Could not reach DataForSEO.', 503, 'overloaded');
  }
  let data: Record<string, any>;
  try {
    data = (await res.json()) as Record<string, any>;
  } catch {
    throw errorFor(res.status, `Unreadable response (${res.status}).`);
  }
  if (!res.ok || data.status_code !== 20000) throw errorFor(Number(data.status_code ?? res.status), String(data.status_message ?? ''));
  const t = data.tasks?.[0];
  if (!t || t.status_code !== 20000) throw errorFor(Number(t?.status_code ?? 50000), String(t?.status_message ?? ''));
  return { result: (t.result ?? []) as Record<string, any>[], cost: Number(data.cost ?? t.cost ?? 0) || 0 };
}

export interface KeywordData {
  keyword: string;
  volume: number | null;
  kd: number | null;
  cpc: number | null;
  intent: string | null;
}

/** DataForSEO accepts up to 700 keywords, each at most 80 characters and 10 words. */
export const MAX_KEYWORDS_PER_CALL = 700;
export function acceptableKeyword(k: string): boolean {
  return k.length > 1 && k.length <= 80 && k.split(/\s+/).length <= 10;
}

/** Volume, CPC, difficulty and intent for up to 700 keywords. Keywords DataForSEO doesn't know are omitted (and not charged). */
export async function keywordOverview(
  auth: DataForSeoAuth,
  keywords: string[],
  locationCode: number,
  languageCode: string,
  fetchImpl?: typeof fetch,
  signal?: AbortSignal
): Promise<{ items: KeywordData[]; cost: number }> {
  const { result, cost } = await call(
    auth,
    'dataforseo_labs/google/keyword_overview/live',
    { keywords, location_code: locationCode, language_code: languageCode },
    fetchImpl,
    signal
  );
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  const items = (result[0]?.items ?? []).map(
    (it: Record<string, any>): KeywordData => ({
      keyword: String(it.keyword ?? '').toLowerCase(),
      volume: num(it.keyword_info?.search_volume),
      cpc: num(it.keyword_info?.cpc),
      kd: num(it.keyword_properties?.keyword_difficulty),
      intent: typeof it.search_intent_info?.main_intent === 'string' ? it.search_intent_info.main_intent : null,
    })
  );
  return { items, cost };
}

export interface SerpResult {
  keyword: string;
  results: { url: string; title: string; description: string }[];
  features: string[];
}

/** The top 10 organic results (live, desktop) and the SERP feature types present. */
export async function serpTop10(
  auth: DataForSeoAuth,
  keyword: string,
  locationCode: number,
  languageCode: string,
  fetchImpl?: typeof fetch,
  signal?: AbortSignal
): Promise<{ serp: SerpResult; cost: number }> {
  const { result, cost } = await call(
    auth,
    'serp/google/organic/live/regular',
    { keyword, location_code: locationCode, language_code: languageCode, depth: 10 },
    fetchImpl,
    signal
  );
  const r = result[0] ?? {};
  const results = ((r.items ?? []) as Record<string, any>[])
    .filter(i => i.type === 'organic' && typeof i.url === 'string')
    .slice(0, 10)
    .map(i => ({ url: String(i.url), title: String(i.title ?? '').slice(0, 200), description: String(i.description ?? '').slice(0, 300) }));
  const features = Array.isArray(r.item_types) ? (r.item_types as unknown[]).filter((t): t is string => typeof t === 'string') : [];
  return { serp: { keyword, results, features }, cost };
}
