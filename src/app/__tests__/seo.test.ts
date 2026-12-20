import './setup';
import { describe, it, expect } from 'vitest';
import { createDoc, parseDoc, MapNode, OutlineItem, TopicalMapDoc } from '../model';
import { docFromOutline, updateNode } from '../tree-ops';
import {
  allBriefsMarkdown,
  briefMarkdown,
  clusterKeywords,
  duplicatePaths,
  findOverlaps,
  linkMatrixCSV,
  planLinks,
  priorityScore,
  slugPatches,
  suggestPlacement,
  urlPath,
  wordingKey,
} from '../seo';
import { exportCSV, parseImport, parseKeywordList } from '../io';

const node = (extra: Partial<MapNode> = {}): MapNode => ({ ...docFromOutline([{ title: 'x', children: [] }]).nodes[Object.keys(docFromOutline([{ title: 'x', children: [] }]).nodes)[0]], ...extra });
const find = (doc: TopicalMapDoc, title: string) => Object.values(doc.nodes).find(n => n.title === title)!;

const tree: OutlineItem[] = [
  {
    title: 'Coffee',
    section: 'core',
    children: [
      { title: 'Brewing', section: 'outer', children: [{ title: 'French Press', children: [] }, { title: 'Pour Over', children: [] }] },
      { title: 'Buy Coffee', section: 'core', children: [{ title: 'Beans', children: [] }] },
    ],
  },
];

describe('priority score', () => {
  it('combines demand, value and ease, and needs volume data', () => {
    expect(priorityScore(node())).toBeNull();
    expect(priorityScore(node({ section: 'core', metrics: { volume: 100000, kd: 0 } }))).toBe(100);
    expect(priorityScore(node({ section: 'outer', metrics: { volume: 100000, kd: 50 } }))).toBe(42);
    expect(priorityScore(node({ section: 'core', metrics: { volume: 999 } }))).toBe(36);
    expect(priorityScore(node({ section: 'core', metrics: { volume: 10, totalVolume: 100000, kd: 0 } }))).toBe(100);
  });
});

describe('URLs', () => {
  it('builds paths for each structure, preferring set slugs', () => {
    let doc = docFromOutline(tree);
    const press = find(doc, 'French Press');
    expect(urlPath(doc, press.id)).toBe('/coffee/brewing/french-press');
    doc = updateNode(doc, press.id, { targetKeyword: 'french press coffee' })!;
    expect(urlPath(doc, press.id)).toBe('/coffee/brewing/french-press-coffee');
    doc = updateNode(doc, press.id, { slug: 'cafetiere' })!;
    expect(urlPath(doc, press.id)).toBe('/coffee/brewing/cafetiere');
    expect(urlPath({ ...doc, urlStructure: 'pillar' }, press.id)).toBe('/coffee/cafetiere');
    expect(urlPath({ ...doc, urlStructure: 'flat' }, press.id)).toBe('/cafetiere');
    expect(urlPath({ ...doc, urlStructure: 'pillar' }, doc.rootIds[0])).toBe('/coffee');
  });

  it('fills empty slugs without creating duplicate paths, and reports duplicates', () => {
    const doc = docFromOutline([{ title: 'Tea', children: [{ title: 'Green', children: [] }, { title: 'Green', children: [] }] }]);
    expect(duplicatePaths(doc).size).toBe(1);
    const patches = slugPatches(doc);
    expect(patches.map(p => p.slug)).toEqual(['tea', 'green', 'green-2']);
    let fixed = doc;
    patches.forEach(p => (fixed = updateNode(fixed, p.id, { slug: p.slug })!));
    expect(duplicatePaths(fixed).size).toBe(0);
    expect(slugPatches(fixed)).toEqual([]);
  });
});

