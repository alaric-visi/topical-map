import './setup';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup, waitFor } from '@testing-library/react';
import TopicalMapBuilder from '../TopicalMapBuilder';
import { useMapStore, useUiStore, undo } from '../store';
import { createDoc, OutlineItem } from '../model';
import { EMPTY_FILTERS } from '../tree-ops';
import { resetAiClient } from '../ai';
import { businessTemplate } from '../templates';

const tick = (ms = 20) => act(() => new Promise(r => setTimeout(r, ms)));
const doc = () => useMapStore.getState().doc;
const titles = (ids = doc().rootIds): unknown => ids.map(id => [doc().nodes[id].title, titles(doc().nodes[id].childIds)]);

// ---------------------------------------------------------------------------
// A fake API that streams NDJSON like the real endpoints
// ---------------------------------------------------------------------------

interface Call {
  url: string;
  body: Record<string, any>;
}
let calls: Call[] = [];
type Route = (body: Record<string, any>, signal?: AbortSignal) => Response | Promise<Response>;
let routes: Record<string, Route> = {};

function ndjson(events: unknown[], opts: { hang?: boolean; signal?: AbortSignal } = {}): Response {
  const enc = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(c) {
        events.forEach(e => c.enqueue(enc.encode(JSON.stringify(e) + '\n')));
        if (!opts.hang) c.close();
        else opts.signal?.addEventListener('abort', () => c.error(new DOMException('Aborted', 'AbortError')));
      },
    }),
    { status: 200, headers: { 'content-type': 'application/x-ndjson' } }
  );
}

const jsonRes = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const topic = (title: string, extra: Partial<OutlineItem> = {}): OutlineItem => ({ title, targetKeyword: title.toLowerCase(), intent: 'commercial', section: 'core', questions: ['Why?'], children: [], ...extra });
const pillar = (name: string) => topic(name, { rationale: `Root attribute: ${name.toLowerCase()}. It matters.` });
const branch = (name: string) =>
  [`${name} One`, `${name} Two`].map(c => topic(c, { rationale: 'Narrows the pillar.', children: [topic(`${c} Guide`), topic(`${c} Tips`)] }));

function installApi(opts: { status?: unknown } = {}) {
  routes['/api/topical-map/status'] = () => jsonRes(200, opts.status ?? { ai: true, remainingMaps: 5, dailyLimit: 5, turnstileSiteKey: null });
  routes['/api/topical-map/plan'] = () =>
    ndjson([
      { type: 'session', token: 'sess-1', exp: Date.now() + 600000 },
      { type: 'meta', centralEntity: 'Espresso machine' },
      { type: 'meta', sourceContext: 'An affiliate site for UK home baristas.' },
      { type: 'pillar', item: pillar('Machine Types') },
      { type: 'pillar', item: pillar('Buying') },
      { type: 'done', cached: false, truncated: false, usage: { model: 'deepseek-flash', inputTokens: 1000, outputTokens: 400, costUsd: 0.00078 } },
    ]);
  routes['/api/topical-map/expand'] = body =>
    body.mode === 'fill'
      ? ndjson([
          { type: 'session', token: 'sess-2', exp: Date.now() + 600000 },
          ...body.clusters.map((c: { key: string; title: string }) => ({ type: 'cluster', key: c.key, items: [topic(`${c.title} Guide`), topic(`${c.title} Tips`)] })),
          { type: 'done', cached: false, truncated: false, usage: { model: 'deepseek-flash', inputTokens: 900, outputTokens: 1500, costUsd: 0.00207 } },
        ])
      : body.target.depth === 0
        ? ndjson([
            { type: 'session', token: 'sess-2', exp: Date.now() + 600000 },
            ...branch(body.target.title).map(item => ({ type: 'item', item })),
            { type: 'done', cached: false, truncated: false, usage: { model: 'deepseek-flash', inputTokens: 900, outputTokens: 1500, costUsd: 0.00207 } },
          ])
        : ndjson([
          { type: 'session', token: 'sess-3', exp: Date.now() + 600000 },
          { type: 'item', item: topic('Brand New Topic') },
          { type: 'item', item: topic('Machine Types One') }, // duplicate of an existing title
          { type: 'done', cached: false, truncated: false, usage: null },
        ]);
}

