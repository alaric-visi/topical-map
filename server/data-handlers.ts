/**
 * Handlers for keyword data, search results and content briefs. Keyword data
 * and SERPs come from DataForSEO; briefs are written by DeepSeek using the map
 * and, when available, the live top 10 for the page's target keyword.
 */
import { DataError, KeywordData, SerpResult, acceptableKeyword, keywordOverview, serpTop10 } from './dataforseo';
import { LlmError, LlmUsage, streamJson } from './deepseek';
import { Kv } from './kv';
import { locationCode } from './locations';
import { sha256Hex, signSession, Session } from './guard';
import { BRIEF_SYSTEM_PROMPT, PROMPT_VERSION, briefMaxTokens, briefPrompt } from './prompts';
import { CleanBrief, briefInput, cleanBrief, metricsInput, normalizeKeyword, serpInput } from './schemas';
import { costUsd, isPeak } from './pricing';
import { MESSAGES, ServerContext, guard, json, log, needsData, safeGet, safeSet, settings, spend, withoutAuth } from './handlers';

const SESSION_TTL_MS = 20 * 60 * 1000;
const KEYWORD_TTL_S = 30 * 24 * 60 * 60;
const UNKNOWN_KEYWORD_TTL_S = 7 * 24 * 60 * 60;
const SERP_TTL_S = 14 * 24 * 60 * 60;
const BRIEF_TTL_S = 7 * 24 * 60 * 60;
const PARALLEL_SERPS = 5;

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i]);
      }
    })
  );
  return out;
}

async function refreshSession(secret: string, visitor: string, existing: Session | null, now: number) {
  const session: Session = existing ? { ...existing, exp: now + SESSION_TTL_MS } : { sid: crypto.randomUUID(), visitor, exp: now + SESSION_TTL_MS, fills: 0 };
  return { token: await signSession(secret, session), exp: session.exp };
}

function dataFailure(ctx: ServerContext, kind: string, e: unknown): Response {
  if (e instanceof DataError) {
    log(ctx, { kind, error: e.code, status: e.status, message: e.message });
    if (e.code === 'overloaded') return json(503, { code: 'data_busy', message: 'The keyword data service is busy. Try again in a minute.' });
    if (e.code === 'bad_request') return json(502, { code: 'data_failed', message: 'The keyword data service rejected this request.' });
    return json(503, { code: 'data_unavailable', message: 'Keyword data is unavailable right now.' });
  }
  log(ctx, { kind, error: 'unexpected', message: e instanceof Error ? e.message : String(e) });
  return json(500, { code: 'data_failed', message: 'Keyword data couldn’t be fetched.' });
}

function unsupportedCountry(country: string): Response {
  return json(400, { code: 'unsupported_country', message: `Keyword data isn’t available for country code ${country.toUpperCase()}.` });
}

// ---------------------------------------------------------------------------
// POST /api/topical-map/metrics: volume, difficulty, CPC and intent
// ---------------------------------------------------------------------------

export interface MetricsResult {
  keyword: string;
  volume: number | null;
  kd: number | null;
  cpc: number | null;
  intent: string | null;
  found: boolean;
}

export async function handleMetrics(request: Request, ctx: ServerContext): Promise<Response> {
  const g = await guard(request, ctx, v => metricsInput.safeParse(v), true, needsData);
  if (!g.ok) return g.response;
  const s = settings(ctx.env);
  const { input, kv, visitor, secret } = g;
  const now = ctx.now?.() ?? Date.now();
  const loc = locationCode(input.locale.country);
  if (!loc) return unsupportedCountry(input.locale.country);
  const lang = input.locale.language.toLowerCase();

  const all = [...new Set(input.keywords.map(normalizeKeyword).filter(Boolean))];
  const keywords = all.filter(acceptableKeyword);
  const skipped = all.filter(k => !acceptableKeyword(k));
  const keyOf = async (k: string) => `tm:kw:${loc}:${lang}:${await sha256Hex(k)}`;

  const results = new Map<string, MetricsResult>();
  const cachedRows = await mapLimit(keywords, 16, async k => [k, await safeGet(kv, await keyOf(k))] as const);
  const toFetch: string[] = [];
  for (const [k, hit] of cachedRows) {
    if (hit) results.set(k, JSON.parse(hit) as MetricsResult);
    else toFetch.push(k);
  }

  let cost = 0;
  if (toFetch.length) {
    const refused = await spend(kv, 'keywords', visitor, s.keywordsPerVisitor, s.keywordsPerDay, now, toFetch.length);
    if (refused) return refused;
    let items: KeywordData[];
    try {
      ({ items, cost } = await keywordOverview({ login: s.dataLogin!, password: s.dataPassword! }, toFetch, loc, lang, ctx.fetchImpl));
    } catch (e) {
      return dataFailure(ctx, 'metrics', e);
    }
    const byKeyword = new Map(items.map(i => [normalizeKeyword(i.keyword), i]));
    await mapLimit(toFetch, 16, async k => {
      const i = byKeyword.get(k);
      const row: MetricsResult = i
        ? { keyword: k, volume: i.volume, kd: i.kd, cpc: i.cpc, intent: i.intent, found: true }
        : { keyword: k, volume: null, kd: null, cpc: null, intent: null, found: false };
      results.set(k, row);
      await safeSet(kv, await keyOf(k), JSON.stringify(row), row.found ? KEYWORD_TTL_S : UNKNOWN_KEYWORD_TTL_S);
    });
  }
  log(ctx, { kind: 'metrics', keywords: keywords.length, fetched: toFetch.length, cached: keywords.length - toFetch.length, costUsd: cost });
  return json(200, {
    results: [...results.values()],
    skipped,
    fetched: toFetch.length,
    costUsd: cost,
    session: await refreshSession(secret, visitor, g.session, now),
  });
}

