/**
 * Request handlers for the topical map API. They take a plain Request plus a
 * context (env reader, visitor IP), so they run on any Astro adapter and can be
 * tested without a server.
 */
import { DEFAULT_BASE_URL, Effort, LlmError, LlmUsage, StopReason, streamJson } from './deepseek';
import { Kv, createKv } from './kv';
import {
  Session,
  dayStamp,
  hit,
  secondsUntilReset,
  sessionSecret,
  sha256Hex,
  signSession,
  verifySession,
  verifyTurnstile,
  visitorId,
} from './guard';
import { PROMPT_VERSION, SIZES, SYSTEM_PROMPT, fillMaxTokens, fillPrompt, moreMaxTokens, morePrompt, planMaxTokens, planPrompt } from './prompts';
import { JsonItemStream, StreamEvent } from './json-stream';
import {
  OutlineItem,
  clusterItem,
  dedupe,
  expandInput,
  findArray,
  pillarItem,
  planInput,
  seenFrom,
  stringField,
  supportingItem,
} from './schemas';
import { costUsd, isPeak } from './pricing';

export interface ServerContext {
  env: (key: string) => string | undefined;
  ip: string;
  fetchImpl?: typeof fetch;
  kv?: Kv;
  now?: () => number;
  log?: (entry: Record<string, unknown>) => void;
  signal?: AbortSignal;
  /** DNS lookup for sitemap fetching; tests pass a fake. */
  resolve?: (hostname: string) => Promise<string[]>;
}

const SESSION_TTL_MS = 20 * 60 * 1000;
const CACHE_TTL_S = 7 * 24 * 60 * 60;
const MAX_BODY_BYTES = 64 * 1024;
const PING_EVERY_MS = 5000;
const EFFORTS: Effort[] = ['none', 'low', 'high', 'max'];

export function settings(env: ServerContext['env']) {
  const num = (key: string, fallback: number) => {
    const raw = env(key);
    const n = Number(raw);
    return raw !== undefined && raw !== '' && Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  const effort = (key: string, fallback: Effort): Effort => {
    const v = env(key) as Effort | undefined;
    return v && EFFORTS.includes(v) ? v : fallback;
  };
  const model = env('TOPICAL_MAP_MODEL') || 'deepseek-flash';
  return {
    apiKey: env('DSEEK'),
    baseUrl: env('TOPICAL_MAP_DEEPSEEK_BASE_URL') || DEFAULT_BASE_URL,
    planModel: env('TOPICAL_MAP_PLAN_MODEL') || model,
    fillModel: env('TOPICAL_MAP_FILL_MODEL') || model,
    planEffort: effort('TOPICAL_MAP_PLAN_EFFORT', 'low'),
    fillEffort: effort('TOPICAL_MAP_FILL_EFFORT', 'none'),
    // Netlify stops streaming functions at 60 seconds; finish cleanly before that.
    timeLimitMs: num('TOPICAL_MAP_TIME_LIMIT_SECONDS', 50) * 1000,
    mapsPerVisitor: num('TOPICAL_MAP_MAPS_PER_VISITOR_PER_DAY', 5),
    mapsPerDay: num('TOPICAL_MAP_MAPS_PER_DAY', 300),
    expandsPerVisitor: num('TOPICAL_MAP_EXPANDS_PER_VISITOR_PER_DAY', 40),
    expandsPerDay: num('TOPICAL_MAP_EXPANDS_PER_DAY', 1000),
    dataLogin: env('DATAFORSEO_LOGIN'),
    dataPassword: env('DATAFORSEO_PASSWORD'),
    keywordsPerVisitor: num('TOPICAL_MAP_KEYWORDS_PER_VISITOR_PER_DAY', 1000),
    keywordsPerDay: num('TOPICAL_MAP_KEYWORDS_PER_DAY', 20000),
    serpsPerVisitor: num('TOPICAL_MAP_SERPS_PER_VISITOR_PER_DAY', 150),
    serpsPerDay: num('TOPICAL_MAP_SERPS_PER_DAY', 3000),
    briefsPerVisitor: num('TOPICAL_MAP_BRIEFS_PER_VISITOR_PER_DAY', 20),
    briefsPerDay: num('TOPICAL_MAP_BRIEFS_PER_DAY', 500),
    sitemapsPerVisitor: num('TOPICAL_MAP_SITEMAPS_PER_VISITOR_PER_DAY', 20),
    sitemapsPerDay: num('TOPICAL_MAP_SITEMAPS_PER_DAY', 500),
    turnstileSecret: env('TURNSTILE_SECRET_KEY'),
    turnstileSiteKey: env('TURNSTILE_SITE_KEY') ?? env('PUBLIC_TURNSTILE_SITE_KEY'),
    prices: env('TOPICAL_MAP_PRICES'),
  };
}

export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export const MESSAGES = {
  disabled: 'AI generation isn’t set up on this site, so maps use templates.',
  badRequest: 'Some of the details sent were missing, too long or in the wrong format.',
  verification: 'The bot check didn’t pass. Please try again.',
  unavailable: 'AI generation is unavailable right now.',
  busy: 'The AI service is busy right now. Try again in a minute.',
  misconfigured: 'AI generation is misconfigured on this site.',
  failed: 'The AI couldn’t finish this request.',
  refused: 'The AI declined this request.',
  empty: 'The AI returned nothing usable.',
  noData: 'Keyword data isn’t set up on this site.',
};

async function readBody(request: Request): Promise<unknown> {
  const length = Number(request.headers.get('content-length') ?? 0);
  if (length > MAX_BODY_BYTES) throw new Error('too_large');
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) throw new Error('too_large');
  return JSON.parse(text);
}