describe('internal link plan', () => {
  it('links up, down, sideways and from outer pages to the nearest core page, keeping manual links', () => {
    const base = docFromOutline(tree);
    const id = (t: string) => find(base, t).id;
    const doc = { ...base, links: [{ from: id('Beans'), to: id('Pour Over'), kind: 'manual' as const, anchor: 'pour over' }] };
    const links = planLinks(doc);
    const has = (from: string, to: string, kind: string) => links.some(l => l.from === id(from) && l.to === id(to) && l.kind === kind);
    expect(has('French Press', 'Brewing', 'up')).toBe(true);
    expect(has('Brewing', 'French Press', 'down')).toBe(true);
    expect(has('Brewing', 'Coffee', 'up')).toBe(true);
    expect(has('French Press', 'Pour Over', 'sibling')).toBe(true);
    expect(has('Pour Over', 'French Press', 'sibling')).toBe(true);
    expect(has('Brewing', 'Buy Coffee', 'sibling')).toBe(true); // already linked, so no separate bridge
    expect(has('French Press', 'Buy Coffee', 'bridge')).toBe(true);
    expect(has('Beans', 'Pour Over', 'manual')).toBe(true);
    expect(links.filter(l => l.from === id('Beans') && l.to === id('Pour Over'))).toHaveLength(1);
    expect(new Set(links.map(l => `${l.from}>${l.to}`)).size).toBe(links.length);
    expect(links.find(l => l.to === id('Buy Coffee'))!.anchor).toBe('Buy Coffee');
    expect(planLinks({ ...doc, links })).toEqual(links); // re-planning is stable
    const csv = linkMatrixCSV({ ...doc, links });
    expect(csv.split('\r\n')[0]).toBe('\uFEFFfrom_title,from_path,to_title,to_path,anchor,kind');
    expect(csv).toContain('French Press,/coffee/brewing/french-press,Buy Coffee,/coffee/buy-coffee,Buy Coffee,Outer to core');
  });
});

describe('keyword clustering', () => {
  const serps: Record<string, string[]> = {
    a: ['u1', 'u2', 'u3', 'u4', 'u5'],
    b: ['u1', 'u2', 'u3', 'x1', 'x2'],
    c: ['u1', 'u4', 'u5', 'y1', 'y2'],
    d: ['z1', 'z2', 'z3'],
  };
  const lookup = (k: string) => serps[k];
  const rows = [
    { keyword: 'b', volume: 50 },
    { keyword: 'a', volume: 100 },
    { keyword: 'c', volume: 10 },
    { keyword: 'd', volume: 5 },
  ];

  it('groups by shared results around the biggest keyword (soft) or across all members (hard)', () => {
    const soft = clusterKeywords(rows, lookup, 3, 'soft');
    expect(soft.map(c => c.members.map(m => m.keyword))).toEqual([['a', 'b', 'c'], ['d']]);
    expect(soft[0]).toMatchObject({ totalVolume: 160, method: 'serp', head: { keyword: 'a' } });
    const hard = clusterKeywords(rows, lookup, 3, 'hard');
    expect(hard.map(c => c.members.map(m => m.keyword))).toEqual([['a', 'b'], ['c'], ['d']]);
  });

  it('falls back to wording for keywords without results', () => {
    expect(wordingKey('Best Espresso Machines')).toBe(wordingKey('espresso machine best'));
    expect(wordingKey('espresso for beginners')).toBe(wordingKey('beginners espresso'));
    const groups = clusterKeywords([{ keyword: 'best espresso machines', volume: 9 }, { keyword: 'espresso machine best' }, { keyword: 'grinders' }], () => undefined);
    expect(groups.map(g => g.members.length)).toEqual([2, 1]);
    expect(groups[0].method).toBe('wording');
  });

  it('finds pages competing for the same keyword or results, and suggests where imports go', () => {
    let doc = docFromOutline(tree);
    doc = updateNode(doc, find(doc, 'French Press').id, { targetKeyword: 'a' })!;
    doc = updateNode(doc, find(doc, 'Pour Over').id, { targetKeyword: 'b' })!;
    doc = updateNode(doc, find(doc, 'Beans').id, { targetKeyword: 'A ' })!;
    const overlaps = findOverlaps(doc, lookup);
    expect(overlaps).toEqual(
      expect.arrayContaining([
        { a: find(doc, 'French Press').id, b: find(doc, 'Pour Over').id, shared: 3, reason: 'serp' },
        { a: find(doc, 'French Press').id, b: find(doc, 'Beans').id, shared: 10, reason: 'same_keyword' },
      ])
    );
    const cluster = (head: string) => ({ head: { keyword: head }, members: [{ keyword: head }], totalVolume: 0, method: 'serp' as const });
    expect(suggestPlacement(doc, cluster('a'), lookup)).toEqual({ action: 'merge', nodeId: expect.any(String) });
    expect(suggestPlacement(doc, cluster('cold brewing method'), () => undefined)).toEqual({ action: 'child', parentId: find(doc, 'Brewing').id });
    expect(suggestPlacement(doc, cluster('quantum physics'), () => undefined)).toEqual({ action: 'imported' });
  });
});