// ---------------------------------------------------------------------------
// POST /api/topical-map/serp: top 10 results for up to 20 keywords
// ---------------------------------------------------------------------------

async function cachedSerp(kv: Kv, loc: number, lang: string, keyword: string): Promise<{ key: string; serp: SerpResult | null }> {
  const key = `tm:serp:${loc}:${lang}:${await sha256Hex(keyword)}`;
  const hit = await safeGet(kv, key);
  return { key, serp: hit ? (JSON.parse(hit) as SerpResult) : null };
}

export async function handleSerp(request: Request, ctx: ServerContext): Promise<Response> {
  const started = Date.now();
  const g = await guard(request, ctx, v => serpInput.safeParse(v), true, needsData);
  if (!g.ok) return g.response;
  const s = settings(ctx.env);
  const { input, kv, visitor, secret } = g;
  const now = ctx.now?.() ?? Date.now();
  const loc = locationCode(input.locale.country);
  if (!loc) return unsupportedCountry(input.locale.country);
  const lang = input.locale.language.toLowerCase();
  const keywords = [...new Set(input.keywords.map(normalizeKeyword).filter(k => k.length > 1))];

  const lookups = await mapLimit(keywords, 10, async k => ({ k, ...(await cachedSerp(kv, loc, lang, k)) }));
  const results: SerpResult[] = lookups.flatMap(l => (l.serp ? [l.serp] : []));
  const toFetch = lookups.filter(l => !l.serp);

  const pending: string[] = [];
  const failed: string[] = [];
  let cost = 0;
  if (toFetch.length) {
    const refused = await spend(kv, 'serps', visitor, s.serpsPerVisitor, s.serpsPerDay, now, toFetch.length);
    if (refused) return refused;
    const deadline = started + s.timeLimitMs - 8000; // a live SERP can take several seconds
    let fatal: unknown = null;
    await mapLimit(toFetch, PARALLEL_SERPS, async l => {
      if (fatal || Date.now() > deadline) {
        pending.push(l.k);
        return;
      }
      try {
        const r = await serpTop10({ login: s.dataLogin!, password: s.dataPassword! }, l.k, loc, lang, ctx.fetchImpl);
        cost += r.cost;
        results.push(r.serp);
        await safeSet(kv, l.key, JSON.stringify(r.serp), SERP_TTL_S);
      } catch (e) {
        if (e instanceof DataError && (e.code === 'misconfigured' || e.code === 'no_credit')) fatal = e;
        else failed.push(l.k);
      }
    });
    if (fatal && results.length === 0) return dataFailure(ctx, 'serp', fatal);
  }
  log(ctx, { kind: 'serp', keywords: keywords.length, fetched: toFetch.length - pending.length - failed.length, pending: pending.length, failed: failed.length, costUsd: Math.round(cost * 1e6) / 1e6, ms: Date.now() - started });
  return json(200, {
    results,
    pending,
    failed,
    costUsd: Math.round(cost * 1e6) / 1e6,
    session: await refreshSession(secret, visitor, g.session, now),
  });
}

// ---------------------------------------------------------------------------
// POST /api/topical-map/brief: an AI content brief for one page
// ---------------------------------------------------------------------------

