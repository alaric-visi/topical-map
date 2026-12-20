/**
 * Audit logic, all pure: matching a site's URLs to the map, comparing a
 * competitor's coverage, reading Search Console exports, refresh rules and
 * publishing progress.
 */
import { MapNode, NodeFields, Performance, SearchStats, TopicalMapDoc } from './model';
import { nodeSlug, normalizeKeyword, normalizeUrl, urlPath, wordTokens } from './seo';
import { parseCSV } from './io';

type Doc = TopicalMapDoc;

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

const decode = (s: string) => {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
};

// ---------------------------------------------------------------------------
// URLs
// ---------------------------------------------------------------------------

const ASSET = /\.(jpe?g|png|gif|webp|avif|svg|ico|pdf|docx?|xlsx?|zip|css|js|json|xml|txt|mp4|webm|mp3)$/i;
const NON_CONTENT =
  /(^|\/)(tag|tags|category|categories|author|authors|feed|rss|wp-content|wp-json|wp-admin|cart|basket|checkout|account|my-account|login|signin|register|search|privacy(-policy)?|cookies?(-policy)?|terms(-and-conditions|-of-service)?|legal|sitemap|thank-you|thanks)(\/|$)/i;

/** Pages worth matching: not the home page, assets, archives, account pages, pagination or URLs with queries. */
export function isContentUrl(raw: string): boolean {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return false;
  }
  const path = decode(u.pathname).toLowerCase();
  if (path === '/' || !path || u.search) return false;
  return !ASSET.test(path) && !NON_CONTENT.test(path) && !/\/page\/\d+\/?$/.test(path);
}

export function displayPath(raw: string): string {
  try {
    const u = new URL(raw);
    return decode(u.pathname) || '/';
  } catch {
    return raw;
  }
}

/** Reads a pasted sitemap (XML) or list of URLs. */
export function parseUrlList(text: string): string[] {
  const fromXml = [...text.matchAll(/<(?:\w+:)?loc>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/(?:\w+:)?loc>/gi)].map(m => m[1].replace(/&amp;/g, '&').trim());
  const list = fromXml.length ? fromXml : text.split(/[\r\n,\t ]+/).map(s => s.trim());
  const out = new Set<string>();
  for (const item of list) {
    try {
      const u = new URL(item);
      if (u.protocol === 'http:' || u.protocol === 'https:') out.add(u.toString());
    } catch {
      // not a URL
    }
  }
  return [...out];
}