type Send = (event: Record<string, unknown>) => void;

/** Streams newline-delimited JSON events; stops the model call if the visitor leaves. */
function ndjson(requestSignal: AbortSignal | undefined, run: (send: Send, signal: AbortSignal) => Promise<void>, ctx: ServerContext): Response {
  const ac = new AbortController();
  requestSignal?.addEventListener('abort', () => ac.abort());
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      const send: Send = event => {
        try {
          controller.enqueue(encoder.encode(JSON.stringify(event) + '\n'));
        } catch {
          // The client has gone.
        }
      };
      try {
        await run(send, ac.signal);
      } catch (e) {
        if (!ac.signal.aborted) {
          if (e instanceof LlmError) log(ctx, { kind: 'error', code: e.code, status: e.status, message: e.message });
          send(errorEvent(e));
        }
      } finally {
        try {
          controller.close();
        } catch {
          // already closed
        }
      }
    },
    cancel() {
      ac.abort();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { 'content-type': 'application/x-ndjson; charset=utf-8', 'cache-control': 'no-store', 'x-accel-buffering': 'no' },
  });
}

function errorEvent(e: unknown): Record<string, unknown> {
  if (e instanceof LlmError) {
    if (e.code === 'overloaded') return { type: 'error', code: 'ai_busy', message: MESSAGES.busy };
    if (e.code === 'misconfigured') return { type: 'error', code: 'ai_misconfigured', message: MESSAGES.misconfigured };
    if (e.code === 'no_credit') return { type: 'error', code: 'ai_unavailable', message: MESSAGES.unavailable };
  }
  return { type: 'error', code: 'ai_failed', message: MESSAGES.failed };
}

export async function safeGet(kv: Kv, key: string): Promise<string | null> {
  try {
    return await kv.get(key);
  } catch {
    return null;
  }
}

export async function safeSet(kv: Kv, key: string, value: string, ttl: number) {
  try {
    await kv.set(key, value, ttl);
  } catch {
    // Caching is best effort.
  }
}

type Stop = StopReason | 'time_limit';