export async function handleBrief(request: Request, ctx: ServerContext): Promise<Response> {
  const started = Date.now();
  const g = await guard(request, ctx, v => briefInput.safeParse(v), true);
  if (!g.ok) return g.response;
  const s = settings(ctx.env);
  const { input, kv, visitor, secret } = g;
  const now = ctx.now?.() ?? Date.now();
  const cacheKey = `tm:cache:brief:${await sha256Hex(JSON.stringify([PROMPT_VERSION, s.fillModel, { ...withoutAuth(input), fresh: undefined }]))}`;
  const session = await refreshSession(secret, visitor, g.session, now);
  if (!input.fresh) {
    const hit = await safeGet(kv, cacheKey);
    if (hit) {
      log(ctx, { kind: 'brief', cached: true });
      return json(200, { ...(JSON.parse(hit) as object), cached: true, session });
    }
  }
  const refused = await spend(kv, 'briefs', visitor, s.briefsPerVisitor, s.briefsPerDay, now);
  if (refused) return refused;

  // Live search results for the target keyword, when keyword data is set up.
  let serp: SerpResult | null = null;
  let dataCost = 0;
  const keyword = normalizeKeyword(input.page.targetKeyword || input.page.title);
  const loc = locationCode(input.locale.country);
  if (s.dataLogin && s.dataPassword && loc && keyword.length > 1) {
    const lang = input.locale.language.toLowerCase();
    const cached = await cachedSerp(kv, loc, lang, keyword);
    serp = cached.serp;
    if (!serp) {
      try {
        const r = await serpTop10({ login: s.dataLogin, password: s.dataPassword }, keyword, loc, lang, ctx.fetchImpl);
        serp = r.serp;
        dataCost = r.cost;
        await safeSet(kv, cached.key, JSON.stringify(serp), SERP_TTL_S);
      } catch (e) {
        log(ctx, { kind: 'brief_serp', error: e instanceof DataError ? e.code : 'unexpected' });
      }
    }
  }

  const usage: LlmUsage = { inputTokens: 0, outputTokens: 0, cacheHitTokens: 0, cacheMissTokens: 0, reasoningTokens: 0 };
  let text = '';
  let stop = 'interrupted';
  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(), Math.max(1000, started + s.timeLimitMs - Date.now()));
  try {
    for await (const ev of streamJson({
      apiKey: s.apiKey!,
      baseUrl: s.baseUrl,
      model: s.fillModel,
      system: BRIEF_SYSTEM_PROMPT,
      user: briefPrompt({ ...input, serp: serp ?? undefined }),
      maxTokens: briefMaxTokens(s.fillEffort !== 'none'),
      effort: s.fillEffort,
      userId: visitor,
      signal: timer.signal,
      fetchImpl: ctx.fetchImpl,
    })) {
      if (ev.type === 'text') text += ev.text;
      else if (ev.type === 'usage') Object.assign(usage, ev.usage);
      else if (ev.type === 'stop') stop = ev.reason;
    }
  } catch (e) {
    clearTimeout(timeout);
    if (!timer.signal.aborted) {
      log(ctx, { kind: 'brief', error: e instanceof LlmError ? e.code : 'unexpected' });
      const busy = e instanceof LlmError && e.code === 'overloaded';
      return json(503, { code: busy ? 'ai_busy' : 'ai_failed', message: busy ? MESSAGES.busy : MESSAGES.failed });
    }
    stop = 'time_limit';
  }
  clearTimeout(timeout);

  let brief: CleanBrief | null = null;
  try {
    brief = cleanBrief(JSON.parse(text));
  } catch {
    brief = null;
  }
  const llmCost = costUsd(s.fillModel, usage, now, s.prices);
  log(ctx, { kind: 'brief', stop, ms: Date.now() - started, model: s.fillModel, ...usage, peak: isPeak(now), costUsd: llmCost, dataCostUsd: dataCost });
  if (!brief) {
    return json(502, { code: stop === 'filtered' ? 'refused' : 'ai_failed', message: stop === 'filtered' ? MESSAGES.refused : MESSAGES.failed });
  }
  const body = {
    brief: {
      ...brief,
      competitors: (serp?.results ?? []).map(r => ({ title: r.title, url: r.url })),
      serpFeatures: serp?.features ?? [],
    },
    usage: { costUsd: (llmCost ?? 0) + dataCost },
  };
  if (stop === 'complete') await safeSet(kv, cacheKey, JSON.stringify(body), BRIEF_TTL_S);
  return json(200, { ...body, cached: false, session });
}
