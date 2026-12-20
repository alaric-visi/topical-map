// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { JsonItemStream } from '../json-stream';
import { handlePlan, handleExpand, handleStatus, ServerContext } from '../handlers';
import { MemoryKv, NetlifyBlobsKv, UpstashKv, BlobStore, createKv } from '../kv';
import { signSession, visitorId, sessionSecret } from '../guard';
import { costUsd, isPeak } from '../pricing';

// ---------------------------------------------------------------------------
// A fake DeepSeek API streaming OpenAI-style chunks
// ---------------------------------------------------------------------------

type Turn = { json?: unknown; raw?: string; finish?: string; status?: number; thinking?: boolean; error?: string; hangAfter?: number };

function sse(turn: Turn, signal?: AbortSignal): Response {
  if (turn.status && turn.status !== 200) return new Response(JSON.stringify({ error: { message: turn.error ?? 'nope' } }), { status: turn.status });
  const text = turn.raw ?? JSON.stringify(turn.json ?? {});
  const chunk = (delta: Record<string, unknown>, extra: Record<string, unknown> = {}) =>
    `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', model: 'deepseek-flash', choices: [{ index: 0, delta, finish_reason: null, ...extra }] })}\n\n`;
  const parts: string[] = [': keep-alive\n\n', chunk({ role: 'assistant', content: '' })];
  if (turn.thinking) parts.push(chunk({ reasoning_content: '{"pillars": [{"title": "NOT JSON' }), ': keep-alive\n\n');
  const pieces: string[] = [];
  for (let i = 0; i < text.length; i += 7) pieces.push(chunk({ content: text.slice(i, i + 7) }));
  const cut = turn.hangAfter !== undefined ? Math.min(turn.hangAfter, pieces.length) : pieces.length;
  parts.push(...pieces.slice(0, cut));
  const tail =
    `data: ${JSON.stringify({
      id: 'x',
      object: 'chat.completion.chunk',
      choices: [{ index: 0, delta: { content: '' }, finish_reason: turn.finish ?? 'stop' }],
      usage: { prompt_tokens: 1200, completion_tokens: 3000, prompt_cache_hit_tokens: 200, prompt_cache_miss_tokens: 1000, completion_tokens_details: { reasoning_tokens: turn.thinking ? 400 : 0 } },
    })}\n\n` + 'data: [DONE]\n\n';
  const bytes = new TextEncoder().encode(parts.join(''));
  return new Response(
    new ReadableStream({
      start(c) {
        for (let i = 0; i < bytes.length; i += 97) c.enqueue(bytes.slice(i, i + 97));
        if (turn.hangAfter !== undefined) {
          signal?.addEventListener('abort', () => c.error(new DOMException('Aborted', 'AbortError')));
          return;
        }
        c.enqueue(new TextEncoder().encode(tail));
        c.close();
      },
    }),
    { status: 200, headers: { 'content-type': 'text/event-stream' } }
  );
}

let turns: Turn[] = [];
let calls: { url: string; headers: Record<string, string>; body: Record<string, any> }[] = [];
const fakeFetch: typeof fetch = async (url, init) => {
  const u = String(url);
  if (u.includes('turnstile')) {
    const token = (init!.body as URLSearchParams).get('response');
    return new Response(JSON.stringify({ success: token === 'good' }));
  }
  if (u.startsWith('https://api.deepseek.com/')) {
    calls.push({ url: u, headers: init!.headers as Record<string, string>, body: JSON.parse(String(init!.body)) });
    return sse(turns.shift() ?? { json: {} }, init!.signal ?? undefined);
  }
  throw new Error('unexpected fetch ' + u);
};

let kv: MemoryKv;
let logs: Record<string, any>[] = [];
const WEDNESDAY_PEAK = Date.UTC(2026, 9, 14, 7, 30); // Wed 07:30 UTC
const SATURDAY = Date.UTC(2026, 9, 17, 7, 30);
const baseEnv: Record<string, string> = { DSEEK: 'sk-deepseek-test', TOPICAL_MAP_STORE: 'memory' };
let env: Record<string, string> = { ...baseEnv };
let now = WEDNESDAY_PEAK;
const ctx = (ip = '203.0.113.7'): ServerContext => ({ env: k => env[k], ip, fetchImpl: fakeFetch, kv, log: e => logs.push(e), now: () => now });

