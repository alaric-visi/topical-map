import './setup';
import { describe, it, expect } from 'vitest';
import { createDoc, parseDoc, MAX_DEPTH, OutlineItem } from '../model';
import * as ops from '../tree-ops';
import { exportCSV, parseCSV, csvToOutline, exportMarkdown, parseOutlineText, exportOPML, parseImport, encodeShareHash, decodeShareHash, exportJSON } from '../io';
import { pillarTemplate } from '../templates';

const tree: OutlineItem[] = [
  { title: 'Coffee', children: pillarTemplate('coffee') },
  { title: 'Tea', children: [{ title: 'Green tea', children: [{ title: 'Matcha', children: [] }] }] },
];
const make = () => ops.docFromOutline(tree, { name: 'Drinks' });
const titles = (doc: ReturnType<typeof createDoc>, ids = doc.rootIds): unknown =>
  ids.map(id => [doc.nodes[id].title, titles(doc, doc.nodes[id].childIds)]);
const strip = (items: OutlineItem[]): unknown => items.map(i => [i.title, strip(i.children)]);

describe('tree operations', () => {
  it('lifts over-deep items to supporting level instead of dropping them', () => {
    const { doc } = ops.insertOutline(createDoc(), null, 0, [{ title: 'A', children: [{ title: 'B', children: [{ title: 'C', children: [{ title: 'D', children: [] }] }] }] }]);
    expect(titles(doc)).toEqual([['A', [['B', [['C', []], ['D', []]]]]]]);
  });

  it('inherits section from the parent and defaults pillars to core', () => {
    const doc = make();
    const coffee = doc.nodes[doc.rootIds[0]];
    expect(coffee.section).toBe('core');
    const tools = coffee.childIds.map(id => doc.nodes[id]).find(n => n.title === 'Best Coffee Tools')!;
    expect(tools.section).toBe('core');
    expect(doc.nodes[tools.childIds[0]].section).toBe('core');
    const whatIs = doc.nodes[coffee.childIds[0]];
    expect(whatIs.section).toBe('outer');
  });

  it('refuses moves into its own branch or deeper than three levels', () => {
    const doc = make();
    const coffee = doc.rootIds[0];
    const cluster = doc.nodes[coffee].childIds[0];
    expect(ops.moveNode(doc, coffee, cluster, 0)).toBeNull();
    const tea = doc.rootIds[1];
    expect(ops.moveNode(doc, tea, cluster, 0)).toBeNull(); // tea has depth-2 branch
    const moved = ops.moveNode(doc, doc.nodes[cluster].childIds[0], null, 0)!;
    expect(moved.rootIds).toHaveLength(3);
  });

  it('indents, outdents and reorders', () => {
    const doc = make();
    const [coffee, tea] = doc.rootIds;
    const [c1, c2] = doc.nodes[coffee].childIds;
    expect(ops.indent(doc, c2)).toBeNull(); // c2's children would end up four levels deep
    expect(ops.indent(doc, coffee)).toBeNull(); // first sibling has nothing to indent under
    const sup = doc.nodes[c1].childIds[1];
    const out = ops.outdent(doc, sup)!;
    expect(out.nodes[coffee].childIds.indexOf(sup)).toBe(1);
    expect(out.nodes[sup].parentId).toBe(coffee);
    const up = ops.shiftWithinSiblings(doc, tea, -1)!;
    expect(up.rootIds).toEqual([tea, coffee]);
    expect(ops.shiftWithinSiblings(doc, tea, 1)).toBeNull();
  });

  it('deletes a branch and restores it in place', () => {
    const doc = make();
    const coffee = doc.rootIds[0];
    const cluster = doc.nodes[coffee].childIds[1];
    const result = ops.deleteNode(doc, cluster)!;
    expect(Object.keys(result.doc.nodes)).toHaveLength(Object.keys(doc.nodes).length - 5);
    const restored = ops.restoreSubtree(result.doc, result.snapshot)!;
    expect(titles(restored)).toEqual(titles(doc));
    expect(ops.restoreSubtree(restored, result.snapshot)).toBeNull();
  });

  it('counts stats by depth', () => {
    const s = ops.computeStats(make());
    expect([s.pillars, s.clusters, s.supporting, s.total]).toEqual([2, 5, 14, 21]);
  });

  it('flattens with collapse and filters, keeping ancestors of matches', () => {
    const doc = make();
    const coffee = doc.rootIds[0];
    expect(ops.flattenVisible(doc, { [coffee]: true }).map(i => doc.nodes[i.id].title)).toEqual(['Coffee', 'Tea', 'Green tea', 'Matcha']);
    const f = ops.flattenVisible(doc, { [coffee]: true }, { ...ops.EMPTY_FILTERS, query: 'matcha' });
    expect(f.map(i => [doc.nodes[i.id].title, i.matches])).toEqual([['Tea', false], ['Green tea', false], ['Matcha', true]]);
    const commercial = ops.flattenVisible(doc, {}, { ...ops.EMPTY_FILTERS, intents: ['transactional'] });
    expect(commercial.map(i => doc.nodes[i.id].title)).toEqual(['Coffee', 'Best Coffee Tools', 'Coffee Tool Reviews']);
  });

  it('projects drag depth from sideways movement and respects branch height', () => {
    const doc = make();
    const items = ops.flattenVisible(doc, {});
    const tea = doc.rootIds[1];
    const green = doc.nodes[tea].childIds[0];
    const matcha = doc.nodes[green].childIds[0];
    const lastCoffeeLeaf = items[items.findIndex(i => i.id === tea) - 1].id;
    // Drag Matcha up over the last coffee leaf, no sideways movement: stays supporting.
    const p = ops.getProjection(items, matcha, lastCoffeeLeaf, 0, 20, 0)!;
    expect(p).toMatchObject({ depth: 2, valid: true });
    const drop = ops.resolveDrop(items, matcha, lastCoffeeLeaf, p);
    const moved = ops.moveAfter(doc, matcha, drop.parentId, drop.afterId)!;
    expect(moved.nodes[matcha].parentId).toBe(doc.nodes[lastCoffeeLeaf].parentId);
    // Between two supporting rows it stays supporting, however far left it is dragged.
    const left = ops.getProjection(items, matcha, lastCoffeeLeaf, -100, 20, 0)!;
    expect(left.depth).toBe(2);
    // Over Tea (first row of the next pillar) and dragged left, it becomes a pillar.
    const asPillar = ops.getProjection(items, matcha, tea, -100, 20, 0)!;
    expect(asPillar).toMatchObject({ depth: 0, parentId: null, valid: true });
    // A pillar with a two-level branch cannot go below the top level.
    const teaHigh = ops.subtreeHeight(doc, tea);
    const teaItems = ops.flattenVisible(doc, {}, ops.EMPTY_FILTERS, tea);
    const deep = ops.getProjection(teaItems, tea, lastCoffeeLeaf, 200, 20, teaHigh)!;
    expect(deep.depth).toBe(0);
  });
});

