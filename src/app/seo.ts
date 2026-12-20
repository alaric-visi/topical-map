import {
  CONTENT_TYPE_LABELS,
  INTENT_LABELS,
  IntentType,
  InternalLink,
  LINK_KIND_LABELS,
  LinkKind,
  MapNode,
  TopicalMapDoc,
  contentTypeForDepth,
} from './model';
import { ancestorsOf, getDepth, siblingIds } from './tree-ops';
import { slugify } from './text';

type Doc = TopicalMapDoc;

// ---------------------------------------------------------------------------
// Priority score
// ---------------------------------------------------------------------------

export const SCORE_HELP =
  'Score from 0 to 100: demand × value × ease. Demand grows with monthly search volume (100,000 or more scores in full), core pages count in full and outer pages at 70%, and ease falls as keyword difficulty rises. Pages without volume data have no score.';

/** How worthwhile a page is to write next. Null without volume data. */
export function priorityScore(n: MapNode): number | null {
  const volume = n.metrics?.totalVolume ?? n.metrics?.volume;
  if (volume === undefined || volume === null) return null;
  const demand = Math.min(1, Math.log10(Math.max(0, volume) + 1) / 5);
  const value = n.section === 'core' ? 1 : 0.7;
  const kd = n.metrics?.kd;
  const ease = kd === undefined || kd === null ? 0.6 : 1 - (Math.min(100, Math.max(0, kd)) / 100) * 0.8;
  return Math.round(100 * demand * value * ease);
}

// ---------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------

export function nodeSlug(n: MapNode): string {
  return n.slug || slugify(n.targetKeyword || n.title) || 'page';
}

/** The page's path under the map's URL structure. */
export function urlPath(doc: Doc, id: string): string {
  const n = doc.nodes[id];
  if (!n) return '';
  const chain = [...ancestorsOf(doc, id), n];
  const parts = doc.urlStructure === 'flat' ? [n] : doc.urlStructure === 'pillar' ? (chain.length > 1 ? [chain[0], n] : [n]) : chain;
  return '/' + parts.map(nodeSlug).join('/');
}

function allIds(doc: Doc): string[] {
  const out: string[] = [];
  const walk = (ids: string[]) =>
    ids.forEach(id => {
      if (!doc.nodes[id]) return;
      out.push(id);
      walk(doc.nodes[id].childIds);
    });
  walk(doc.rootIds);
  return out;
}

/** Paths used by more than one page. */
export function duplicatePaths(doc: Doc): Map<string, string[]> {
  const byPath = new Map<string, string[]>();
  for (const id of allIds(doc)) {
    const p = urlPath(doc, id);
    byPath.set(p, [...(byPath.get(p) ?? []), id]);
  }
  return new Map([...byPath].filter(([, ids]) => ids.length > 1));
}

/** Slugs for pages that have none, made unique so no two pages share a path. */
export function slugPatches(doc: Doc): { id: string; slug: string }[] {
  const patches: { id: string; slug: string }[] = [];
  let working = doc;
  const used = new Set(allIds(doc).filter(id => doc.nodes[id].slug).map(id => urlPath(doc, id)));
  for (const id of allIds(doc)) {
    const n = working.nodes[id];
    if (n.slug) continue;
    const base = slugify(n.targetKeyword || n.title) || 'page';
    let slug = base;
    for (let i = 2; ; i++) {
      const trial = { ...working, nodes: { ...working.nodes, [id]: { ...n, slug } } };
      const path = urlPath(trial, id);
      if (!used.has(path)) {
        used.add(path);
        working = trial;
        break;
      }
      slug = `${base}-${i}`;
    }
    patches.push({ id, slug });
  }
  return patches;
}

// ---------------------------------------------------------------------------
// Internal linking plan
// ---------------------------------------------------------------------------

export function anchorFor(n: MapNode): string {
  return n.targetKeyword || n.title;
}

/**
 * Links that follow the map's structure: every page links up to its parent and
 * the parent down to it; pages link to their neighbours at the same level; and
 * outer pages link across to a core page in the same pillar. Links added by
 * hand are kept.
 */