const post = (body: unknown) => new Request('https://site.test/api/topical-map/x', { method: 'POST', body: JSON.stringify(body) });
const events = async (res: Response) => (await res.text()).trim().split('\n').filter(Boolean).map(l => JSON.parse(l));

const site = { businessType: 'affiliate', sourceContext: 'Affiliate site reviewing espresso machines for UK buyers', locale: { country: 'GB', language: 'en' } };
const planBody = (extra: Record<string, unknown> = {}) => ({ ...site, seed: 'espresso machines', size: 'small', existingPillars: [], ...extra });

const topic = (title: string, extra: Record<string, unknown> = {}) => ({ title, target_keyword: title.toLowerCase(), intent: 'Commercial', section: 'CORE', questions: ['Is it worth it?', 'How much?'], ...extra });
const planJson = {
  central_entity: 'Espresso machine',
  source_context: 'An affiliate site comparing espresso machines for UK home baristas.',
  pillars: ['Machine Types', 'Buying an Espresso Machine', 'Maintenance', 'Duplicate'].map((p, i) => ({
    ...topic(i === 3 ? 'Machine Types' : p),
    attribute: p.toLowerCase(),
    attribute_type: i === 0 ? 'root' : 'rare',
    rationale: 'Buyers compare this first.',
  })),
};

beforeEach(() => {
  turns = [];
  calls = [];
  logs = [];
  kv = new MemoryKv();
  env = { ...baseEnv };
  now = WEDNESDAY_PEAK;
});

// ---------------------------------------------------------------------------

describe('JsonItemStream', () => {
  it('emits each array item and top-level string as soon as it completes, whatever the chunking', () => {
    const doc = {
      central_entity: 'Tea "leaf" {x} [y] \\ done',
      pillars: [{ title: 'A } ] tricky', n: [1, { deep: '[' }] }, { title: 'B' }],
      other: [{ title: 'ignored' }],
      source_context: 'last',
    };
    const text = JSON.stringify(doc, null, 2);
    for (const size of [1, 3, 17, text.length]) {
      const s = new JsonItemStream(['pillars']);
      const out = [];
      for (let i = 0; i < text.length; i += size) out.push(...s.push(text.slice(i, i + size)));
      expect(out).toEqual([
        { kind: 'string', field: 'central_entity', value: doc.central_entity },
        { kind: 'item', field: 'pillars', item: doc.pillars[0] },
        { kind: 'item', field: 'pillars', item: doc.pillars[1] },
        { kind: 'string', field: 'source_context', value: 'last' },
      ]);
    }
  });
});

describe('pricing', () => {
  it('knows DeepSeek’s peak windows and prices peak at double off-peak', () => {
    expect(isPeak(Date.UTC(2026, 9, 14, 0, 59))).toBe(false);
    expect(isPeak(Date.UTC(2026, 9, 14, 1, 0))).toBe(true);
    expect(isPeak(Date.UTC(2026, 9, 14, 4, 0))).toBe(false);
    expect(isPeak(Date.UTC(2026, 9, 14, 9, 59))).toBe(true);
    expect(isPeak(Date.UTC(2026, 9, 14, 10, 0))).toBe(false);
    expect(isPeak(SATURDAY)).toBe(false);
    const usage = { cacheMissTokens: 1000, cacheHitTokens: 200, outputTokens: 3000 };
    expect(costUsd('deepseek-flash', usage, WEDNESDAY_PEAK)).toBe(0.003901);
    expect(costUsd('deepseek-flash', usage, SATURDAY)).toBe(0.001951);
    expect(costUsd('unknown-model', usage, SATURDAY)).toBeNull();
  });
});

describe('status', () => {
  it('reports AI off without the DSEEK key, and remaining maps and the store with it', async () => {
    env = {};
    expect(await (await handleStatus(new Request('https://x'), ctx())).json()).toMatchObject({ ai: false, reason: 'not_configured' });
    env = { ...baseEnv, TURNSTILE_SECRET_KEY: 's', TURNSTILE_SITE_KEY: 'site-key' };
    expect(await (await handleStatus(new Request('https://x'), ctx())).json()).toMatchObject({ ai: true, turnstileSiteKey: 'site-key', remainingMaps: 5, store: 'memory' });
    env = { ...baseEnv, TURNSTILE_SECRET_KEY: 's' };
    expect(await (await handleStatus(new Request('https://x'), ctx())).json()).toMatchObject({ ai: false, reason: 'misconfigured' });
  });
});

