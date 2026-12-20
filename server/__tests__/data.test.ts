// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import { handleMetrics, handleSerp, handleBrief } from '../data-handlers';
import { handleStatus, ServerContext } from '../handlers';
import { MemoryKv } from '../kv';
import { locationCode } from '../locations';

const KNOWN: Record<string, { v: number; kd: number; cpc: number; intent: string }> = {
  'espresso machines': { v: 40500, kd: 62, cpc: 1.2, intent: 'commercial' },
  'best espresso machine': { v: 22200, kd: 55, cpc: 1.5, intent: 'commercial' },
  'how to descale an espresso machine': { v: 2900, kd: 18, cpc: 0.4, intent: 'informational' },
};
const SERPS: Record<string, string[]> = {
  'espresso machines': ['https://a.com/espresso', 'https://b.com/machines', 'https://c.com/x'],
  'best espresso machine': ['https://a.com/espresso', 'https://b.com/machines', 'https://d.com/best'],
};

let dfsCalls: { path: string; auth: string; body: any }[] = [];
let llmCalls: any[] = [];
let dfsMode: 'ok' | 'auth' | 'funds' = 'ok';
let serpDelay = 0;
let llmReply: unknown = null;

function sse(json: unknown): Response {
  const text = typeof json === 'string' ? json : JSON.stringify(json);
  const chunk = (o: unknown) => `data: ${JSON.stringify(o)}\n\n`;
  const body =
    chunk({ choices: [{ index: 0, delta: { content: text }, finish_reason: null }] }) +
    chunk({ choices: [{ index: 0, delta: { content: '' }, finish_reason: 'stop' }], usage: { prompt_tokens: 2000, completion_tokens: 900, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: 2000 } }) +
    'data: [DONE]\n\n';
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

const fakeFetch: typeof fetch = async (url, init) => {
  const u = String(url);
  if (u.startsWith('https://api.dataforseo.com/v3/')) {
    const path = u.slice('https://api.dataforseo.com/v3/'.length);
    const body = JSON.parse(String(init!.body));
    dfsCalls.push({ path, auth: (init!.headers as Record<string, string>).authorization, body });
    if (dfsMode === 'auth') return new Response(JSON.stringify({ status_code: 40100, status_message: 'You are not authorized to access this resource.' }), { status: 401 });
    if (dfsMode === 'funds') return new Response(JSON.stringify({ status_code: 40200, status_message: 'Payment Required.' }), { status: 402 });
    const task = body[0];
    if (path === 'dataforseo_labs/google/keyword_overview/live') {
      const items = (task.keywords as string[])
        .filter(k => KNOWN[k])
        .map(k => ({ keyword: k, keyword_info: { search_volume: KNOWN[k].v, cpc: KNOWN[k].cpc }, keyword_properties: { keyword_difficulty: KNOWN[k].kd }, search_intent_info: { main_intent: KNOWN[k].intent } }));
      return new Response(JSON.stringify({ status_code: 20000, cost: 0.01 + items.length * 0.0001, tasks: [{ status_code: 20000, result: [{ items }] }] }));
    }
    if (path === 'serp/google/organic/live/regular') {
      if (serpDelay) await new Promise(r => setTimeout(r, serpDelay));
      const urls = SERPS[task.keyword] ?? [`https://${task.keyword.replace(/\W+/g, '-')}.example/`];
      const items = [{ type: 'paid', url: 'https://ad.example/' }, ...urls.map((url, i) => ({ type: 'organic', rank_group: i + 1, url, title: `Result ${i + 1}`, description: 'Snippet' }))];
      return new Response(JSON.stringify({ status_code: 20000, cost: 0.002, tasks: [{ status_code: 20000, result: [{ keyword: task.keyword, item_types: ['organic', 'people_also_ask'], items }] }] }));
    }
  }
  if (u === 'https://api.deepseek.com/chat/completions') {
    llmCalls.push(JSON.parse(String(init!.body)));
    return sse(llmReply);
  }
  throw new Error('unexpected fetch ' + u);
};

let kv: MemoryKv;
let logs: Record<string, any>[] = [];
const fullEnv = { DSEEK: 'sk-test', DATAFORSEO_LOGIN: 'me@site.com', DATAFORSEO_PASSWORD: 'pw', TOPICAL_MAP_STORE: 'memory' };
let env: Record<string, string> = { ...fullEnv };
const ctx = (ip = '203.0.113.7'): ServerContext => ({ env: k => env[k], ip, fetchImpl: fakeFetch, kv, log: e => logs.push(e) });
const post = (body: unknown) => new Request('https://site.test/api/x', { method: 'POST', body: JSON.stringify(body) });
const GB = { country: 'GB', language: 'en' };

beforeEach(() => {
  dfsCalls = [];
  llmCalls = [];
  logs = [];
  dfsMode = 'ok';
  serpDelay = 0;
  kv = new MemoryKv();
  env = { ...fullEnv };
});

describe('locations', () => {
  it('maps ISO countries to DataForSEO location codes', () => {
    expect(locationCode('GB')).toBe(2826);
    expect(locationCode('us')).toBe(2840);
    expect(locationCode('DE')).toBe(2276);
    expect(locationCode('ZZ')).toBeNull();
  });
});

describe('status', () => {
  it('reports keyword data separately from AI generation', async () => {
    expect(await (await handleStatus(new Request('https://x'), ctx())).json()).toMatchObject({ ai: true, data: true });
    env = { DATAFORSEO_LOGIN: 'me', DATAFORSEO_PASSWORD: 'pw', TOPICAL_MAP_STORE: 'memory' };
    expect(await (await handleStatus(new Request('https://x'), ctx())).json()).toMatchObject({ ai: false, data: true });
    env = { DSEEK: 'k', TOPICAL_MAP_STORE: 'memory' };
    expect(await (await handleStatus(new Request('https://x'), ctx())).json()).toMatchObject({ ai: true, data: false });
  });
});

describe('metrics', () => {
  it('fetches only uncached keywords, normalises them, and remembers unknown ones', async () => {
    const res = await handleMetrics(post({ locale: GB, keywords: ['Espresso  Machines', 'espresso machines', 'unknown thing', 'x'.repeat(90)] }), ctx());
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(dfsCalls).toHaveLength(1);
    expect(dfsCalls[0].auth).toBe(`Basic ${btoa('me@site.com:pw')}`);
    expect(dfsCalls[0].body[0]).toEqual({ keywords: ['espresso machines', 'unknown thing'], location_code: 2826, language_code: 'en' });
    expect(data.results).toEqual(
      expect.arrayContaining([
        { keyword: 'espresso machines', volume: 40500, kd: 62, cpc: 1.2, intent: 'commercial', found: true },
        { keyword: 'unknown thing', volume: null, kd: null, cpc: null, intent: null, found: false },
      ])
    );
    expect(data.skipped).toEqual(['x'.repeat(90)]);
    expect(data.costUsd).toBeCloseTo(0.0101);
    expect(data.session.token).toBeTruthy();

    const again = await (await handleMetrics(post({ locale: GB, keywords: ['espresso machines', 'unknown thing', 'best espresso machine'] }), ctx())).json();
    expect(dfsCalls).toHaveLength(2);
    expect(dfsCalls[1].body[0].keywords).toEqual(['best espresso machine']);
    expect(again.results).toHaveLength(3);
  });

  it('counts each new keyword against the daily allowance', async () => {
    env = { ...fullEnv, TOPICAL_MAP_KEYWORDS_PER_VISITOR_PER_DAY: '3' };
    expect((await handleMetrics(post({ locale: GB, keywords: ['a1', 'a2'] }), ctx())).status).toBe(200);
    const over = await handleMetrics(post({ locale: GB, keywords: ['a3', 'a4'] }), ctx());
    expect(over.status).toBe(429);
    expect((await over.json()).message).toMatch(/keyword data allowance \(3 keywords\)/);
  });

  it('explains missing setup, unsupported countries and account problems', async () => {
    env = { DSEEK: 'k', TOPICAL_MAP_STORE: 'memory' };
    expect(await (await handleMetrics(post({ locale: GB, keywords: ['a'] }), ctx())).json()).toMatchObject({ code: 'data_disabled' });
    env = { ...fullEnv };
    expect((await handleMetrics(post({ locale: { country: 'ZZ', language: 'en' }, keywords: ['ab'] }), ctx())).status).toBe(400);
    dfsMode = 'funds';
    expect(await (await handleMetrics(post({ locale: GB, keywords: ['ab'] }), ctx())).json()).toMatchObject({ code: 'data_unavailable' });
    expect(logs.at(-1)).toMatchObject({ kind: 'metrics', error: 'no_credit' });
    dfsMode = 'auth';
    expect(await (await handleMetrics(post({ locale: GB, keywords: ['cd'] }), ctx())).json()).toMatchObject({ code: 'data_unavailable' });
    expect(logs.at(-1)).toMatchObject({ error: 'misconfigured' });
  });
});

describe('serp', () => {
  it('returns organic top-10 URLs, caches them, and counts only new lookups', async () => {
    const data = await (await handleSerp(post({ locale: GB, keywords: ['espresso machines', 'Best Espresso Machine'] }), ctx())).json();
    expect(dfsCalls.map(c => c.body[0])).toEqual([
      { keyword: 'espresso machines', location_code: 2826, language_code: 'en', depth: 10 },
      { keyword: 'best espresso machine', location_code: 2826, language_code: 'en', depth: 10 },
    ]);
    const first = data.results.find((r: any) => r.keyword === 'espresso machines');
    expect(first.results.map((r: any) => r.url)).toEqual(SERPS['espresso machines']); // ads excluded
    expect(first.features).toEqual(['organic', 'people_also_ask']);
    expect(data.costUsd).toBe(0.004);
    await handleSerp(post({ locale: GB, keywords: ['espresso machines'] }), ctx());
    expect(dfsCalls).toHaveLength(2);
  });

  it('stops starting new lookups near the time limit and reports the rest as pending', async () => {
    env = { ...fullEnv, TOPICAL_MAP_TIME_LIMIT_SECONDS: '9' }; // deadline = 1s after start
    serpDelay = 700;
    const keywords = Array.from({ length: 12 }, (_, i) => `keyword ${i}`);
    const data = await (await handleSerp(post({ locale: GB, keywords }), ctx())).json();
    expect(data.results).toHaveLength(10);
    expect(data.pending).toHaveLength(2);
  });

  it('fails clearly when the account can’t be used', async () => {
    dfsMode = 'auth';
    expect(await (await handleSerp(post({ locale: GB, keywords: ['ab'] }), ctx())).json()).toMatchObject({ code: 'data_unavailable' });
  });
});

describe('brief', () => {
  const page = {
    title: 'Best Espresso Machines',
    targetKeyword: 'best espresso machine',
    secondaryKeywords: ['espresso machine reviews'],
    questions: ['Which espresso machine is best for beginners?'],
    intent: 'commercial',
    section: 'core',
    level: 2,
    path: ['Buying an Espresso Machine'],
    children: ['Best Budget Espresso Machines'],
    siblings: ['Espresso Machine Prices'],
  };
  const body = (extra = {}) => ({ businessType: 'affiliate', sourceContext: 'UK espresso reviews', locale: GB, centralEntity: 'Espresso machine', page, ...extra });
  const reply = {
    summary: 'Buyers want a shortlist.',
    titleIdeas: ['Best Espresso Machines in 2026', 'Our Top Picks', 'Tested and Ranked', 'Extra'],
    meta_description: 'We tested 30 machines.',
    outline: [{ heading: 'Our top picks', level: 2, notes: 'Lead with the winners.' }, { title: 'How we tested', level: '3', note: 'Method.' }, { notes: 'no heading' }],
    questions: ['Is a dual boiler worth it?'],
    entities: ['Breville', 'portafilter'],
  };

  it('uses the live top 10 and the map context, and returns a cleaned brief with competitors', async () => {
    llmReply = reply;
    const res = await handleBrief(post(body()), ctx());
    const data = await res.json();
    expect(res.status).toBe(200);
    expect(dfsCalls[0].path).toBe('serp/google/organic/live/regular');
    const prompt = llmCalls[0].messages[1].content as string;
    expect(prompt).toContain('1. Result 1 (https://a.com/espresso)');
    expect(prompt).toContain('SERP features present: organic, people_also_ask');
    expect(prompt).toContain('Child pages (summarise and link; do not cover in depth):\n- Best Budget Espresso Machines');
    expect(prompt).toContain('Espresso machine > Buying an Espresso Machine > Best Espresso Machines');
    expect(llmCalls[0].messages[0].content).toContain('content briefs');
    expect(data.brief).toMatchObject({
      summary: 'Buyers want a shortlist.',
      titleIdeas: ['Best Espresso Machines in 2026', 'Our Top Picks', 'Tested and Ranked'],
      metaDescription: 'We tested 30 machines.',
      outline: [
        { heading: 'Our top picks', level: 2, notes: 'Lead with the winners.' },
        { heading: 'How we tested', level: 3, notes: 'Method.' },
      ],
      competitors: [{ title: 'Result 1', url: 'https://a.com/espresso' }, { title: 'Result 2', url: 'https://b.com/machines' }, { title: 'Result 3', url: 'https://d.com/best' }],
      serpFeatures: ['organic', 'people_also_ask'],
    });
    const again = await (await handleBrief(post(body()), ctx())).json();
    expect(again.cached).toBe(true);
    expect(llmCalls).toHaveLength(1);
    await handleBrief(post(body({ fresh: true })), ctx());
    expect(llmCalls).toHaveLength(2);
    expect(dfsCalls).toHaveLength(1); // SERP reused from cache
  });

  it('works from the map alone without keyword data, and reports unusable output', async () => {
    env = { DSEEK: 'sk-test', TOPICAL_MAP_STORE: 'memory' };
    llmReply = reply;
    const ok = await (await handleBrief(post(body()), ctx())).json();
    expect(dfsCalls).toHaveLength(0);
    expect(llmCalls[0].messages[1].content).toContain('No live search results are available');
    expect(ok.brief.competitors).toEqual([]);
    llmReply = 'not json at all';
    const bad = await handleBrief(post(body({ page: { ...page, title: 'Other' } })), ctx());
    expect(bad.status).toBe(502);
  });
});