beforeEach(() => {
  localStorage.clear();
  useMapStore.setState({ doc: { ...createDoc(), businessType: 'affiliate' } });
  useMapStore.temporal.getState().clear();
  useUiStore.setState({ selectedId: null, editingId: null, panelOpen: false, pending: null, view: 'outline', collapsed: {}, filters: EMPTY_FILTERS, toasts: [], dialog: null, mapSize: 'small', generation: null, busy: {}, ai: null });
  resetAiClient();
  calls = [];
  routes = {};
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      calls.push({ url, body });
      const route = routes[url];
      return route ? route(body, init?.signal ?? undefined) : new Response('Not found', { status: 404, headers: { 'content-type': 'text/html' } });
    })
  );
});
afterEach(cleanup);

async function generate(seed: string) {
  fireEvent.change(screen.getByLabelText('Seed keyword'), { target: { value: seed } });
  fireEvent.click(screen.getByText('Generate map'));
  await waitFor(() => expect(useUiStore.getState().generation).toBeNull(), { timeout: 3000 });
  await tick();
}

describe('AI generation', () => {
  it('plans pillars, builds every pillar in parallel, records the method’s context, and undoes in one step', async () => {
    installApi();
    render(<TopicalMapBuilder />);
    await screen.findByText('AI generation on: 5 of 5 maps left today');
    await generate('espresso machines');

    expect(titles()).toEqual([
      ['Machine Types', [['Machine Types One', [['Machine Types One Guide', []], ['Machine Types One Tips', []]]], ['Machine Types Two', [['Machine Types Two Guide', []], ['Machine Types Two Tips', []]]]]],
      ['Buying', [['Buying One', [['Buying One Guide', []], ['Buying One Tips', []]]], ['Buying Two', [['Buying Two Guide', []], ['Buying Two Tips', []]]]]],
    ]);
    const first = doc().nodes[doc().rootIds[0]];
    expect(first.rationale).toBe('Root attribute: machine types. It matters.');
    expect(first.section).toBe('core');
    expect(doc()).toMatchObject({ name: 'espresso machines', centralEntity: 'Espresso machine', sourceContext: 'An affiliate site for UK home baristas.' });
    expect(screen.getByText('Generated 14 topics with AI.')).toBeTruthy();

    const plan = calls.find(c => c.url.endsWith('/plan'))!;
    expect(plan.body).toMatchObject({ seed: 'espresso machines', businessType: 'affiliate', size: 'small', existingPillars: [] });
    expect(plan.body.turnstileToken).toBeUndefined();
    const branches = calls.filter(c => c.url.endsWith('/expand'));
    expect(branches).toHaveLength(2);
    expect(branches.every(b => b.body.session && b.body.mode === 'more' && b.body.target.depth === 0 && b.body.count === 3)).toBe(true);
    expect(branches.map(b => b.body.target.title).sort()).toEqual(['Buying', 'Machine Types']);

    undo();
    expect(doc().rootIds).toHaveLength(0);
  });

  it('falls back to the business-type template with a reason when AI refuses, e.g. over the daily limit', async () => {
    installApi();
    routes['/api/topical-map/plan'] = () => jsonRes(429, { code: 'rate_limited', message: 'You’ve used today’s 5 AI-generated maps.' });
    render(<TopicalMapBuilder />);
    await generate('espresso machines');
    const expected = businessTemplate('affiliate', 'espresso machines').map(c => c.title);
    expect(doc().nodes[doc().rootIds[0]].childIds.map(id => doc().nodes[id].title)).toEqual(expected);
    expect(screen.getByText(/You’ve used today’s 5 AI-generated maps\. Used the affiliate or review site template instead\./)).toBeTruthy();
  });

  it('uses templates quietly on a site without the AI endpoint', async () => {
    render(<TopicalMapBuilder />);
    await screen.findByText(/Templates only/);
    await generate('emergency plumber');
    expect(doc().rootIds).toHaveLength(1);
    expect(useUiStore.getState().toasts).toHaveLength(0);
  });

  it('stops on request and keeps what was generated so far', async () => {
    installApi();
    routes['/api/topical-map/plan'] = (_b, signal) =>
      ndjson([{ type: 'session', token: 's', exp: Date.now() + 600000 }, { type: 'pillar', item: pillar('Machine Types') }], { hang: true, signal });
    routes['/api/topical-map/expand'] = (_b, signal) => ndjson([{ type: 'session', token: 's', exp: Date.now() + 600000 }], { hang: true, signal });
    render(<TopicalMapBuilder />);
    fireEvent.change(screen.getByLabelText('Seed keyword'), { target: { value: 'espresso machines' } });
    fireEvent.click(screen.getByText('Generate map'));
    await screen.findByText(/Writing clusters and articles: 0 of 1 pillars done/);
    fireEvent.click(screen.getByText('Stop'));
    await waitFor(() => expect(useUiStore.getState().generation).toBeNull());
    expect(screen.getByText('Stopped. Kept the 1 topic generated so far.')).toBeTruthy();
    expect(doc().rootIds).toHaveLength(1);
  });

  it('gets a Turnstile token for the plan, then reuses the session for fills', async () => {
    installApi({ status: { ai: true, remainingMaps: 3, dailyLimit: 5, turnstileSiteKey: 'site-key' } });
    const render_ = vi.fn((_el: HTMLElement, o: Record<string, any>) => {
      setTimeout(() => o.callback('turnstile-ok'), 0);
      return 'w1';
    });
    window.turnstile = { render: render_, remove: vi.fn() };
    render(<TopicalMapBuilder />);
    await generate('espresso machines');
    expect(render_).toHaveBeenCalledTimes(1);
    expect(render_.mock.calls[0][1]).toMatchObject({ sitekey: 'site-key', appearance: 'interaction-only' });
    expect(calls.find(c => c.url.endsWith('/plan'))!.body.turnstileToken).toBe('turnstile-ok');
    expect(calls.filter(c => c.url.endsWith('/expand')).every(c => !c.body.turnstileToken && c.body.session)).toBe(true);
    delete window.turnstile;
  });
});