describe('plan', () => {
  it('rejects requests when AI is off or input is invalid', async () => {
    env = {};
    expect((await handlePlan(post(planBody()), ctx())).status).toBe(503);
    env = { ...baseEnv };
    expect((await handlePlan(post(planBody({ seed: '' })), ctx())).status).toBe(400);
    expect((await handlePlan(post(planBody({ businessType: 'casino' })), ctx())).status).toBe(400);
    expect((await handlePlan(new Request('https://x', { method: 'POST', body: '{nope' }), ctx())).status).toBe(400);
  });

  it('sends a DeepSeek JSON-mode request and streams deduped pillars with costed usage', async () => {
    turns.push({ json: planJson, thinking: true });
    const res = await handlePlan(post(planBody()), ctx());
    expect(res.headers.get('content-type')).toContain('ndjson');
    const evs = await events(res);
    expect(evs[0].type).toBe('session');
    expect(evs.filter(e => e.type === 'meta')).toEqual([
      { type: 'meta', centralEntity: 'Espresso machine' },
      { type: 'meta', sourceContext: planJson.source_context },
    ]);
    const pillars = evs.filter(e => e.type === 'pillar').map(e => e.item);
    expect(pillars.map(p => p.title)).toEqual(['Machine Types', 'Buying an Espresso Machine', 'Maintenance']);
    expect(pillars[0]).toMatchObject({ intent: 'commercial', section: 'core', rationale: 'Root attribute: machine types. Buyers compare this first.', children: [] });
    expect(evs.at(-1)).toMatchObject({
      type: 'done',
      cached: false,
      truncated: false,
      usage: { model: 'deepseek-flash', inputTokens: 1200, outputTokens: 3000, cacheHitTokens: 200, reasoningTokens: 400, peak: true, costUsd: 0.003901 },
    });

    const call = calls[0];
    expect(call.url).toBe('https://api.deepseek.com/chat/completions');
    expect(call.headers.authorization).toBe('Bearer sk-deepseek-test');
    expect(call.body).toMatchObject({
      model: 'deepseek-flash',
      stream: true,
      stream_options: { include_usage: true },
      response_format: { type: 'json_object' },
      thinking: { type: 'enabled' },
      reasoning_effort: 'low',
    });
    expect(call.body.user_id).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(call.body.messages[0]).toMatchObject({ role: 'system' });
    expect(call.body.messages[0].content).toContain('GÜBÜR');
    expect(call.body.messages[0].content).toContain('JSON');
    expect(call.body.messages[1].content).toContain('Exactly 3 pillars');
    expect(call.body.messages[1].content).toContain('"attribute_type": "root"');
    expect(logs.at(-1)).toMatchObject({ event: 'topical_map_ai', kind: 'plan', costUsd: 0.003901, peak: true });
  });

  it('copes with camelCase keys and with the array nested somewhere unexpected', async () => {
    turns.push({ json: { map: { pillars: [{ title: 'Grinders', targetKeyword: 'Coffee Grinders', searchIntent: 'commercial', section: 'core', attributeType: 'unique', attribute: 'grinding' }] } } });
    const evs = await events(await handlePlan(post(planBody()), ctx()));
    const p = evs.find(e => e.type === 'pillar').item;
    expect(p).toMatchObject({ title: 'Grinders', targetKeyword: 'coffee grinders', intent: 'commercial', rationale: 'Unique attribute: grinding.' });
  });

  it('serves repeats from the cache without calling the model or using the allowance', async () => {
    turns.push({ json: planJson });
    await events(await handlePlan(post(planBody()), ctx()));
    const again = await events(await handlePlan(post(planBody({ turnstileToken: 'whatever' })), ctx()));
    expect(calls).toHaveLength(1);
    expect(again.filter(e => e.type === 'pillar')).toHaveLength(3);
    expect(again.at(-1)).toMatchObject({ type: 'done', cached: true });
    expect(await (await handleStatus(new Request('https://x'), ctx())).json()).toMatchObject({ remainingMaps: 4 });
  });

  it('limits each visitor per day and the whole site per day', async () => {
    for (let i = 0; i < 5; i++) {
      turns.push({ json: planJson });
      expect((await handlePlan(post(planBody({ seed: `seed ${i}` })), ctx())).status).toBe(200);
    }
    expect(await (await handlePlan(post(planBody({ seed: 'seed 6' })), ctx())).json()).toMatchObject({ code: 'rate_limited' });
    env = { ...baseEnv, TOPICAL_MAP_MAPS_PER_DAY: '5' };
    expect(await (await handlePlan(post(planBody({ seed: 'seed 7' })), ctx('198.51.100.1'))).json()).toMatchObject({ code: 'budget_reached' });
  });

  it('requires a passing Turnstile token when Turnstile is configured', async () => {
    env = { ...baseEnv, TURNSTILE_SECRET_KEY: 'secret', TURNSTILE_SITE_KEY: 'site' };
    expect((await handlePlan(post(planBody()), ctx())).status).toBe(403);
    expect((await handlePlan(post(planBody({ turnstileToken: 'bad' })), ctx())).status).toBe(403);
    turns.push({ json: planJson });
    expect((await handlePlan(post(planBody({ turnstileToken: 'good' })), ctx())).status).toBe(200);
  });

  it('maps DeepSeek errors and stop reasons to clear messages, and never caches partial results', async () => {
    env = { ...baseEnv, TOPICAL_MAP_MAPS_PER_VISITOR_PER_DAY: '20' };
    turns.push({ status: 402, error: 'Insufficient Balance' });
    expect((await events(await handlePlan(post(planBody({ seed: 'a' })), ctx()))).at(-1)).toMatchObject({ type: 'error', code: 'ai_unavailable' });
    expect(logs.find(l => l.kind === 'error')).toMatchObject({ code: 'no_credit', status: 402 });
    turns.push({ status: 401, error: 'Authentication Fails' });
    expect((await events(await handlePlan(post(planBody({ seed: 'b' })), ctx()))).at(-1)).toMatchObject({ type: 'error', code: 'ai_misconfigured' });
    turns.push({ status: 503 }, { status: 503 });
    expect((await events(await handlePlan(post(planBody({ seed: 'c' })), ctx()))).at(-1)).toMatchObject({ type: 'error', code: 'ai_busy' });
    expect(calls).toHaveLength(4); // one retry for 503
    turns.push({ json: {}, finish: 'content_filter' });
    expect((await events(await handlePlan(post(planBody({ seed: 'd' })), ctx()))).at(-1)).toMatchObject({ type: 'error', code: 'refused' });
    turns.push({ json: planJson, finish: 'length' }, { json: planJson });
    expect((await events(await handlePlan(post(planBody({ seed: 'e' })), ctx()))).at(-1)).toMatchObject({ type: 'done', truncated: true });
    await events(await handlePlan(post(planBody({ seed: 'e' })), ctx()));
    expect(calls).toHaveLength(7); // the truncated run was not cached
  });

  it('stops at the time limit, keeping the pillars that already arrived', async () => {
    env = { ...baseEnv, TOPICAL_MAP_TIME_LIMIT_SECONDS: '1' };
    const text = JSON.stringify(planJson);
    const firstPillarEnd = text.indexOf('"rationale":"Buyers compare this first."}') + 45;
    turns.push({ json: planJson, hangAfter: Math.ceil(firstPillarEnd / 7) });
    const t0 = Date.now();
    const evs = await events(await handlePlan(post(planBody()), ctx()));
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(evs.filter(e => e.type === 'pillar').map(e => e.item.title)).toEqual(['Machine Types']);
    expect(evs.at(-1)).toMatchObject({ type: 'done', truncated: true });
    expect(logs.at(-1)).toMatchObject({ kind: 'plan', stop: 'time_limit' });
  });
});