describe('validation and repair', () => {
  it('repairs cycles, orphans, bad fields and over-deep nodes', () => {
    const raw = {
      schemaVersion: 2, id: 'm', rootIds: ['a', 'ghost'],
      nodes: {
        a: { id: 'a', title: 'A', childIds: ['b'], intent: 'nonsense' },
        b: { id: 'b', title: 'B', parentId: 'a', childIds: ['c'] },
        c: { id: 'c', title: 'C', parentId: 'b', childIds: ['d', 'a'] },
        d: { id: 'd', title: 'D', parentId: 'c', childIds: [] },
        o: { title: 'Orphan', parentId: 'missing', childIds: [] },
        bad: { id: 'bad' },
      },
    };
    const r = parseDoc(raw);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(titles(r.doc)).toEqual([['A', [['B', [['C', []], ['D', []]]]]], ['Orphan', []]]);
    expect(r.doc.nodes.a.intent).toBe('informational');
    expect(r.doc.nodes.d.parentId).toBe('b');
  });
  it('rejects data that is not a v2 map', () => {
    expect(parseDoc({ version: 1 }).ok).toBe(false);
  });
});

describe('import and export', () => {
  it('round-trips JSON losslessly', () => {
    const doc = make();
    const result = parseImport(exportJSON(doc), 'map.json');
    expect(result.ok && result.doc).toEqual(doc);
  });

  it('round-trips CSV, including awkward text and metrics', () => {
    let doc = make();
    const id = doc.nodes[doc.rootIds[0]].childIds[0];
    doc = ops.updateNode(doc, id, {
      title: 'Quotes "and", commas;\nnew lines', targetKeyword: '=cmd', secondaryKeywords: ['a, b', 'c'],
      questions: ['Why?', 'How?'], priority: 1, status: 'refresh', metrics: { volume: 1200, kd: 35, cpc: 1.5 }, notes: '  padded  ',
    })!;
    const csv = exportCSV(doc);
    expect(csv.startsWith('\uFEFF')).toBe(true);
    expect(csv).toContain("'=cmd");
    const result = parseImport(csv, 'map.csv');
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const back = ops.docFromOutline(result.items);
    expect(titles(back)).toEqual(titles(doc));
    const n = Object.values(back.nodes).find(x => x.title.startsWith('Quotes'))!;
    expect(n).toMatchObject({ targetKeyword: '=cmd', secondaryKeywords: ['a, b', 'c'], questions: ['Why?', 'How?'], priority: 1, status: 'refresh', metrics: { volume: 1200, kd: 35, cpc: 1.5 }, notes: 'padded' });
  });

  it('reads a CSV with only a level column, and semicolon delimiters', () => {
    const rows = parseCSV('Title;Level;Intent\nShoes;1;info\nRunning shoes;2;Commercial\nBest trail shoes;3;transactional\nBoots;1;\n');
    const items = csvToOutline(rows);
    expect(strip(items)).toEqual([['Shoes', [['Running shoes', [['Best trail shoes', []]]]]], ['Boots', []]]);
    expect(items[0].children[0].intent).toBe('commercial');
  });

  it('round-trips Markdown and OPML titles', () => {
    const doc = make();
    const md = parseImport(exportMarkdown(doc), 'map.md');
    expect(md.ok && md.title).toBe('Drinks');
    expect(md.ok && strip(md.items)).toEqual(titles(doc));
    const opml = parseImport(exportOPML(doc), 'map.opml');
    expect(opml.ok && strip(opml.items)).toEqual(titles(doc));
    expect(opml.ok && opml.items[0].children[2].intent).toBe('commercial');
  });

  it('parses pasted outlines in common shapes', () => {
    expect(strip(parseOutlineText('Coffee\n  Brewing\n    French press\n    Pour over\n  Beans\nTea').items)).toEqual([
      ['Coffee', [['Brewing', [['French press', []], ['Pour over', []]]], ['Beans', []]]], ['Tea', []],
    ]);
    expect(strip(parseOutlineText('1. Coffee\n   - **Brewing**\n   - [ ] Beans\n2. Tea').items)).toEqual([['Coffee', [['Brewing', []], ['Beans', []]]], ['Tea', []]]);
    expect(strip(parseOutlineText('## Coffee\n- Beans\n## Tea\n### Green\n- Matcha').items)).toEqual([['Coffee', [['Beans', []]]], ['Tea', [['Green', [['Matcha', []]]]]]]);
    expect(parseOutlineText('# Only heading').items).toHaveLength(1);
  });

  it('reads Phase 0 JSON and reports empty or broken input', () => {
    const v1 = JSON.stringify({ version: 1, nodes: [{ id: 'x', title: 'Old pillar', intent: 'commercial', children: [{ title: 'Kid', children: [] }] }] });
    const r = parseImport(v1, 'old.json');
    expect(r.ok && r.count).toBe(2);
    expect(parseImport('{ broken', 'x.json').ok).toBe(false);
    expect(parseImport('   ').ok).toBe(false);
  });

  it('encodes and decodes share links', () => {
    const doc = make();
    const hash = encodeShareHash(doc);
    const back = decodeShareHash('#' + hash)!;
    expect(titles(back)).toEqual(titles(doc));
    expect(back.name).toBe('Drinks');
    expect(Object.values(back.nodes).map(n => n.section).sort()).toEqual(Object.values(doc.nodes).map(n => n.section).sort());
    expect(decodeShareHash('#map=garbage')).toBeNull();
    expect(MAX_DEPTH).toBe(2);
  });
});