interface ModelResult {
  usage: LlmUsage;
  stop: Stop;
}

/**
 * Calls the model and feeds streamed JSON to onEvent. If the model nests the
 * expected array somewhere unexpected, the full response is searched for it at
 * the end. Stops at the deadline and reports 'time_limit', keeping what arrived.
 */
async function runModel(
  opts: { apiKey: string; baseUrl: string; model: string; user: string; maxTokens: number; effort: Effort; field: string; strings: string[]; userId: string; deadline: number },
  ctx: ServerContext,
  signal: AbortSignal,
  onEvent: (e: StreamEvent) => void,
  send: Send
): Promise<ModelResult> {
  const parser = new JsonItemStream([opts.field]);
  const usage: LlmUsage = { inputTokens: 0, outputTokens: 0, cacheHitTokens: 0, cacheMissTokens: 0, reasoningTokens: 0 };
  let stop: Stop = 'interrupted';
  let text = '';
  let items = 0;
  const seenStrings = new Set<string>();
  const emit = (e: StreamEvent) => {
    if (e.kind === 'item') items++;
    else seenStrings.add(e.field);
    onEvent(e);
  };

  const timer = new AbortController();
  const timeout = setTimeout(() => timer.abort(), Math.max(1000, opts.deadline - Date.now()));
  const onAbort = () => timer.abort();
  signal.addEventListener('abort', onAbort);
  let lastPing = Date.now();
  try {
    for await (const ev of streamJson({
      apiKey: opts.apiKey,
      baseUrl: opts.baseUrl,
      model: opts.model,
      system: SYSTEM_PROMPT,
      user: opts.user,
      maxTokens: opts.maxTokens,
      effort: opts.effort,
      userId: opts.userId,
      signal: timer.signal,
      fetchImpl: ctx.fetchImpl,
    })) {
      if (ev.type === 'text') {
        text += ev.text;
        parser.push(ev.text).forEach(emit);
      } else if (ev.type === 'thinking') {
        // Keep the connection visibly alive while the model reasons before answering.
        if (Date.now() - lastPing > PING_EVERY_MS) {
          lastPing = Date.now();
          send({ type: 'ping' });
        }
      } else if (ev.type === 'usage') Object.assign(usage, ev.usage);
      else stop = ev.reason;
    }
  } catch (e) {
    if (signal.aborted) throw e;
    if (!timer.signal.aborted) throw e;
    stop = 'time_limit';
  } finally {
    clearTimeout(timeout);
    signal.removeEventListener('abort', onAbort);
  }

  // Fallback: the JSON was valid but not where the stream parser looked.
  if (items === 0 && text.trim()) {
    try {
      const whole = JSON.parse(text) as unknown;
      for (const k of opts.strings) {
        if (seenStrings.has(k)) continue;
        const value = stringField(whole, k, k.replace(/_(\w)/g, (_m, c: string) => c.toUpperCase()));
        if (value) emit({ kind: 'string', field: k, value });
      }
      (findArray(whole, [opts.field, 'items', 'pillars', 'clusters']) ?? []).forEach(item => emit({ kind: 'item', field: opts.field, item }));
    } catch {
      // Incomplete JSON (time limit or max tokens): keep what streamed.
    }
  }
  return { usage, stop };
}

function usageSummary(model: string, usage: LlmUsage, at: number, prices?: string) {
  return { model, ...usage, peak: isPeak(at), costUsd: costUsd(model, usage, at, prices) };
}

export function log(ctx: ServerContext, entry: Record<string, unknown>) {
  (ctx.log ?? (e => console.info(JSON.stringify(e))))({ event: 'topical_map_ai', ...entry });
}

// ---------------------------------------------------------------------------
// GET /api/topical-map/status
// ---------------------------------------------------------------------------