describe('expand', () => {
  const fillBody = (extra: Record<string, unknown> = {}) => ({
    ...site,
    mode: 'fill',
    size: 'small',
    centralEntity: 'Espresso machine',
    existingTitles: ['Already Here'],
    pillar: { title: 'Machine Types', targetKeyword: 'espresso machine types' },
    clusters: [
      { key: 'c1', title: 'Manual Machines', targetKeyword: 'manual espresso machine' },
      { key: 'c2', title: 'Automatic Machines', targetKeyword: 'automatic espresso machine' },
    ],
    ...extra,
  });
  const fillJson = {
    clusters: [
      { key: 'C1', supporting: [topic('Lever Machines'), topic('Already here'), topic('Spring Levers'), topic('Extra One')] },
      { key: 'c9', supporting: [topic('Ghost')] },
      { key: 'c2', supporting_articles: [topic('Bean to Cup')] },
    ],
  };
  const more = (depth: 0 | 1, count = 2) => ({
    ...site,
    mode: 'more',
    size: 'small',
    centralEntity: 'Espresso machine',
    existingTitles: [],
    count,
    target: { title: 'Machine Types', targetKeyword: '', depth, path: depth ? ['Machine Types'] : [], existingChildren: ['Manual Machines'] },
  });

  async function sessionFor(ip: string, fills = 3) {
    const secret = sessionSecret(k => env[k])!;
    return signSession(secret, { sid: 'sid-1', visitor: await visitorId(secret, ip), exp: Date.now() + 60000, fills });
  }

  it('fills clusters by key with thinking off, deduping before capping each cluster', async () => {
    turns.push({ json: fillJson });
    const evs = await events(await handleExpand(post({ ...fillBody(), session: await sessionFor('203.0.113.7') }), ctx()));
    expect(evs.filter(e => e.type === 'cluster')).toEqual([
      { type: 'cluster', key: 'c1', items: [expect.objectContaining({ title: 'Lever Machines' }), expect.objectContaining({ title: 'Spring Levers' })] },
      { type: 'cluster', key: 'c2', items: [expect.objectContaining({ title: 'Bean to Cup' })] },
    ]);
    expect(calls[0].body).toMatchObject({ model: 'deepseek-flash', thinking: { type: 'disabled' } });
    expect(calls[0].body.reasoning_effort).toBeUndefined();
    expect(calls[0].body.messages[1].content).toContain('Return exactly 2 supporting articles');
  });

  it('writes a pillar’s clusters with their articles, and covers a new map’s requests with its session', async () => {
    env = { ...baseEnv, TOPICAL_MAP_EXPANDS_PER_VISITOR_PER_DAY: '0', TOPICAL_MAP_PLAN_MODEL: 'deepseek-v4-pro' };
    const session = await sessionFor('203.0.113.7', 2);
    const branch = { items: [{ ...topic('Manual machines'), rationale: 'r', supporting: [] }, { ...topic('Dual Boilers'), rationale: 'r', supporting: [topic('Dual Boiler Pros'), topic('A'), topic('B')] }, { ...topic('Third'), rationale: 'r', children: [topic('C')] }] };
    turns.push({ json: branch });
    const evs = await events(await handleExpand(post({ ...more(0), session }), ctx()));
    const items = evs.filter(e => e.type === 'item').map(e => e.item);
    expect(items.map(i => i.title)).toEqual(['Dual Boilers', 'Third']); // existing child skipped, capped at 2
    expect(items[0].children.map((c: { title: string }) => c.title)).toEqual(['Dual Boiler Pros', 'A']);
    expect(items[1].children.map((c: { title: string }) => c.title)).toEqual(['C']);
    expect(calls[0].body.model).toBe('deepseek-v4-pro');
    expect(calls[0].body.messages[1].content).toContain('"supporting": [');
    turns.push({ json: branch });
    expect((await handleExpand(post({ ...more(0), session, existingTitles: ['x'] }), ctx())).status).toBe(200);
    expect((await handleExpand(post({ ...more(0), session, existingTitles: ['y'] }), ctx())).status).toBe(429); // allowance used up
    turns.push({ json: { items: [topic('Tamping Basics')] } });
    env = { ...baseEnv };
    await events(await handleExpand(post(more(1)), ctx()));
    expect(calls.at(-1)!.body.model).toBe('deepseek-flash');
  });

  it('rejects a session from another visitor and falls back to the bot check', async () => {
    env = { ...baseEnv, TURNSTILE_SECRET_KEY: 'secret', TURNSTILE_SITE_KEY: 'site' };
    const stolen = await sessionFor('192.0.2.50');
    expect((await handleExpand(post({ ...fillBody(), session: stolen }), ctx())).status).toBe(403);
    turns.push({ json: fillJson });
    expect((await handleExpand(post({ ...fillBody(), session: stolen, turnstileToken: 'good' }), ctx())).status).toBe(200);
  });

  it('rejects a fill without clusters', async () => {
    expect((await handleExpand(post(fillBody({ clusters: undefined })), ctx())).status).toBe(400);
  });
});