export function planLinks(doc: Doc): InternalLink[] {
  const manual = doc.links.filter(l => l.kind === 'manual' && doc.nodes[l.from] && doc.nodes[l.to]);
  const seen = new Set(manual.map(l => `${l.from}>${l.to}`));
  const out: InternalLink[] = [];
  const add = (from: string, to: string, kind: LinkKind) => {
    const key = `${from}>${to}`;
    if (from === to || seen.has(key) || !doc.nodes[from] || !doc.nodes[to]) return;
    seen.add(key);
    out.push({ from, to, kind, anchor: anchorFor(doc.nodes[to]) });
  };

  for (const id of allIds(doc)) {
    const n = doc.nodes[id];
    if (n.parentId) {
      add(id, n.parentId, 'up');
      add(n.parentId, id, 'down');
    }
  }
  for (const id of allIds(doc)) {
    const n = doc.nodes[id];
    if (!n.parentId) continue;
    const sibs = siblingIds(doc, n.parentId);
    const i = sibs.indexOf(id);
    if (sibs[i - 1]) add(id, sibs[i - 1], 'sibling');
    if (sibs[i + 1]) add(id, sibs[i + 1], 'sibling');
  }
  // Outer pages pass authority to the core: link each to the nearest core page in its pillar.
  for (const id of allIds(doc)) {
    const n = doc.nodes[id];
    if (n.section !== 'outer' || !n.parentId) continue;
    const ancestors = ancestorsOf(doc, id);
    const pillar = ancestors[0];
    const candidates = [pillar.id, ...pillar.childIds].map(c => doc.nodes[c]).filter((c): c is MapNode => !!c && c.section === 'core' && c.id !== id);
    const target = candidates.find(c => !ancestors.some(a => a.id === c.id)) ?? null;
    if (target) add(id, target.id, 'bridge');
  }
  return [...manual, ...out];
}

export function linksFrom(doc: Doc, id: string): InternalLink[] {
  return doc.links.filter(l => l.from === id && doc.nodes[l.to]);
}

export function linksTo(doc: Doc, id: string): InternalLink[] {
  return doc.links.filter(l => l.to === id && doc.nodes[l.from]);
}

function csvCell(value: string | number): string {
  let s = String(value);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",;\n\r\t]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/** One row per link, for building the links into a site. */
export function linkMatrixCSV(doc: Doc): string {
  const rows = [['from_title', 'from_path', 'to_title', 'to_path', 'anchor', 'kind'].join(',')];
  for (const l of doc.links) {
    const from = doc.nodes[l.from];
    const to = doc.nodes[l.to];
    if (!from || !to) continue;
    rows.push([from.title, urlPath(doc, from.id), to.title, urlPath(doc, to.id), l.anchor ?? anchorFor(to), LINK_KIND_LABELS[l.kind]].map(csvCell).join(','));
  }
  return '\uFEFF' + rows.join('\r\n') + '\r\n';
}

// ---------------------------------------------------------------------------
// Keywords, SERP overlap and clustering
// ---------------------------------------------------------------------------

export function normalizeKeyword(k: string): string {
  return k.toLowerCase().replace(/\s+/g, ' ').trim();
}

/** Host and path, without protocol, www, trailing slash, query or fragment. */
export function normalizeUrl(u: string): string {
  try {
    const url = new URL(u);
    return (url.hostname.replace(/^www\./, '') + url.pathname.replace(/\/+$/, '')).toLowerCase();
  } catch {
    return u.toLowerCase();
  }
}

/** How many ranking URLs two result sets share. */
export function serpOverlap(a: string[], b: string[]): number {
  const set = new Set(a.map(normalizeUrl));
  return new Set(b.map(normalizeUrl).filter(u => set.has(u))).size;
}

const STOPWORDS = new Set(['a', 'an', 'the', 'for', 'of', 'to', 'in', 'on', 'and', 'or', 'with', 'is', 'are', 'my', 'your']);

/** A crude wording fingerprint: same words regardless of order, plurals or filler words. */
export function wordingKey(k: string): string {
  return normalizeKeyword(k)
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(w => w && !STOPWORDS.has(w))
    .map(w => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w))
    .sort()
    .join(' ');
}

export interface KeywordRow {
  keyword: string;
  volume?: number;
  kd?: number;
  cpc?: number;
  intent?: IntentType;
}

export interface KeywordCluster {
  head: KeywordRow;
  members: KeywordRow[];
  totalVolume: number;
  method: 'serp' | 'wording';
}

/**
 * Groups keywords that should share one page. With search results, keywords
 * join the highest-volume keyword's group when their top 10s share at least
 * `threshold` URLs ("hard" mode requires that with every member). Keywords
 * without results are grouped by wording instead.
 */
