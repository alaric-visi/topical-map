import './setup';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup, waitFor } from '@testing-library/react';
import TopicalMapBuilder from '../TopicalMapBuilder';
import { useMapStore, useSerpStore, useUiStore, undo } from '../store';
import { OutlineItem, TopicalMapDoc } from '../model';
import { EMPTY_FILTERS, docFromOutline } from '../tree-ops';
import { resetAiClient } from '../ai';

const tick = (ms = 20) => act(() => new Promise(r => setTimeout(r, ms)));
const doc = () => useMapStore.getState().doc;
const find = (title: string, d: TopicalMapDoc = doc()) => Object.values(d.nodes).find(n => n.title === title)!;
const openTab = (panel: HTMLElement, name: RegExp) => fireEvent.click(within(panel).getByRole('tab', { name }));

const tree: OutlineItem[] = [
  {
    title: 'Coffee',
    section: 'core',
    children: [
      { title: 'Brewing', section: 'outer', children: [{ title: 'French Press', targetKeyword: 'french press', children: [] }, { title: 'Pour Over', targetKeyword: 'pour over', children: [] }] },
      { title: 'Buy Coffee', section: 'core', targetKeyword: 'buy coffee', children: [] },
    ],
  },
];

const VOLUMES: Record<string, [number, number, number, string]> = {
  'french press': [12000, 30, 0.8, 'informational'],
  'pour over': [6000, 25, 0.6, 'informational'],
  'buy coffee': [9000, 60, 1.9, 'transactional'],
  coffee: [90000, 80, 1.2, 'informational'],
};
const SERPS: Record<string, string[]> = {
  'french press': ['https://a.com/fp', 'https://b.com/fp', 'https://c.com/x', 'https://d.com/y', 'https://e.com/z'],
  'pour over': ['https://www.a.com/fp/', 'https://b.com/fp', 'https://c.com/x', 'https://q.com/1', 'https://r.com/2'],
  cafetiere: ['https://a.com/fp', 'https://b.com/fp', 'https://c.com/x', 'https://d.com/y', 'https://s.com/3'],
};

let calls: { url: string; body: any }[] = [];
let status: Record<string, unknown> = { ai: true, data: true, turnstileSiteKey: null };
const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json' } });

function api(url: string, init?: RequestInit) {
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  calls.push({ url, body });
  const session = { token: 'sess', exp: Date.now() + 600000 };
  if (url.endsWith('/status')) return json(status);
  if (url.endsWith('/metrics')) {
    return json({
      results: body.keywords.map((k: string) =>
        VOLUMES[k] ? { keyword: k, volume: VOLUMES[k][0], kd: VOLUMES[k][1], cpc: VOLUMES[k][2], intent: VOLUMES[k][3], found: true } : { keyword: k, volume: null, kd: null, cpc: null, intent: null, found: false }
      ),
      skipped: [],
      costUsd: 0.01,
      session,
    });
  }
  if (url.endsWith('/serp')) {
    return json({
      results: body.keywords.map((k: string) => ({ keyword: k, results: (SERPS[k] ?? [`https://${k.replace(/\W+/g, '')}.example/`]).map((u, i) => ({ url: u, title: `R${i}`, description: '' })), features: ['organic'] })),
      pending: [],
      failed: [],
      costUsd: 0.002 * body.keywords.length,
      session,
    });
  }
  if (url.endsWith('/brief')) {
    return json({
      brief: {
        summary: 'Readers want a simple method.',
        titleIdeas: ['How to Use a French Press'],
        metaDescription: 'A simple method.',
        outline: [{ heading: 'What you need', level: 2, notes: 'Kit list.' }],
        questions: ['How long should it steep?'],
        entities: ['burr grinder'],
        competitors: [{ title: 'A guide', url: 'https://a.com/fp' }],
        serpFeatures: ['organic'],
      },
      cached: false,
      usage: { costUsd: 0.003 },
      session,
    });
  }
  return new Response('Not found', { status: 404 });
}

const downloads: string[] = [];

beforeEach(() => {
  localStorage.clear();
  useMapStore.setState({ doc: { ...docFromOutline(tree, { name: 'Coffee' }), locale: { country: 'GB', language: 'en' } } });
  useMapStore.temporal.getState().clear();
  useSerpStore.setState({ entries: {} });
  useUiStore.setState({ selectedId: null, editingId: null, panelOpen: false, pending: null, view: 'table', collapsed: {}, filters: EMPTY_FILTERS, toasts: [], dialog: null, generation: null, busy: {}, ai: null, dataTask: null });
  resetAiClient();
  calls = [];
  status = { ai: true, data: true, turnstileSiteKey: null };
  downloads.length = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => api(url, init)));
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    if (this.download) downloads.push(this.download);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function ready() {
  render(<TopicalMapBuilder />);
  await waitFor(() => expect(useUiStore.getState().ai).not.toBeNull());
  await tick();
  if (useUiStore.getState().view === 'table') await screen.findByRole('table', {}, { timeout: 3000 });
}