describe('expanding a branch', () => {
  it('adds new topics under a cluster, skipping titles already in the map', async () => {
    installApi();
    render(<TopicalMapBuilder />);
    await generate('espresso machines');
    const cluster = doc().nodes[doc().rootIds[0]].childIds[0];
    const row = screen.getAllByRole('treeitem').find(r => r.getAttribute('aria-label')?.startsWith('Machine Types One.'))!;
    fireEvent.click(within(row).getByLabelText('Actions for Machine Types One'));
    fireEvent.click(screen.getByText('Add supporting articles with AI'));
    await waitFor(() => expect(screen.getByText('Added 1 topic with AI.')).toBeTruthy());
    expect(doc().nodes[cluster].childIds.map(id => doc().nodes[id].title)).toEqual(['Machine Types One Guide', 'Machine Types One Tips', 'Brand New Topic']);
    const more = calls.filter(c => c.url.endsWith('/expand') && c.body.mode === 'more' && c.body.target.depth === 1)[0];
    expect(more.body.target).toMatchObject({ title: 'Machine Types One', depth: 1, path: ['Machine Types'] });
  });

  it('falls back to template clusters when AI can’t extend a pillar', async () => {
    installApi();
    render(<TopicalMapBuilder />);
    await generate('espresso machines');
    routes['/api/topical-map/expand'] = () => jsonRes(503, { code: 'ai_busy', message: 'The AI service is busy right now.' });
    const pillarId = doc().rootIds[1];
    const before = doc().nodes[pillarId].childIds.length;
    fireEvent.click(screen.getByText('Buying'));
    const panel = screen.getByRole('complementary', { name: 'Topic details' });
    fireEvent.click(within(panel).getByText('Add clusters with AI'));
    await waitFor(() => expect(doc().nodes[pillarId].childIds.length).toBeGreaterThan(before));
    expect(screen.getByText(/The AI service is busy right now\. Adding template clusters instead\./)).toBeTruthy();
  });
});

describe('business templates', () => {
  it('build three-level outlines for every business type, with the area for local services', () => {
    for (const type of ['local', 'saas', 'ecommerce', 'affiliate', 'publisher', 'other'] as const) {
      const clusters = businessTemplate(type, 'test topic', 'leeds');
      expect(clusters.length).toBeGreaterThanOrEqual(4);
      expect(clusters.every(c => c.children.length >= 2 && c.children.every(s => s.children.length === 0))).toBe(true);
      expect(new Set(clusters.map(c => c.title)).size).toBe(clusters.length);
    }
    expect(businessTemplate('local', 'boiler repair', 'leeds')[0].title).toBe('Boiler Repair in Leeds');
    expect(businessTemplate('saas', 'crm software')[2].children[0].title).toBe(`Best CRM Software in ${new Date().getFullYear()}`);
  });
});