export async function handleStatus(_request: Request, ctx: ServerContext): Promise<Response> {
  const s = settings(ctx.env);
  const secret = sessionSecret(ctx.env);
  const data = !!(s.dataLogin && s.dataPassword);
  if (!secret) return json(200, { ai: false, data: false, sites: false, reason: 'not_configured', message: MESSAGES.disabled });
  if (s.turnstileSecret && !s.turnstileSiteKey) return json(200, { ai: false, data: false, sites: false, reason: 'misconfigured', message: MESSAGES.misconfigured });
  if (!s.apiKey && !data) return json(200, { ai: false, data: false, sites: true, reason: 'not_configured', message: MESSAGES.disabled, turnstileSiteKey: s.turnstileSecret ? s.turnstileSiteKey : null });
  const kv = ctx.kv ?? createKv(ctx.env, ctx.fetchImpl);
  const visitor = await visitorId(secret, ctx.ip);
  const used = Number((await safeGet(kv, `tm:maps:${visitor}:${dayStamp(ctx.now?.())}`)) ?? 0);
  return json(200, {
    ai: !!s.apiKey,
    data,
    sites: true,
    ...(s.apiKey ? {} : { reason: 'not_configured', message: MESSAGES.disabled }),
    turnstileSiteKey: s.turnstileSecret ? s.turnstileSiteKey : null,
    remainingMaps: Math.max(0, s.mapsPerVisitor - used),
    dailyLimit: s.mapsPerVisitor,
    store: kv.kind,
  });
}

// ---------------------------------------------------------------------------
// Shared guard: validation, bot check, session
// ---------------------------------------------------------------------------

export type Guarded<T> = { ok: true; input: T; visitor: string; secret: string; kv: Kv; session: Session | null } | { ok: false; response: Response };

type Settings = ReturnType<typeof settings>;
export const needsSecretOnly = () => null;
const needsAi = (s: Settings) => (s.apiKey ? null : { code: 'ai_disabled', message: MESSAGES.disabled });
export const needsData = (s: Settings) => (s.dataLogin && s.dataPassword ? null : { code: 'data_disabled', message: MESSAGES.noData });

export async function guard<T extends { turnstileToken?: string; session?: string }>(
  request: Request,
  ctx: ServerContext,
  validate: (v: unknown) => { success: true; data: T } | { success: false },
  allowSession: boolean,
  available: (s: Settings) => { code: string; message: string } | null = needsAi
): Promise<Guarded<T>> {
  const s = settings(ctx.env);
  const secret = sessionSecret(ctx.env);
  const missing = available(s);
  if (missing || !secret) return { ok: false, response: json(503, missing ?? { code: 'ai_disabled', message: MESSAGES.disabled }) };
  let body: unknown;
  try {
    body = await readBody(request);
  } catch {
    return { ok: false, response: json(400, { code: 'bad_request', message: MESSAGES.badRequest }) };
  }
  const parsed = validate(body);
  if (!parsed.success) return { ok: false, response: json(400, { code: 'bad_request', message: MESSAGES.badRequest }) };
  const input = parsed.data;
  const visitor = await visitorId(secret, ctx.ip);
  const now = ctx.now?.() ?? Date.now();
  const session = allowSession && input.session ? await verifySession(secret, input.session, visitor, now) : null;
  if (!session && s.turnstileSecret) {
    const passed = input.turnstileToken ? await verifyTurnstile(s.turnstileSecret, input.turnstileToken, ctx.ip, ctx.fetchImpl) : false;
    if (!passed) return { ok: false, response: json(403, { code: 'verification_failed', message: MESSAGES.verification }) };
  }
  return { ok: true, input, visitor, secret, kv: ctx.kv ?? createKv(ctx.env, ctx.fetchImpl), session };
}

/** Counts a request against the visitor's and the site's daily limits. */
type SpendKind = 'maps' | 'expands' | 'keywords' | 'serps' | 'briefs' | 'sitemaps';