const row = (title: string) => screen.getByRole('button', { name: new RegExp(`^(Pillar|Cluster|Supporting)\\s*${title}$`) }).closest('tr')!;

describe('table view', () => {
  it('edits keywords and numbers in place, sorts, and fetches data for selected rows in one undo step', async () => {
    await ready();
    const kw = screen.getByLabelText('Target keyword for Brewing');
    fireEvent.focus(kw);
    fireEvent.change(kw, { target: { value: 'coffee brewing' } });
    fireEvent.blur(kw);
    expect(find('Brewing').targetKeyword).toBe('coffee brewing');

    const vol = screen.getByLabelText('Monthly searches for Pour Over');
    fireEvent.focus(vol);
    fireEvent.change(vol, { target: { value: '1,200' } });
    fireEvent.blur(vol);
    expect(find('Pour Over').metrics).toMatchObject({ volume: 1200, source: 'manual' });

    fireEvent.click(screen.getByRole('button', { name: 'Volume' }));
    const firstRow = screen.getAllByRole('row')[1];
    expect(within(firstRow).getByText('Pour Over')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Select all rows'));
    fireEvent.click(screen.getByText('Fetch keyword data (5 selected)'));
    await waitFor(() => expect(screen.getByText(/Updated keyword data for 4 topics\. 1 topic had no data\./)).toBeTruthy());
    expect(find('French Press').metrics).toMatchObject({ volume: 12000, kd: 30, cpc: 0.8, intent: 'informational', source: 'dataforseo' });
    expect(find('Pour Over').metrics?.volume).toBe(6000);
    const metricsCall = calls.find(c => c.url.endsWith('/metrics'))!;
    expect(metricsCall.body).toMatchObject({ locale: { country: 'GB', language: 'en' } });
    expect(metricsCall.body.keywords.sort()).toEqual(['buy coffee', 'coffee', 'coffee brewing', 'french press', 'pour over']);
    expect(within(row('Buy Coffee')).getByTitle(/Score from 0 to 100/).textContent).toBe('41');
    undo();
    expect(find('French Press').metrics).toBeUndefined();
    expect(find('Pour Over').metrics?.volume).toBe(1200);
  });

  it('flags pages that compete for the same results, in the table and the panel', async () => {
    await ready();
    expect(screen.getByText('Check search overlap (3 lookups)')).toBeTruthy();
    fireEvent.click(screen.getByText('Check search overlap (3 lookups)'));
    await waitFor(() => expect(screen.getByText(/1 pair of pages compete for the same results/)).toBeTruthy());
    expect(within(row('French Press')).getByText(/Competes with “Pour Over” \(3 shared results\)/)).toBeTruthy();
    expect(screen.getByText('Check search overlap')).toBeTruthy(); // nothing left to look up
    fireEvent.click(within(row('French Press')).getByRole('button', { name: /French Press/ }));
    const panel = screen.getByRole('complementary', { name: 'Topic details' });
    openTab(panel, /^SEO/);
    expect(within(panel).getByText('May compete in search with:')).toBeTruthy();
    expect(within(panel).getByText('(3 of 10 results shared)')).toBeTruthy();
  });

  it('explains when keyword data isn’t connected and still allows manual numbers', async () => {
    status = { ai: true, data: false };
    await ready();
    expect(screen.getByText(/Keyword data isn’t connected on this site/)).toBeTruthy();
    expect((screen.getByText('Fetch keyword data (all topics)') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByLabelText('Monthly searches for Coffee')).toBeTruthy();
  });
});

describe('briefs and links', () => {
  it('writes a brief from the page’s context and downloads it as Markdown', async () => {
    await ready();
    fireEvent.click(within(row('French Press')).getByRole('button', { name: /French Press/ }));
    const panel = screen.getByRole('complementary', { name: 'Topic details' });
    openTab(panel, /^Brief/);
    fireEvent.click(within(panel).getByText('Generate brief'));
    await waitFor(() => expect(within(panel).getByText('What you need')).toBeTruthy());
    const body = calls.find(c => c.url.endsWith('/brief'))!.body;
    expect(body.page).toMatchObject({ title: 'French Press', targetKeyword: 'french press', level: 3, path: ['Coffee', 'Brewing'], siblings: ['Pour Over'], children: [] });
    expect(body.centralEntity).toBe('Coffee');
    expect(find('French Press').brief).toMatchObject({ summary: 'Readers want a simple method.', competitors: [{ url: 'https://a.com/fp' }] });
    fireEvent.click(within(panel).getByLabelText('Download brief as Markdown'));
    expect(downloads).toContain('brief-french-press.md');
    fireEvent.click(screen.getByText('Export'));
    fireEvent.click(screen.getByText('Content briefs (Markdown)'));
    expect(downloads.some(d => /^content-briefs-coffee-\d{4}-\d{2}-\d{2}\.md$/.test(d))).toBe(true);
  });

  it('plans internal links, shows them per page, and exports the link matrix', async () => {
    await ready();
    fireEvent.click(screen.getByLabelText('More options'));
    fireEvent.click(screen.getByText('Plan internal links'));
    expect(screen.getByText(/Planned \d+ internal links/)).toBeTruthy();
    fireEvent.click(within(row('French Press')).getByRole('button', { name: /French Press/ }));
    const panel = screen.getByRole('complementary', { name: 'Topic details' });
    openTab(panel, /^Links/);
    expect(within(panel).getByText('Links from this page (3)')).toBeTruthy();
    expect(within(panel).getByText('“buy coffee”, outer to core')).toBeTruthy();
    fireEvent.click(within(panel).getByLabelText('Remove link to Pour Over'));
    expect(within(panel).getByText('Links from this page (2)')).toBeTruthy();
    fireEvent.change(within(panel).getByLabelText('Add a link to'), { target: { value: find('Coffee').id } });
    expect(doc().links.find(l => l.from === find('French Press').id && l.to === find('Coffee').id)).toMatchObject({ kind: 'manual' });
    fireEvent.click(screen.getByText('Export'));
    fireEvent.click(screen.getByText('Internal link plan (CSV)'));
    expect(downloads.some(d => /^internal-links-coffee-\d{4}-\d{2}-\d{2}\.csv$/.test(d))).toBe(true);
  });
});

describe('keyword list import', () => {
  const csv = 'Keyword,Volume,KD\nfrench press,12000,30\ncafetiere,3000,25\ncold brew ratio,1500,10\nespresso grind size,800,12\n';

  it('groups keywords by shared results, then merges, adds or skips each page as chosen', async () => {
    await ready();
    fireEvent.click(screen.getByText('Import'));
    fireEvent.click(screen.getByText('A keyword list…'));
    const dialog = await screen.findByRole('dialog', { name: 'Import a keyword list' });
    fireEvent.change(within(dialog).getByLabelText('Keywords'), { target: { value: csv } });
    expect(within(dialog).getByText('Found 4 keywords')).toBeTruthy();
    fireEvent.click(within(dialog).getByText('Group into pages'));
    await waitFor(() => expect(within(dialog).getByText(/3 pages from 4 keywords/)).toBeTruthy());
    expect(calls.filter(c => c.url.endsWith('/serp')).flatMap(c => c.body.keywords).sort()).toEqual(['cafetiere', 'cold brew ratio', 'espresso grind size', 'french press']);
    const where = (kw: string) => within(dialog).getByLabelText(`Where to put ${kw}`) as HTMLSelectElement;
    expect(where('french press').selectedOptions[0].textContent).toBe('Merge into “French Press”');
    expect(where('cold brew ratio').value).toBe('imported');
    fireEvent.change(where('espresso grind size'), { target: { value: 'skip' } });
    fireEvent.change(within(dialog).getByLabelText('Page title for cold brew ratio'), { target: { value: 'Cold Brew Ratios' } });
    fireEvent.click(within(dialog).getByText('Add 2 pages to the map'));

    expect(find('French Press')).toMatchObject({ targetKeyword: 'french press', secondaryKeywords: ['cafetiere'] });
    expect(find('French Press').metrics).toMatchObject({ totalVolume: 15000, kd: 30 });
    const pillar = find('Imported keywords');
    expect(pillar.parentId).toBeNull();
    expect(pillar.childIds.map(id => doc().nodes[id].title)).toEqual(['Cold Brew Ratios']);
    expect(find('Cold Brew Ratios')).toMatchObject({ targetKeyword: 'cold brew ratio', metrics: { volume: 1500, kd: 10, source: 'import' } });
    expect(Object.values(doc().nodes).some(n => n.targetKeyword === 'espresso grind size')).toBe(false);
    expect(screen.getByText(/Added 1 page and merged keywords into 1 page/)).toBeTruthy();
    undo();
    expect(find('French Press').secondaryKeywords).toEqual([]);
    expect(Object.values(doc().nodes).some(n => n.title === 'Imported keywords')).toBe(false);
  });

  it('groups by wording when keyword data isn’t connected', async () => {
    status = { ai: true, data: false };
    await ready();
    fireEvent.click(screen.getByText('Import'));
    fireEvent.click(screen.getByText('A keyword list…'));
    const dialog = await screen.findByRole('dialog', { name: 'Import a keyword list' });
    expect((within(dialog).getByLabelText(/Shared search results/) as HTMLInputElement).disabled).toBe(true);
    fireEvent.change(within(dialog).getByLabelText('Keywords'), { target: { value: 'best espresso machines\nespresso machine best\nlatte art' } });
    fireEvent.click(within(dialog).getByText('Group into pages'));
    await waitFor(() => expect(within(dialog).getByText(/2 pages from 3 keywords/)).toBeTruthy());
    expect(calls.some(c => c.url.endsWith('/serp') || c.url.endsWith('/metrics'))).toBe(false);
  });
});
