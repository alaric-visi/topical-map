import './setup';
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { render, screen, fireEvent, act, within, cleanup, waitFor } from '@testing-library/react';
import TopicalMapBuilder from '../TopicalMapBuilder';
import { useAuditStore, useMapStore, useSerpStore, useUiStore, undo } from '../store';
import { OutlineItem, TopicalMapDoc } from '../model';
import { EMPTY_FILTERS, docFromOutline } from '../tree-ops';
import { resetAiClient } from '../ai';

const tick = (ms = 20) => act(() => new Promise(r => setTimeout(r, ms)));
const doc = () => useMapStore.getState().doc;
const find = (title: string, d: TopicalMapDoc = doc()) => Object.values(d.nodes).find(n => n.title === title)!;

const tree: OutlineItem[] = [
  {
    title: 'Coffee Brewing',
    targetKeyword: 'coffee brewing',
    section: 'core',
    children: [
      {
        title: 'French Press',
        targetKeyword: 'french press',
        owner: 'Sam',
        publishDate: '2026-01-05',
        status: 'writing',
        children: [{ title: 'French Press Ratio', targetKeyword: 'french press coffee ratio', children: [] }],
      },
      { title: 'Pour Over', targetKeyword: 'pour over coffee', owner: 'Ana', status: 'planned', children: [] },
      { title: 'Cold Brew', targetKeyword: 'cold brew', children: [] },
    ],
  },
];

const SITE = [
  'https://www.shop.example/coffee-brewing/',
  'https://www.shop.example/blog/french-press-guide/',
  'https://www.shop.example/blog/pour-over-coffee/',
  'https://www.shop.example/blog/espresso-tamping/',
  'https://www.shop.example/tag/coffee/',
];

let calls: { url: string; body: any }[] = [];
let status: Record<string, unknown> = { ai: false, data: false, sites: false, reason: 'not_configured' };
const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code, headers: { 'content-type': 'application/json' } });

function api(url: string, init?: RequestInit) {
  const body = init?.body ? JSON.parse(String(init.body)) : {};
  calls.push({ url, body });
  if (url.endsWith('/status')) return json(status);
  if (url.endsWith('/sitemap')) {
    if (body.site === 'intranet.local') return json({ code: 'blocked_site', message: 'That address can’t be fetched.' }, 400);
    return json({ origin: 'https://www.shop.example', urls: SITE.map(loc => ({ loc })), sitemaps: ['x'], truncated: false, fetchedAt: '2026-10-18T09:00:00Z', session: { token: 't', exp: Date.now() + 1e6 } });
  }
  return new Response('Not found', { status: 404 });
}

beforeEach(() => {
  localStorage.clear();
  useMapStore.setState({ doc: { ...docFromOutline(tree, { name: 'Coffee' }), locale: { country: 'GB', language: 'en' } } });
  useMapStore.temporal.getState().clear();
  useSerpStore.setState({ entries: {} });
  useAuditStore.setState({ byDoc: {}, saved: true });
  useUiStore.setState({ selectedId: null, editingId: null, panelOpen: false, pending: null, view: 'outline', collapsed: {}, filters: EMPTY_FILTERS, toasts: [], dialog: null, generation: null, busy: {}, ai: null, dataTask: null, keywordPrefill: null });
  resetAiClient();
  calls = [];
  status = { ai: false, data: false, sites: false, reason: 'not_configured' };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => api(url, init)));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function ready(view?: 'board' | 'audit') {
  render(<TopicalMapBuilder />);
  await waitFor(() => expect(useUiStore.getState().ai).not.toBeNull());
  if (view) {
    fireEvent.click(screen.getByRole('tab', { name: view === 'board' ? 'Board' : 'Audit' }));
    await screen.findByText(view === 'board' ? /of 5 published/ : 'Coverage audit', {}, { timeout: 3000 });
  }
  await tick();
}

const column = (name: string) => screen.getByRole('region', { name: new RegExp(`^${name}`) });

