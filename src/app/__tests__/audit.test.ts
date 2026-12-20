import './setup';
import { describe, it, expect } from 'vitest';
import { OutlineItem, TopicalMapDoc } from '../model';
import { docFromOutline, updateNode } from '../tree-ops';
import {
  compareCompetitor,
  gscPatches,
  isContentUrl,
  matchSite,
  overallProgress,
  parseGsc,
  parseUrlList,
  pillarProgress,
  refreshCandidates,
  slugToPhrase,
} from '../audit';

const find = (doc: TopicalMapDoc, title: string) => Object.values(doc.nodes).find(n => n.title === title)!;

const tree: OutlineItem[] = [
  {
    title: 'Coffee Brewing',
    targetKeyword: 'coffee brewing',
    section: 'core',
    children: [
      {
        title: 'French Press',
        targetKeyword: 'french press',
        children: [
          { title: 'How to Use a French Press', targetKeyword: 'how to use a french press', children: [] },
          { title: 'French Press Ratio', targetKeyword: 'french press coffee ratio', children: [] },
        ],
      },
      { title: 'Pour Over', targetKeyword: 'pour over coffee', children: [{ title: 'Pour Over Grind Size', targetKeyword: 'pour over grind size', children: [] }] },
      { title: 'Cold Brew', targetKeyword: 'cold brew', children: [] },
    ],
  },
];

const site = [
  'https://www.shop.example/',
  'https://www.shop.example/blog/french-press-guide/',
  'https://www.shop.example/blog/how-to-use-french-press/',
  'https://www.shop.example/blog/french-press/ratio/',
  'https://www.shop.example/coffee-brewing/',
  'https://www.shop.example/blog/pour-over-coffee/',
  'https://www.shop.example/blog/pour-over-coffee-explained/',
  'https://www.shop.example/blog/espresso-tamping/',
  'https://www.shop.example/tag/coffee/',
  'https://www.shop.example/blog/page/2/',
  'https://www.shop.example/wp-content/uploads/a.jpg',
  'https://www.shop.example/cart/',
  'https://www.shop.example/blog/?p=12',
];

describe('coverage audit', () => {
  it('ignores non-content URLs', () => {
    expect(site.filter(isContentUrl)).toHaveLength(7);
  });

  it('matches pages to topics one to one, and reports gaps, orphans, duplicates and missing URLs', () => {
    let doc = docFromOutline(tree);
    doc = updateNode(doc, find(doc, 'French Press Ratio').id, { slug: 'ratio' })!;
    doc = updateNode(doc, find(doc, 'Cold Brew').id, { url: 'https://shop.example/cold-brew/' })!;
    const c = matchSite(doc, site);
    const matched = Object.fromEntries(c.matches.map(m => [doc.nodes[m.nodeId].title, m.url.replace('https://www.shop.example', '')]));
    expect(matched).toEqual({
      'Coffee Brewing': '/coffee-brewing/',
      'French Press': '/blog/french-press-guide/',
      'How to Use a French Press': '/blog/how-to-use-french-press/',
      'French Press Ratio': '/blog/french-press/ratio/',
      'Pour Over': '/blog/pour-over-coffee/',
    });
    expect(c.gaps.map(id => doc.nodes[id].title)).toEqual(['Pour Over Grind Size', 'Cold Brew']);
    expect(c.orphans).toEqual([
      { url: 'https://www.shop.example/blog/pour-over-coffee-explained/', closest: { nodeId: find(doc, 'Pour Over').id, score: 0.86 } },
      { url: 'https://www.shop.example/blog/espresso-tamping/' },
    ]);
    expect(c.notInSitemap).toEqual([find(doc, 'Cold Brew').id]);
    expect(c.ignored).toBe(6);
  });

  it('reads pasted sitemaps and URL lists', () => {
    expect(parseUrlList('<urlset><url><loc>https://a.com/x</loc></url><url><loc><![CDATA[https://a.com/y?a=1&amp;b=2]]></loc></url></urlset>')).toEqual(['https://a.com/x', 'https://a.com/y?a=1&b=2']);
    expect(parseUrlList('https://a.com/x\nnope\nhttps://a.com/x, https://a.com/z')).toEqual(['https://a.com/x', 'https://a.com/z']);
  });
});