const SPEND_LABELS: Record<SpendKind, (limit: number) => string> = {
  maps: n => `today’s ${n} AI-generated maps`,
  expands: () => 'today’s AI expansions',
  keywords: n => `today’s keyword data allowance (${n} keywords)`,
  serps: n => `today’s search-results allowance (${n} keywords)`,
  briefs: n => `today’s ${n} AI briefs`,
  sitemaps: n => `today’s ${n} sitemap fetches`,
};

/** Counts `by` units against the visitor's and the site's daily limits. */
export async function spend(kv: Kv, kind: SpendKind, visitor: string, perVisitor: number, perDay: number, now: number, by = 1): Promise<Response | null> {
  const day = dayStamp(now);
  const ttl = secondsUntilReset(now);
  const generation = kind === 'maps' || kind === 'expands';
  try {
    const mine = await hit(kv, `tm:${kind}:${visitor}:${day}`, perVisitor, ttl, by);
    if (!mine.ok) {
      const rest = generation ? 'Templates still work, and the limit resets at midnight UTC.' : 'It resets at midnight UTC.';
      return json(429, { code: 'rate_limited', message: `You’ve used ${SPEND_LABELS[kind](perVisitor)}. ${rest}`, retryAfter: ttl });
    }
    const all = await hit(kv, `tm:${kind}:all:${day}`, perDay, ttl, by);
    if (!all.ok) {
      const subject = generation
        ? 'AI generation has reached its'
        : kind === 'briefs'
          ? 'AI briefs have reached their'
          : kind === 'sitemaps'
            ? 'Sitemap fetching has reached its'
            : 'Keyword data has reached its';
      const rest = generation ? 'Templates still work, and it resets at midnight UTC.' : 'It resets at midnight UTC.';
      return json(429, { code: 'budget_reached', message: `${subject} daily limit on this site. ${rest}`, retryAfter: ttl });
    }
  } catch {
    // If limits can't be checked, don't spend money blind.
    return json(503, { code: 'ai_unavailable', message: MESSAGES.unavailable });
  }
  return null;
}

export const withoutAuth = <T extends { turnstileToken?: string; session?: string }>(input: T) => {
  const { turnstileToken: _t, session: _s, ...rest } = input;
  return rest;
};

/** Ends a stream: reports refusals and empty answers, caches complete answers. */
async function finish(
  send: Send,
  ctx: ServerContext,
  kv: Kv,
  result: { stop: Stop; emitted: number; summary: Record<string, unknown>; kind: string; started: number; cacheKey: string; cacheValue: () => string }
) {
  log(ctx, { kind: result.kind, stop: result.stop, items: result.emitted, ms: Date.now() - result.started, ...result.summary });
  if (result.emitted === 0) {
    send({
      type: 'error',
      code: result.stop === 'filtered' ? 'refused' : result.stop === 'time_limit' ? 'ai_busy' : 'ai_empty',
      message: result.stop === 'filtered' ? MESSAGES.refused : result.stop === 'time_limit' ? MESSAGES.busy : MESSAGES.empty,
    });
    return;
  }
  if (result.stop === 'complete') await safeSet(kv, result.cacheKey, result.cacheValue(), CACHE_TTL_S);
  send({ type: 'done', cached: false, truncated: result.stop !== 'complete', usage: result.summary });
}

// ---------------------------------------------------------------------------
// POST /api/topical-map/plan: the pillars (clusters come per pillar from /expand)
// ---------------------------------------------------------------------------