describe('storage', () => {
  it('Upstash: starts a counter with its expiry, then increments, using the REST pipeline', async () => {
    const store = new Map<string, string>();
    const sent: unknown[] = [];
    const upstash: typeof fetch = async (url, init) => {
      expect(String(url)).toBe('https://redis.example/pipeline');
      const cmds = JSON.parse(String(init!.body)) as string[][];
      sent.push(cmds);
      return new Response(
        JSON.stringify(
          cmds.map(([cmd, key, value, , , nx]) => {
            if (cmd === 'SET') {
              if (nx === 'NX' && store.has(key)) return { result: null };
              store.set(key, value);
              return { result: 'OK' };
            }
            if (cmd === 'INCR') {
              const n = Number(store.get(key) ?? 0) + 1;
              store.set(key, String(n));
              return { result: n };
            }
            return { result: store.get(key) ?? null };
          })
        )
      );
    };
    const up = new UpstashKv('https://redis.example/', 'tok', upstash);
    expect(await up.incr('k', 60)).toBe(1);
    expect(await up.incr('k', 60)).toBe(2);
    await up.set('c', 'cached', 10);
    expect(await up.get('c')).toBe('cached');
    expect(sent[0]).toEqual([['SET', 'k', '0', 'EX', '60', 'NX'], ['INCR', 'k']]);
  });

  it('Netlify Blobs: counts correctly under concurrent requests and honours expiry', async () => {
    // A fake store with real conditional-write semantics and a delay that forces races.
    const data = new Map<string, { value: unknown; etag: string }>();
    let version = 0;
    const tick = () => new Promise(r => setTimeout(r, Math.random() * 3));
    const store: BlobStore = {
      async getWithMetadata(key) {
        await tick();
        const hit = data.get(key);
        return hit ? { data: structuredClone(hit.value), etag: hit.etag } : null;
      },
      async setJSON(key, value, opts = {}) {
        await tick();
        const hit = data.get(key);
        if (opts.onlyIfNew && hit) return { modified: false };
        if (opts.onlyIfMatch && hit?.etag !== opts.onlyIfMatch) return { modified: false };
        data.set(key, { value: structuredClone(value), etag: `e${++version}` });
        return { modified: true };
      },
    };
    let clock = 1_000_000;
    const blobs = new NetlifyBlobsKv(async () => store, () => clock);
    const results = await Promise.all(Array.from({ length: 6 }, () => blobs.incr('tm:maps:v:2026-10-14', 60)));
    expect([...results].sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(await blobs.get('tm:maps:v:2026-10-14')).toBe('6');
    expect([...data.keys()]).toEqual(['tm/maps/v/2026-10-14']);
    clock += 61_000;
    expect(await blobs.get('tm:maps:v:2026-10-14')).toBeNull();
    expect(await blobs.incr('tm:maps:v:2026-10-14', 60)).toBe(1);
  });

  describe('choosing a store', () => {
    afterEach(() => {
      delete (globalThis as { Netlify?: unknown }).Netlify;
    });
    it('prefers Upstash, then Netlify Blobs on Netlify, then memory; TOPICAL_MAP_STORE overrides', () => {
      const e = (vars: Record<string, string>) => (k: string) => vars[k];
      expect(createKv(e({})).kind).toBe('memory');
      (globalThis as { Netlify?: unknown }).Netlify = {};
      expect(createKv(e({})).kind).toBe('netlify-blobs');
      expect(createKv(e({ UPSTASH_REDIS_REST_URL: 'https://r', UPSTASH_REDIS_REST_TOKEN: 't' })).kind).toBe('upstash');
      expect(createKv(e({ TOPICAL_MAP_STORE: 'memory' })).kind).toBe('memory');
      expect(createKv(e({ TOPICAL_MAP_STORE: 'netlify', UPSTASH_REDIS_REST_URL: 'https://r', UPSTASH_REDIS_REST_TOKEN: 't' })).kind).toBe('netlify-blobs');
    });
  });
});