describe('competitor comparison', () => {
  it('shows shared topics, your exclusive topics and their uncovered pages by folder', () => {
    const doc = docFromOutline(tree);
    const theirs = [
      'https://rival.example/guides/french-press/',
      'https://rival.example/guides/cold-brew-at-home/',
      'https://rival.example/guides/aeropress-recipes/',
      'https://rival.example/guides/moka-pot-2026/',
      'https://rival.example/shop/burr-grinders/',
    ];
    const r = compareCompetitor(doc, theirs);
    expect(r.shared.map(m => doc.nodes[m.nodeId].title).sort()).toEqual(['Cold Brew', 'French Press']);
    expect(r.yoursOnly.map(id => doc.nodes[id].title)).toContain('Pour Over');
    expect(r.theirsOnly).toEqual([
      { folder: '/guides/', urls: ['https://rival.example/guides/aeropress-recipes/', 'https://rival.example/guides/moka-pot-2026/'] },
      { folder: '/shop/', urls: ['https://rival.example/shop/burr-grinders/'] },
    ]);
    expect(slugToPhrase('https://rival.example/guides/moka-pot-2026/')).toBe('moka pot');
    expect(slugToPhrase('https://rival.example/p/best-burr-grinders/123')).toBe('best burr grinders');
  });
});

describe('Search Console', () => {
  const pages = '\uFEFFTop pages,Clicks,Impressions,CTR,Position\nhttps://www.shop.example/blog/french-press-guide/,40,2000,2%,7.4\nhttps://www.shop.example/coffee-brewing/,300,4000,7.5%,2.1\nhttps://www.shop.example/brewing/pour-over/,5,800,0.63%,3.2\nhttps://www.shop.example/unknown/,1,50,2%,30\n';
  const queries = 'Top queries,Clicks,Impressions,CTR,Position\ncold brew,12,900,1.33%,11\nfrench press,30,1500,2%,8\nmoka pot,0,700,0%,40\n';

  it('parses page and query exports, including percentages', () => {
    const p = parseGsc(pages)!;
    expect(p.kind).toBe('pages');
    expect(p.rows).toHaveLength(4);
    expect(p.rows[0]).toEqual({ key: 'https://www.shop.example/blog/french-press-guide/', stats: { clicks: 40, impressions: 2000, ctr: 0.02, position: 7.4 } });
    expect(p.rows[2].stats.ctr).toBeCloseTo(0.0063);
    expect(parseGsc(queries)?.kind).toBe('queries');
    expect(parseGsc('Country,Clicks,Impressions\nUK,1,2')).toBeNull();
  });

  it('attaches figures by URL, planned path and target keyword, and flags refresh candidates', () => {
    let doc = docFromOutline(tree, { name: 'x' });
    doc = { ...doc, urlStructure: 'flat' };
    doc = updateNode(doc, find(doc, 'French Press').id, { url: 'https://shop.example/blog/french-press-guide' })!;
    doc = updateNode(doc, find(doc, 'Pour Over').id, { slug: 'brewing/pour-over' })!;
    const files = [parseGsc(pages)!, parseGsc(queries)!];
    const r = gscPatches({ ...doc, urlStructure: 'flat' }, files, '2026-10-18T00:00:00Z', { markPublished: true });
    let out = doc;
    r.patches.forEach(p => (out = updateNode(out, p.id, p.fields)!));
    expect(r.matchedPages).toBe(3);
    expect(find(out, 'Pour Over')).toMatchObject({ url: 'https://www.shop.example/brewing/pour-over/', performance: { page: { position: 3.2 } } });
    expect(find(out, 'French Press').performance).toMatchObject({ page: { position: 7.4 }, query: { impressions: 1500 } });
    expect(find(out, 'French Press').status).toBe('published');
    expect(find(out, 'Coffee Brewing')).toMatchObject({ url: 'https://www.shop.example/coffee-brewing/', status: 'published' });
    expect(find(out, 'Cold Brew')).toMatchObject({ status: 'idea', performance: { query: { position: 11 } } });
    expect(r.unmatchedQueries.map(q => q.key)).toEqual(['moka pot']);
    expect(r.unmatchedPages.map(p => p.key)).toContain('https://www.shop.example/unknown/');
    expect(refreshCandidates(out).map(c => [out.nodes[c.id].title, c.reason])).toEqual([
      ['French Press', 'striking_distance'],
      ['Pour Over', 'low_ctr'],
    ]);
    out = updateNode(out, find(out, 'Coffee Brewing').id, { performance: { page: { clicks: 10, impressions: 4000, ctr: 0.01, position: 2 }, importedAt: '' } })!;
    expect(refreshCandidates(out).map(c => c.reason)).toEqual(['low_ctr', 'striking_distance', 'low_ctr']);
  });

  it('counts published pages per pillar', () => {
    let doc = docFromOutline(tree);
    doc = updateNode(doc, find(doc, 'Cold Brew').id, { status: 'published' })!;
    doc = updateNode(doc, find(doc, 'Pour Over').id, { status: 'refresh' })!;
    expect(pillarProgress(doc, doc.rootIds[0])).toEqual({ published: 2, total: 7 });
    expect(overallProgress(doc)).toEqual({ published: 2, total: 7 });
  });
});