export function clusterKeywords(
  rows: KeywordRow[],
  serps: (keyword: string) => string[] | undefined,
  threshold = 3,
  mode: 'soft' | 'hard' = 'soft'
): KeywordCluster[] {
  const sorted = [...rows].sort((a, b) => (b.volume ?? -1) - (a.volume ?? -1) || a.keyword.localeCompare(b.keyword));
  const assigned = new Set<string>();
  const clusters: KeywordCluster[] = [];
  for (const head of sorted) {
    if (assigned.has(head.keyword)) continue;
    assigned.add(head.keyword);
    const members = [head];
    const headUrls = serps(head.keyword);
    if (headUrls?.length) {
      for (const other of sorted) {
        if (assigned.has(other.keyword)) continue;
        const urls = serps(other.keyword);
        if (!urls?.length) continue;
        const fits = mode === 'hard' ? members.every(m => serpOverlap(serps(m.keyword) ?? [], urls) >= threshold) : serpOverlap(headUrls, urls) >= threshold;
        if (fits) {
          members.push(other);
          assigned.add(other.keyword);
        }
      }
    } else {
      const key = wordingKey(head.keyword);
      for (const other of sorted) {
        if (assigned.has(other.keyword) || serps(other.keyword)?.length) continue;
        if (wordingKey(other.keyword) === key) {
          members.push(other);
          assigned.add(other.keyword);
        }
      }
    }
    clusters.push({ head, members, totalVolume: members.reduce((sum, m) => sum + (m.volume ?? 0), 0), method: headUrls?.length ? 'serp' : 'wording' });
  }
  return clusters;
}

export interface Overlap {
  a: string;
  b: string;
  shared: number;
  reason: 'same_keyword' | 'serp';
}

/**
 * Pages likely to compete in search: the same target keyword, or target
 * keywords whose top 10 results share at least `threshold` URLs.
 */
export function findOverlaps(doc: Doc, serps: (keyword: string) => string[] | undefined, threshold = 3): Overlap[] {
  const pages = allIds(doc)
    .map(id => doc.nodes[id])
    .filter(n => n.targetKeyword.trim())
    .map(n => {
      const urls = serps(n.targetKeyword);
      return { id: n.id, keyword: normalizeKeyword(n.targetKeyword), urls: urls?.length ? new Set(urls.map(normalizeUrl)) : null };
    });
  const out: Overlap[] = [];
  for (let i = 0; i < pages.length; i++) {
    for (let j = i + 1; j < pages.length; j++) {
      const a = pages[i];
      const b = pages[j];
      if (a.keyword === b.keyword) {
        out.push({ a: a.id, b: b.id, shared: 10, reason: 'same_keyword' });
        continue;
      }
      if (!a.urls || !b.urls) continue;
      let shared = 0;
      b.urls.forEach(u => {
        if (a.urls!.has(u)) shared++;
      });
      if (shared >= threshold) out.push({ a: a.id, b: b.id, shared, reason: 'serp' });
    }
  }
  return out;
}

export function overlapsFor(overlaps: Overlap[], id: string): { other: string; shared: number; reason: Overlap['reason'] }[] {
  return overlaps.flatMap(o => (o.a === id ? [{ other: o.b, shared: o.shared, reason: o.reason }] : o.b === id ? [{ other: o.a, shared: o.shared, reason: o.reason }] : []));
}

export type Placement = { action: 'merge'; nodeId: string } | { action: 'child'; parentId: string } | { action: 'imported' } | { action: 'skip' };

export function wordTokens(text: string): Set<string> {
  return new Set(wordingKey(text).split(' ').filter(Boolean));
}

/**
 * Where an imported keyword cluster probably belongs: merged into a page that
 * already targets it (same keyword or overlapping results), as a child of the
 * closest-worded pillar or cluster, or in an "Imported keywords" pillar.
 */