describe('board', () => {
  it('shows topics by status, moves them with the status menu, flags overdue dates and filters by owner', async () => {
    await ready('board');
    expect(within(column('Writing')).getByText('French Press')).toBeTruthy();
    expect(within(column('Writing')).getByText('(overdue)')).toBeTruthy();
    expect(within(column('Idea')).getAllByRole('listitem')).toHaveLength(3);
    fireEvent.change(screen.getByLabelText('Status for Cold Brew'), { target: { value: 'published' } });
    expect(find('Cold Brew').status).toBe('published');
    expect(within(column('Published')).getByText('Cold Brew')).toBeTruthy();
    expect(screen.getByText('1 of 5 published')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Owner'), { target: { value: 'Ana' } });
    expect(screen.queryByText('French Press')).toBeNull();
    expect(within(column('Planned')).getByText('Pour Over')).toBeTruthy();
    undo();
    expect(find('Cold Brew').status).toBe('idea');
  });
});

describe('saved maps', () => {
  it('starts, reopens and deletes maps, keeping each map’s own undo history', async () => {
    await ready();
    fireEvent.click(screen.getByText('Your maps'));
    let dialog = await screen.findByRole('dialog', { name: 'Your maps' });
    expect(within(dialog).getByText('No other maps yet. Starting a new map keeps this one here.')).toBeTruthy();
    fireEvent.click(within(dialog).getByText('New map'));
    expect(doc().rootIds).toEqual([]);
    expect(useMapStore.temporal.getState().pastStates).toHaveLength(0);
    expect(screen.getByText('Started a new map. “Coffee” is saved in Your maps.')).toBeTruthy();

    useMapStore.getState().appendRoots([{ title: 'Tea', children: [] }]);
    useMapStore.getState().updateMeta({ name: 'Tea' });
    fireEvent.click(screen.getByText('Your maps'));
    dialog = await screen.findByRole('dialog', { name: 'Your maps' });
    expect(within(dialog).getByText('Coffee')).toBeTruthy();
    fireEvent.click(within(dialog).getByLabelText('Open Coffee'));
    expect(doc().name).toBe('Coffee');
    expect(find('French Press')).toBeTruthy();
    expect(useMapStore.temporal.getState().pastStates).toHaveLength(0);

    fireEvent.click(screen.getByText('Your maps'));
    dialog = await screen.findByRole('dialog', { name: 'Your maps' });
    fireEvent.click(within(dialog).getByLabelText('Delete Tea'));
    fireEvent.click(within(dialog).getByLabelText('Confirm deleting Tea'));
    expect(within(dialog).queryByText('Tea')).toBeNull();
    expect(Object.keys(localStorage).filter(k => k.startsWith('topical-map-builder:library:'))).toEqual([]);
  });
});

describe('coverage audit', () => {
  it('matches a pasted sitemap, confirms chosen matches in one undo step, and adds unplanned pages', async () => {
    await ready('audit');
    const audit = screen.getByRole('tabpanel');
    fireEvent.change(within(audit).getAllByLabelText('Sitemap XML or one URL per line')[0], { target: { value: SITE.join('\n') } });
    fireEvent.click(within(audit).getAllByText('Use these URLs')[0]);
    expect(await within(audit).findByText('3 of 5')).toBeTruthy();
    expect(within(audit).getByText(/shop.example: 4 pages compared \(1 tag, archive, account and file URLs? skipped\)/)).toBeTruthy();
    fireEvent.click(within(audit).getByLabelText('Confirm Pour Over matches /blog/pour-over-coffee/'));
    fireEvent.click(within(audit).getByText('Confirm 2 matches'));
    expect(find('French Press')).toMatchObject({ url: 'https://www.shop.example/blog/french-press-guide/', status: 'published' });
    expect(find('Coffee Brewing').status).toBe('published');
    expect(find('Pour Over')).toMatchObject({ url: '', status: 'planned' });
    expect(within(audit).getAllByText('Linked')).toHaveLength(2);
    undo();
    expect(find('French Press')).toMatchObject({ url: '', status: 'writing' });
    undo(); // nothing else from the audit to undo

    fireEvent.click(within(audit).getByRole('button', { name: 'Not published (2)' }));
    expect(within(audit).getByText('French Press Ratio')).toBeTruthy();
    fireEvent.click(within(audit).getByRole('button', { name: 'Not in the map (1)' }));
    fireEvent.click(within(audit).getByText('Add to map'));
    const added = find('Espresso Tamping');
    expect(added).toMatchObject({ url: 'https://www.shop.example/blog/espresso-tamping/', status: 'published' });
    expect(doc().nodes[added.parentId!].title).toBe('Pages not in the plan');
    expect(useAuditStore.getState().byDoc[doc().id].site?.source).toBe('pasted');
  });

  it('fetches a sitemap through the server and shows its errors', async () => {
    status = { ai: false, data: false, sites: true };
    await ready('audit');
    const audit = screen.getByRole('tabpanel');
    const input = within(audit).getByLabelText('Your site');
    fireEvent.change(input, { target: { value: 'intranet.local' } });
    fireEvent.click(within(audit).getAllByText('Read sitemap')[0]);
    expect(await within(audit).findByText('That address can’t be fetched.')).toBeTruthy();
    fireEvent.change(input, { target: { value: 'shop.example' } });
    fireEvent.click(within(audit).getAllByText('Read sitemap')[0]);
    expect(await within(audit).findByText('3 of 5')).toBeTruthy();
    expect(within(audit).getByText(/fetched 2026-10-18/)).toBeTruthy();
    expect(calls.filter(c => c.url.endsWith('/sitemap')).map(c => c.body.site)).toEqual(['intranet.local', 'shop.example']);
  });
});

describe('Search Console and competitors', () => {
  const file = (name: string, text: string) => new File([text], name, { type: 'text/csv' });

  it('imports pages and queries, marks refresh candidates and sends untargeted queries to keyword import', async () => {
    useMapStore.getState().updateNode(find('French Press').id, { url: 'https://shop.example/blog/french-press-guide/' });
    await ready('audit');
    const audit = screen.getByRole('tabpanel');
    const input = within(audit).getByText('Choose CSV files').querySelector('input')!;
    fireEvent.change(input, {
      target: {
        files: [
          file('Pages.csv', 'Top pages,Clicks,Impressions,CTR,Position\nhttps://www.shop.example/blog/french-press-guide/,40,2000,2%,7.4\n'),
          file('Queries.csv', 'Top queries,Clicks,Impressions,CTR,Position\ncold brew,12,900,1.33%,11\nmoka pot,0,700,0%,40\naeropress,1,300,0.3%,25\n'),
          file('Countries.csv', 'Country,Clicks,Impressions\nUK,1,2\n'),
        ],
      },
    });
    expect(await within(audit).findByText('Refresh candidates (1)')).toBeTruthy();
    expect(within(audit).getByText('Countries.csv isn’t a Pages or Queries export.')).toBeTruthy();
    expect(find('French Press')).toMatchObject({ status: 'published', performance: { page: { position: 7.4 } } });
    expect(find('Cold Brew').performance?.query?.impressions).toBe(900);
    fireEvent.click(within(audit).getByText('Mark 1 as needs refresh'));
    expect(find('French Press').status).toBe('refresh');

    expect(within(audit).getByText('Queries no topic targets (2)')).toBeTruthy();
    fireEvent.click(within(audit).getByLabelText('Include aeropress'));
    fireEvent.click(within(audit).getByText('Group 1 query into pages'));
    const dialog = await screen.findByRole('dialog', { name: 'Import a keyword list' });
    expect((within(dialog).getByLabelText('Keywords') as HTMLTextAreaElement).value).toBe('Top queries,Impressions\n"moka pot",700');
    expect(within(dialog).getByText(/Search Console impressions will stand in for volume/)).toBeTruthy();
  });

  it('compares a competitor and sends their uncovered pages to keyword import', async () => {
    await ready('audit');
    const audit = screen.getByRole('tabpanel');
    const paste = within(audit).getAllByLabelText('Sitemap XML or one URL per line')[1];
    fireEvent.change(paste, {
      target: { value: ['https://rival.example/guides/french-press/', 'https://rival.example/guides/aeropress-recipes/', 'https://rival.example/guides/moka-pot-2026/', 'https://rival.example/shop/burr-grinders/'].join('\n') },
    });
    fireEvent.click(within(audit).getAllByText('Use these URLs')[1]);
    expect(await within(audit).findByText('rival.example')).toBeTruthy();
    expect(within(audit).getByText(/They cover 1 of your 5 topics, and have 3 pages on subjects your map doesn’t include/)).toBeTruthy();
    fireEvent.click(within(audit).getByLabelText('Include all pages in /guides/'));
    fireEvent.click(within(audit).getByText('Group 2 pages into topics'));
    const dialog = await screen.findByRole('dialog', { name: 'Import a keyword list' });
    expect((within(dialog).getByLabelText('Keywords') as HTMLTextAreaElement).value).toBe('aeropress recipes\nmoka pot');
    expect(useAuditStore.getState().byDoc[doc().id].competitors).toHaveLength(1);
  });

  it('edits owner and publish date in the panel and shows pillar progress in the outline', async () => {
    useMapStore.getState().updateNode(find('Cold Brew').id, { status: 'published' });
    await ready();
    expect(screen.getByText('1/5')).toBeTruthy();
    expect(screen.getByText(/1 of 5 published/)).toBeTruthy();
    useUiStore.getState().select(find('Pour Over').id, { openPanel: true });
    await tick();
    const panel = screen.getByRole('complementary', { name: 'Topic details' });
    const owner = within(panel).getByLabelText('Owner');
    fireEvent.focus(owner);
    fireEvent.change(owner, { target: { value: ' Priya ' } });
    fireEvent.blur(owner);
    const date = within(panel).getByLabelText('Publish date');
    fireEvent.focus(date);
    fireEvent.change(date, { target: { value: '2026-11-02' } });
    fireEvent.blur(date);
    expect(find('Pour Over')).toMatchObject({ owner: 'Priya', publishDate: '2026-11-02' });
  });
});