describe('briefs as Markdown', () => {
  it('combines the page’s data, the brief and its links', () => {
    let doc = docFromOutline(tree);
    const press = find(doc, 'French Press');
    doc = updateNode(doc, press.id, {
      targetKeyword: 'french press',
      secondaryKeywords: ['cafetiere'],
      metrics: { volume: 12000, kd: 30 },
      brief: {
        generatedAt: '2026-10-18T10:00:00Z',
        summary: 'People want a method.',
        titleIdeas: ['How to Use a French Press'],
        metaDescription: 'Step by step.',
        outline: [{ heading: 'What you need', level: 2, notes: 'Kit list.' }, { heading: 'Grind size', level: 3, notes: '' }],
        questions: ['How long to steep?'],
        entities: ['burr grinder'],
        competitors: [{ title: 'Guide', url: 'https://example.com/guide' }],
        serpFeatures: [],
      },
    })!;
    doc = { ...doc, links: planLinks(doc) };
    const md = briefMarkdown(doc, press.id);
    expect(md).toContain('# French Press');
    expect(md).toContain('- **Target keyword:** french press');
    expect(md).toContain('- **URL:** /coffee/brewing/french-press');
    expect(md).toContain('- **Monthly searches:** 12,000');
    expect(md).toContain('- **H2: What you need**: Kit list.');
    expect(md).toContain('  - **H3: Grind size**');
    expect(md).toContain('- [Brewing](/coffee/brewing): Brewing');
    expect(md).toContain('1. [Guide](https://example.com/guide)');
    expect(allBriefsMarkdown(doc)).toBe(md);
    expect(briefMarkdown(doc, find(doc, 'Beans').id)).toContain('# Beans');
  });
});

describe('keyword lists and CSV', () => {
  it('reads Semrush, Search Console and plain lists', () => {
    const semrush = parseKeywordList('Keyword,Intent,Volume,Keyword Difficulty,CPC (USD)\nbest espresso machine,"Commercial, Informational","22,200",55,1.50\nBest Espresso Machine,Commercial,100,10,1\nhow to descale,Informational,2900,18,0.40\n');
    expect(semrush.volumeFrom).toBe('volume');
    expect(semrush.rows).toEqual([
      { keyword: 'best espresso machine', volume: 22200, kd: 55, cpc: 1.5, intent: 'commercial' },
      { keyword: 'how to descale', volume: 2900, kd: 18, cpc: 0.4, intent: 'informational' },
    ]);
    const gsc = parseKeywordList('Top queries,Clicks,Impressions,CTR,Position\nespresso,12,4300,0.3%,8.1\n');
    expect(gsc).toMatchObject({ volumeFrom: 'impressions', rows: [{ keyword: 'espresso', volume: 4300 }] });
    expect(parseKeywordList('- espresso\n2. latte art\n\nflat white').rows.map(r => r.keyword)).toEqual(['espresso', 'latte art', 'flat white']);
  });

  it('exports paths and scores, and round-trips the new metric fields', () => {
    let doc = docFromOutline(tree);
    const beans = find(doc, 'Beans');
    doc = updateNode(doc, beans.id, { targetKeyword: 'coffee beans', metrics: { volume: 5000, totalVolume: 7000, kd: 20, intent: 'transactional' } })!;
    const csv = exportCSV(doc);
    expect(csv.split('\r\n')[0]).toContain('path');
    expect(csv).toContain('/coffee/buy-coffee/coffee-beans');
    const back = parseImport(csv, 'map.csv');
    expect(back.ok).toBe(true);
    if (!back.ok) return;
    const imported = docFromOutline(back.items);
    expect(find(imported, 'Beans').metrics).toMatchObject({ volume: 5000, totalVolume: 7000, kd: 20, intent: 'transactional' });
  });

  it('loads maps saved before Phase 3 with sensible defaults', () => {
    const old = { ...createDoc(), links: [{ from: 'a', to: 'b' }] } as unknown as Record<string, unknown>;
    delete old.urlStructure;
    const r = parseDoc(old);
    expect(r.ok && r.doc.urlStructure).toBe('nested');
    const withBrief = docFromOutline([{ title: 'A', children: [{ title: 'B', children: [] }] }]);
    const a = withBrief.rootIds[0];
    const b = withBrief.nodes[a].childIds[0];
    const raw = JSON.parse(JSON.stringify({ ...withBrief, links: [{ from: a, to: b }] }));
    raw.nodes[a].brief = { summary: 'S', outline: [{ heading: 'H', level: 7 }], titleIdeas: 'nope' };
    const parsed = parseDoc(raw);
    expect(parsed.ok && parsed.doc.links[0].kind).toBe('manual');
    expect(parsed.ok && parsed.doc.nodes[a].brief).toMatchObject({ summary: 'S', outline: [{ heading: 'H', level: 2, notes: '' }], titleIdeas: [], competitors: [] });
  });
});