export function suggestPlacement(doc: Doc, cluster: KeywordCluster, serps: (keyword: string) => string[] | undefined, threshold = 3): Placement {
  const keys = new Set(cluster.members.map(m => normalizeKeyword(m.keyword)));
  const headUrls = serps(cluster.head.keyword);
  let best: { id: string; score: number } | null = null;
  for (const id of allIds(doc)) {
    const n = doc.nodes[id];
    const target = normalizeKeyword(n.targetKeyword);
    if (target && keys.has(target)) return { action: 'merge', nodeId: id };
    const nodeUrls = target ? serps(target) : undefined;
    if (headUrls?.length && nodeUrls?.length && serpOverlap(headUrls, nodeUrls) >= threshold) return { action: 'merge', nodeId: id };
    if (getDepth(doc, id) > 1) continue;
    const a = wordTokens(cluster.head.keyword);
    const b = wordTokens(`${n.title} ${n.targetKeyword}`);
    const shared = [...a].filter(t => b.has(t)).length;
    const score = shared / Math.max(1, new Set([...a, ...b]).size) + getDepth(doc, id) * 0.01;
    if (shared > 0 && score >= 0.25 && (!best || score > best.score)) best = { id, score };
  }
  return best ? { action: 'child', parentId: best.id } : { action: 'imported' };
}

// ---------------------------------------------------------------------------
// Briefs as Markdown
// ---------------------------------------------------------------------------

export function briefMarkdown(doc: Doc, id: string): string {
  const n = doc.nodes[id];
  if (!n) return '';
  const depth = getDepth(doc, id);
  const lines: string[] = [`# ${n.title}`, ''];
  const facts = [
    `**Target keyword:** ${n.targetKeyword || 'not set'}`,
    `**Search intent:** ${INTENT_LABELS[n.intent]}`,
    `**Page type:** ${CONTENT_TYPE_LABELS[contentTypeForDepth(depth)]} (${n.section} section)`,
    `**URL:** ${urlPath(doc, id)}`,
  ];
  if (n.metrics?.volume !== undefined) facts.push(`**Monthly searches:** ${n.metrics.volume.toLocaleString('en-GB')}`);
  if (n.metrics?.kd !== undefined) facts.push(`**Keyword difficulty:** ${n.metrics.kd}`);
  lines.push(...facts.map(f => `- ${f}`));
  if (n.secondaryKeywords.length) lines.push(`- **Secondary keywords:** ${n.secondaryKeywords.join(', ')}`);
  const path = ancestorsOf(doc, id).map(a => a.title);
  if (path.length) lines.push(`- **Sits under:** ${path.join(' › ')}`);
  lines.push('');

  const b = n.brief;
  if (b) {
    if (b.summary) lines.push('## Summary', '', b.summary, '');
    if (b.titleIdeas.length) lines.push('## Title ideas', '', ...b.titleIdeas.map(t => `- ${t}`), '');
    if (b.metaDescription) lines.push('## Meta description', '', b.metaDescription, '');
    if (b.outline.length) {
      lines.push('## Outline', '');
      for (const s of b.outline) lines.push(`${s.level === 3 ? '  ' : ''}- **H${s.level}: ${s.heading}**${s.notes ? `: ${s.notes}` : ''}`);
      lines.push('');
    }
  }
  const questions = [...new Set([...(b?.questions ?? []), ...n.questions])];
  if (questions.length) lines.push('## Questions to answer', '', ...questions.map(q => `- ${q}`), '');
  if (b?.entities.length) lines.push('## Entities to mention', '', ...b.entities.map(e => `- ${e}`), '');

  const out = linksFrom(doc, id);
  const inbound = linksTo(doc, id);
  if (out.length || inbound.length) {
    lines.push('## Internal links', '');
    if (out.length) lines.push('Link from this page to:', '', ...out.map(l => `- [${l.anchor ?? anchorFor(doc.nodes[l.to])}](${urlPath(doc, l.to)}): ${doc.nodes[l.to].title}`), '');
    if (inbound.length) lines.push('Pages that link here:', '', ...inbound.map(l => `- ${doc.nodes[l.from].title} (${urlPath(doc, l.from)})`), '');
  }
  if (b?.competitors.length) lines.push('## Currently ranking', '', ...b.competitors.map((c, i) => `${i + 1}. [${c.title || c.url}](${c.url})`), '');
  if (n.notes) lines.push('## Notes', '', n.notes, '');
  if (b) lines.push(`_Brief generated ${b.generatedAt.slice(0, 10)}._`, '');
  return lines.join('\n');
}

/** Every page that has a brief, in map order, in one document. */
export function allBriefsMarkdown(doc: Doc): string {
  const ids = allIds(doc).filter(id => doc.nodes[id].brief);
  return ids.map(id => briefMarkdown(doc, id)).join('\n---\n\n');
}