export function siteOrigin(urls: string[]): string {
  const counts = new Map<string, number>();
  for (const raw of urls) {
    try {
      const host = new URL(raw).hostname.replace(/^www\./, '');
      counts.set(host, (counts.get(host) ?? 0) + 1);
    } catch {
      // skip
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
}

/** Words that say little about a page's topic when they appear in a URL or title. */
const MATCH_STOP = new Set(['how', 'what', 'why', 'when', 'where', 'which', 'who', 'do', 'does', 'can', 'guide', 'guides', 'complete', 'ultimate']);
const FOLDER_WORDS = new Set(['blog', 'blogs', 'post', 'posts', 'article', 'articles', 'news', 'resources', 'resource', 'learn', 'insight', 'en', 'us', 'uk', 'gb', 'au', 'ca', 'amp', 'p', 'page', 'index']);

const matchTokens = (text: string) => new Set([...wordTokens(text)].filter(t => !MATCH_STOP.has(t)));

interface UrlInfo {
  url: string;
  key: string;
  slug: string;
  last: Set<string>;
  folders: Set<string>;
}

function urlInfo(raw: string): UrlInfo {
  const u = new URL(raw);
  const segments = decode(u.pathname)
    .toLowerCase()
    .split('/')
    .filter(Boolean)
    .map(s => s.replace(/\.(html?|php|aspx?)$/, ''));
  let last = segments.length - 1;
  while (last > 0 && /^\d+$/.test(segments[last])) last--;
  const slug = segments[last] ?? '';
  const words = (s: string) => s.replace(/[-_+]/g, ' ');
  return {
    url: raw,
    key: normalizeUrl(raw),
    slug,
    last: matchTokens(words(slug)),
    folders: new Set(segments.slice(0, last).flatMap(s => [...matchTokens(words(s))]).filter(t => !FOLDER_WORDS.has(t))),
  };
}

/** Turns a URL's last segment into a keyword-like phrase: /blog/best-burr-grinders-2026/ → "best burr grinders". */
export function slugToPhrase(raw: string): string {
  const info = (() => {
    try {
      return urlInfo(raw);
    } catch {
      return null;
    }
  })();
  if (!info) return '';
  return info.slug
    .replace(/[-_+]/g, ' ')
    .split(' ')
    .filter(w => w && !/^(19|20)\d\d$/.test(w) && !/^\d+$/.test(w))
    .join(' ')
    .trim();
}

const dice = (a: Set<string>, b: Set<string>) => {
  if (!a.size || !b.size) return 0;
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  return (2 * shared) / (a.size + b.size);
};

interface NodeInfo {
  id: string;
  url: string;
  slug: string;
  guessSlug: string;
  keyword: Set<string>;
  title: Set<string>;
  parent: Set<string>;
}

function nodeInfo(doc: Doc, n: MapNode): NodeInfo {
  const parent = n.parentId ? doc.nodes[n.parentId] : undefined;
  return {
    id: n.id,
    url: n.url ? normalizeUrl(n.url) : '',
    slug: n.slug,
    guessSlug: nodeSlug(n),
    keyword: matchTokens(n.targetKeyword),
    title: matchTokens(n.title),
    parent: parent ? matchTokens(`${parent.title} ${parent.targetKeyword}`) : new Set(),
  };
}

function score(n: NodeInfo, u: UrlInfo): number {
  if (n.url && n.url === u.key) return 1;
  if (n.slug && n.slug === u.slug) return 0.95;
  let s = Math.max(dice(n.keyword, u.last), dice(n.title, u.last));
  if (n.guessSlug === u.slug) s = Math.max(s, 0.9);
  if (s > 0 && [...n.parent].some(t => u.folders.has(t))) s = Math.min(0.94, s + 0.05);
  return s;
}

export interface SiteMatch {
  nodeId: string;
  url: string;
  score: number;
}

export interface Orphan {
  url: string;
  /** A topic this page also fits, which already has a better-matching page: a possible duplicate. */
  closest?: { nodeId: string; score: number };
}

export interface Coverage {
  matches: SiteMatch[];
  /** Topics with no matching page. */
  gaps: string[];
  /** Pages that fit no topic (or only one that already has a better page). */
  orphans: Orphan[];
  /** Topics whose URL is set but isn't in the sitemap. */
  notInSitemap: string[];
  /** URLs left out as non-content (tags, carts, assets, pagination…). */
  ignored: number;
}

export const MATCH_THRESHOLD = 0.6;

/**
 * Matches pages to topics: every topic gets its best page above the threshold,
 * one page per topic and one topic per page (strongest matches first).
 */
export function matchSite(doc: Doc, urls: string[], threshold = MATCH_THRESHOLD): Coverage {
  const seen = new Set<string>();
  const infos: UrlInfo[] = [];
  for (const raw of urls) {
    if (!isContentUrl(raw)) continue;
    const info = urlInfo(raw);
    if (seen.has(info.key)) continue;
    seen.add(info.key);
    infos.push(info);
  }
  const byToken = new Map<string, number[]>();
  const byKey = new Map<string, number>();
  const bySlug = new Map<string, number[]>();
  infos.forEach((u, i) => {
    byKey.set(u.key, i);
    u.last.forEach(t => byToken.set(t, [...(byToken.get(t) ?? []), i]));
    bySlug.set(u.slug, [...(bySlug.get(u.slug) ?? []), i]);
  });

  const ids = allIds(doc);
  const pairs: { node: number; url: number; score: number }[] = [];
  ids.forEach((id, nodeIndex) => {
    const n = nodeInfo(doc, doc.nodes[id]);
    const candidates = new Set<number>();
    [...n.keyword, ...n.title].forEach(t => byToken.get(t)?.forEach(i => candidates.add(i)));
    if (n.url && byKey.has(n.url)) candidates.add(byKey.get(n.url)!);
    [n.slug, n.guessSlug].forEach(s => s && bySlug.get(s)?.forEach(i => candidates.add(i)));
    for (const i of candidates) {
      const s = score(n, infos[i]);
      if (s >= threshold) pairs.push({ node: nodeIndex, url: i, score: s });
    }
  });
  pairs.sort((a, b) => b.score - a.score || a.node - b.node || a.url - b.url);

  const nodeTaken = new Map<number, number>();
  const urlTaken = new Set<number>();
  const closest = new Map<number, { node: number; score: number }>();
  for (const p of pairs) {
    if (!nodeTaken.has(p.node) && !urlTaken.has(p.url)) {
      nodeTaken.set(p.node, p.url);
      urlTaken.add(p.url);
    } else if (!urlTaken.has(p.url) && !closest.has(p.url)) {
      closest.set(p.url, { node: p.node, score: p.score });
    }
  }
  const matches = [...nodeTaken.entries()].map(([node, url]) => ({
    nodeId: ids[node],
    url: infos[url].url,
    score: Math.round(pairs.find(p => p.node === node && p.url === url)!.score * 100) / 100,
  }));
  const host = siteOrigin(urls);
  return {
    matches,
    gaps: ids.filter((_, i) => !nodeTaken.has(i)),
    orphans: infos
      .map((u, i) => ({ u, i }))
      .filter(({ i }) => !urlTaken.has(i))
      .map(({ u, i }) => {
        const c = closest.get(i);
        return c ? { url: u.url, closest: { nodeId: ids[c.node], score: Math.round(c.score * 100) / 100 } } : { url: u.url };
      }),
    notInSitemap: ids.filter(id => {
      const url = doc.nodes[id].url;
      if (!url || byKey.has(normalizeUrl(url))) return false;
      try {
        return new URL(url).hostname.replace(/^www\./, '') === host;
      } catch {
        return false;
      }
    }),
    ignored: urls.length - infos.length,
  };
}

// ---------------------------------------------------------------------------
// Competitors
// ---------------------------------------------------------------------------

export interface Comparison {
  /** Topics both of you cover (your topic id → their URL). */
  shared: SiteMatch[];
  /** Topics in your map they have no page for. */
  yoursOnly: string[];
  /** Their pages with no topic in your map, grouped by their first folder. */
  theirsOnly: { folder: string; urls: string[] }[];
  pages: number;
}

export function compareCompetitor(doc: Doc, urls: string[]): Comparison {
  const c = matchSite(doc, urls);
  const groups = new Map<string, string[]>();
  for (const o of c.orphans) {
    if (o.closest) continue; // they have two pages on a topic you already cover
    const segments = displayPath(o.url).split('/').filter(Boolean);
    const folder = segments.length > 1 ? `/${segments[0]}/` : '/';
    groups.set(folder, [...(groups.get(folder) ?? []), o.url]);
  }
  return {
    shared: c.matches,
    yoursOnly: c.gaps,
    theirsOnly: [...groups.entries()].map(([folder, list]) => ({ folder, urls: list })).sort((a, b) => b.urls.length - a.urls.length),
    pages: c.matches.length + c.orphans.length,
  };
}

// ---------------------------------------------------------------------------
// Search Console exports
// ---------------------------------------------------------------------------

export interface GscRow {
  key: string;
  stats: SearchStats;
}

export interface GscFile {
  kind: 'pages' | 'queries';
  rows: GscRow[];
}

const PAGE_HEADERS = ['top pages', 'page', 'pages', 'landing page', 'url'];
const QUERY_HEADERS = ['top queries', 'query', 'queries', 'search query'];

/** Reads Search Console's Pages.csv or Queries.csv (Performance → Export → CSV, unzipped). */
export function parseGsc(text: string): GscFile | null {
  const rows = parseCSV(text.replace(/^\uFEFF/, ''));
  if (rows.length < 2) return null;
  const header = rows[0].map(h => h.trim().toLowerCase());
  const first = header[0];
  const kind = PAGE_HEADERS.includes(first) ? 'pages' : QUERY_HEADERS.includes(first) ? 'queries' : null;
  const col = (name: string) => header.indexOf(name);
  const [clicks, impressions, ctr, position] = [col('clicks'), col('impressions'), col('ctr'), col('position')];
  if (!kind || impressions < 0) return null;
  const num = (v: string | undefined) => {
    const n = Number((v ?? '').replace(/[,%\s]/g, ''));
    return Number.isFinite(n) ? n : 0;
  };
  const out: GscRow[] = [];
  for (const r of rows.slice(1)) {
    const key = (r[0] ?? '').trim();
    if (!key) continue;
    const rawCtr = (r[ctr] ?? '').trim();
    let c = num(rawCtr);
    if (rawCtr.endsWith('%') || c > 1) c /= 100;
    out.push({ key, stats: { clicks: num(r[clicks]), impressions: num(r[impressions]), ctr: Math.min(1, Math.max(0, c)), position: num(r[position]) } });
  }
  return { kind, rows: out };
}

export interface GscResult {
  patches: { id: string; fields: Partial<NodeFields> }[];
  matchedPages: number;
  unmatchedPages: GscRow[];
  matchedQueries: number;
  /** Queries no topic targets, most impressions first. */
  unmatchedQueries: GscRow[];
}

const pathKey = (u: string) => {
  try {
    return decode(new URL(u, 'https://x.invalid').pathname).toLowerCase().replace(/\/+$/, '') || '/';
  } catch {
    return u.toLowerCase();
  }
};

/**
 * Attaches page figures by URL (or, for topics without a URL, by planned path)
 * and query figures by target keyword.
 */
export function gscPatches(doc: Doc, files: GscFile[], importedAt: string, opts: { markPublished: boolean }): GscResult {
  const pageRows = files.filter(f => f.kind === 'pages').flatMap(f => f.rows);
  const queryRows = files.filter(f => f.kind === 'queries').flatMap(f => f.rows);
  const byUrl = new Map(pageRows.map(r => [normalizeUrl(r.key), r]));
  const byPath = new Map<string, GscRow | null>();
  for (const r of pageRows) {
    const k = pathKey(r.key);
    byPath.set(k, byPath.has(k) ? null : r); // ambiguous across hosts
  }
  const byQuery = new Map(queryRows.map(r => [normalizeKeyword(r.key), r]));
  const usedPages = new Set<GscRow>();
  const usedQueries = new Set<GscRow>();
  const patches: GscResult['patches'] = [];

  for (const id of allIds(doc)) {
    const n = doc.nodes[id];
    const page = n.url ? (byUrl.get(normalizeUrl(n.url)) ?? byPath.get(pathKey(n.url)) ?? undefined) : (byPath.get(urlPath(doc, id).toLowerCase()) ?? undefined);
    const query = n.targetKeyword ? byQuery.get(normalizeKeyword(n.targetKeyword)) : undefined;
    if (!page && !query) continue;
    const performance: Performance = { ...(n.performance ?? {}), importedAt };
    if (page) {
      performance.page = page.stats;
      usedPages.add(page);
    }
    if (query) {
      performance.query = query.stats;
      usedQueries.add(query);
    }
    const fields: Partial<NodeFields> = { performance };
    if (page && !n.url) fields.url = page.key;
    if (page && opts.markPublished && page.stats.impressions > 0 && n.status !== 'published' && n.status !== 'refresh') fields.status = 'published';
    patches.push({ id, fields });
  }
  return {
    patches,
    matchedPages: usedPages.size,
    unmatchedPages: pageRows.filter(r => !usedPages.has(r)).sort((a, b) => b.stats.impressions - a.stats.impressions),
    matchedQueries: usedQueries.size,
    unmatchedQueries: queryRows.filter(r => !usedQueries.has(r)).sort((a, b) => b.stats.impressions - a.stats.impressions),
  };
}

// ---------------------------------------------------------------------------
// Refresh candidates and progress
// ---------------------------------------------------------------------------

/** Rough average click-through rates for positions 1–10, used only to spot outliers. */
const EXPECTED_CTR = [0, 0.28, 0.15, 0.11, 0.08, 0.07, 0.05, 0.04, 0.03, 0.03, 0.025];
export const MIN_IMPRESSIONS = 100;

export type RefreshReason = 'striking_distance' | 'low_ctr';

export const REFRESH_LABELS: Record<RefreshReason, string> = {
  striking_distance: 'Ranks 5–20: an update could lift it onto page one or into the top spots',
  low_ctr: 'Ranks well but few people click: try a clearer title and meta description',
};

export function refreshReason(n: MapNode): RefreshReason | null {
  const p = n.performance?.page;
  if (!p || p.impressions < MIN_IMPRESSIONS || p.position <= 0) return null;
  if (p.position >= 4.5 && p.position < 20.5) return 'striking_distance';
  const expected = EXPECTED_CTR[Math.min(10, Math.max(1, Math.round(p.position)))];
  return p.position < 4.5 && p.ctr < expected / 2 ? 'low_ctr' : null;
}

export function refreshCandidates(doc: Doc): { id: string; reason: RefreshReason }[] {
  return allIds(doc).flatMap(id => {
    const reason = refreshReason(doc.nodes[id]);
    return reason ? [{ id, reason }] : [];
  });
}

const isLive = (n: MapNode) => n.status === 'published' || n.status === 'refresh';

export interface Progress {
  published: number;
  total: number;
}

/** Published pages (including ones marked for refresh) in a pillar, counting the pillar itself. */
export function pillarProgress(doc: Doc, pillarId: string): Progress {
  let published = 0;
  let total = 0;
  const walk = (id: string) => {
    const n = doc.nodes[id];
    if (!n) return;
    total++;
    if (isLive(n)) published++;
    n.childIds.forEach(walk);
  };
  walk(pillarId);
  return { published, total };
}

export function overallProgress(doc: Doc): Progress {
  return doc.rootIds.reduce((acc, id) => {
    const p = pillarProgress(doc, id);
    return { published: acc.published + p.published, total: acc.total + p.total };
  }, { published: 0, total: 0 });
}