export async function handlePlan(request: Request, ctx: ServerContext): Promise<Response> {
  const started = Date.now();
  const g = await guard(request, ctx, v => planInput.safeParse(v), false);
  if (!g.ok) return g.response;
  const s = settings(ctx.env);
  const { input, kv, visitor, secret } = g;
  const now = ctx.now?.() ?? Date.now();
  const size = SIZES[input.size];
  const cacheKey = `tm:cache:plan:${await sha256Hex(JSON.stringify([PROMPT_VERSION, s.planModel, withoutAuth(input)]))}`;
  const cached = await safeGet(kv, cacheKey);
  if (!cached) {
    const refused = await spend(kv, 'maps', visitor, s.mapsPerVisitor, s.mapsPerDay, now);
    if (refused) return refused;
  }
  // The session covers this map's follow-up requests (one per pillar, plus retries).
  const session: Session = { sid: crypto.randomUUID(), visitor, exp: now + SESSION_TTL_MS, fills: size.pillars + 2 };
  const token = await signSession(secret, session);

  return ndjson(
    ctx.signal ?? request.signal,
    async (send, signal) => {
      send({ type: 'session', token, exp: session.exp });
      if (cached) {
        const data = JSON.parse(cached) as { centralEntity: string; sourceContext: string; pillars: OutlineItem[] };
        send({ type: 'meta', centralEntity: data.centralEntity, sourceContext: data.sourceContext });
        data.pillars.forEach(item => send({ type: 'pillar', item }));
        send({ type: 'done', cached: true, truncated: false, usage: null });
        log(ctx, { kind: 'plan', cached: true });
        return;
      }
      const seen = seenFrom(input.existingPillars);
      const pillars: OutlineItem[] = [];
      const meta = { centralEntity: '', sourceContext: '' };
      const { usage, stop } = await runModel(
        {
          apiKey: s.apiKey!,
          baseUrl: s.baseUrl,
          model: s.planModel,
          user: planPrompt(input, size),
          maxTokens: planMaxTokens(size, s.planEffort !== 'none'),
          effort: s.planEffort,
          field: 'pillars',
          strings: ['central_entity', 'source_context'],
          userId: visitor,
          deadline: started + s.timeLimitMs,
        },
        ctx,
        signal,
        ev => {
          if (ev.kind === 'string' && (ev.field === 'central_entity' || ev.field === 'source_context')) {
            const key = ev.field === 'central_entity' ? 'centralEntity' : 'sourceContext';
            meta[key] = ev.value.replace(/\s+/g, ' ').trim().slice(0, key === 'centralEntity' ? 160 : 600);
            if (meta[key]) send({ type: 'meta', [key]: meta[key] });
          } else if (ev.kind === 'item' && pillars.length < size.pillars) {
            const item = pillarItem(ev.item);
            const [kept] = item ? dedupe([item], seen, [1]) : [];
            if (kept) {
              pillars.push(kept);
              send({ type: 'pillar', item: kept });
            }
          }
        },
        send
      );
      await finish(send, ctx, kv, {
        stop,
        emitted: pillars.length,
        summary: usageSummary(s.planModel, usage, now, s.prices),
        kind: 'plan',
        started,
        cacheKey,
        cacheValue: () => JSON.stringify({ ...meta, pillars }),
      });
    },
    ctx
  );
}

// ---------------------------------------------------------------------------
// POST /api/topical-map/expand: a pillar's clusters and articles, more articles
// for a cluster, or articles for a pillar's empty clusters
// ---------------------------------------------------------------------------

export async function handleExpand(request: Request, ctx: ServerContext): Promise<Response> {
  const started = Date.now();
  const g = await guard(request, ctx, v => expandInput.safeParse(v), true);
  if (!g.ok) return g.response;
  const s = settings(ctx.env);
  const { input, kv, visitor, secret } = g;
  const now = ctx.now?.() ?? Date.now();
  const size = SIZES[input.size];
  if (input.mode === 'fill' ? !input.pillar || !input.clusters : !input.target || !input.count) {
    return json(400, { code: 'bad_request', message: MESSAGES.badRequest });
  }

  // New clusters shape the map, so they use the planning model; thinking stays off for speed.
  const model = input.mode === 'more' && input.target?.depth === 0 ? s.planModel : s.fillModel;
  const effort = s.fillEffort;
  const cacheKey = `tm:cache:expand:${await sha256Hex(JSON.stringify([PROMPT_VERSION, model, effort, withoutAuth(input)]))}`;
  const cached = await safeGet(kv, cacheKey);

  // A new map's follow-up requests are covered by its session, not the expansion allowance.
  let covered = false;
  if (g.session) {
    try {
      covered = (await kv.incr(`tm:fills:${g.session.sid}`, SESSION_TTL_MS / 1000)) <= g.session.fills;
    } catch {
      covered = false;
    }
  }
  if (!cached && !covered) {
    const refused = await spend(kv, 'expands', visitor, s.expandsPerVisitor, s.expandsPerDay, now);
    if (refused) return refused;
  }
  const session: Session = g.session
    ? { ...g.session, exp: now + SESSION_TTL_MS }
    : { sid: crypto.randomUUID(), visitor, exp: now + SESSION_TTL_MS, fills: 0 };
  const token = await signSession(secret, session);

  return ndjson(
    ctx.signal ?? request.signal,
    async (send, signal) => {
      send({ type: 'session', token, exp: session.exp });
      if (cached) {
        (JSON.parse(cached) as Record<string, unknown>[]).forEach(ev => send(ev));
        send({ type: 'done', cached: true, truncated: false, usage: null });
        log(ctx, { kind: `expand_${input.mode}`, cached: true });
        return;
      }
      const seen = seenFrom([...input.existingTitles, ...(input.target?.existingChildren ?? [])]);
      const events: Record<string, unknown>[] = [];
      const emit = (ev: Record<string, unknown>) => {
        events.push(ev);
        send(ev);
      };
      const common = { apiKey: s.apiKey!, baseUrl: s.baseUrl, model, effort, userId: visitor, deadline: started + s.timeLimitMs, strings: [] };
      let result: ModelResult;

      if (input.mode === 'fill') {
        const keys = new Set(input.clusters!.map(c => c.key));
        result = await runModel(
          {
            ...common,
            user: fillPrompt({ ...input, pillar: input.pillar!, clusters: input.clusters! }, size.supporting),
            maxTokens: fillMaxTokens(input.clusters!.length, size.supporting, effort !== 'none'),
            field: 'clusters',
          },
          ctx,
          signal,
          ev => {
            if (ev.kind !== 'item' || !ev.item || typeof ev.item !== 'object') return;
            const raw = ev.item as Record<string, unknown>;
            const key = String(raw.key ?? '').trim().toLowerCase();
            if (!keys.has(key)) return;
            keys.delete(key);
            const list = ['supporting', 'supporting_articles', 'articles', 'items'].map(k => raw[k]).find(Array.isArray) ?? [];
            const items = dedupe(
              (list as unknown[]).map(supportingItem).filter((i): i is OutlineItem => i !== null),
              seen,
              [size.supporting]
            );
            emit({ type: 'cluster', key, items });
          },
          send
        );
      } else {
        const target = input.target!;
        let count = 0;
        result = await runModel(
          {
            ...common,
            user: morePrompt({ ...input, target }, input.count!, size.supporting),
            maxTokens: moreMaxTokens(target.depth, input.count!, size.supporting, effort !== 'none'),
            field: 'items',
          },
          ctx,
          signal,
          ev => {
            if (ev.kind !== 'item' || count >= input.count!) return;
            const item = target.depth === 0 ? clusterItem(ev.item) : supportingItem(ev.item);
            const [kept] = item ? dedupe([item], seen, [1, size.supporting]) : [];
            if (kept) {
              count++;
              emit({ type: 'item', item: kept });
            }
          },
          send
        );
      }

      await finish(send, ctx, kv, {
        stop: result.stop,
        emitted: events.length,
        summary: usageSummary(model, result.usage, now, s.prices),
        kind: `expand_${input.mode}${input.target ? `_level${input.target.depth + 1}` : ''}`,
        started,
        cacheKey,
        cacheValue: () => JSON.stringify(events),
      });
    },
    ctx
  );
}
