import LZString from 'lz-string';
import {
  INTENTS,
  INTENT_LABELS,
  IntentType,
  MapNode,
  NodeStatus,
  OutlineItem,
  Priority,
  SECTIONS,
  SECTION_LABELS,
  STATUSES,
  STATUS_LABELS,
  TopicalMapDoc,
  contentTypeForDepth,
  defaultFields,
  outlineFromLegacy,
  parseDoc,
} from './model';
import { docToOutline } from './tree-ops';
import { slugify } from './text';
import { priorityScore, urlPath } from './seo';

// ---------------------------------------------------------------------------
// File names
// ---------------------------------------------------------------------------

export function exportFileName(doc: TopicalMapDoc, ext: string): string {
  const first = doc.rootIds[0] ? doc.nodes[doc.rootIds[0]]?.title : '';
  const name = slugify(doc.name || first || '') || 'map';
  const date = new Date().toISOString().slice(0, 10);
  return `topical-map-${name}-${date}.${ext}`;
}

function walk(doc: TopicalMapDoc, visit: (n: MapNode, depth: number) => void, ids = doc.rootIds, depth = 0) {
  ids.forEach(id => {
    const n = doc.nodes[id];
    if (!n) return;
    visit(n, depth);
    walk(doc, visit, n.childIds, depth + 1);
  });
}

// ---------------------------------------------------------------------------
// JSON (lossless)
// ---------------------------------------------------------------------------

export function exportJSON(doc: TopicalMapDoc): string {
  return JSON.stringify(doc, null, 2);
}

// ---------------------------------------------------------------------------
// CSV
// ---------------------------------------------------------------------------

const CSV_COLUMNS = [
  'id', 'parent_id', 'level', 'type', 'title', 'section', 'intent', 'status', 'priority',
  'target_keyword', 'secondary_keywords', 'questions', 'slug', 'path', 'url', 'volume', 'total_volume', 'kd', 'cpc',
  'data_intent', 'score', 'owner', 'publish_date', 'clicks', 'impressions', 'position', 'notes', 'rationale',
] as const;

const LIST_SEPARATOR = ' | ';

function csvCell(value: string | number | null | undefined): string {
  let s = value === null || value === undefined ? '' : String(value);
  // Stop spreadsheets treating text as a formula.
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",;\n\r\t]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}

export function exportCSV(doc: TopicalMapDoc): string {
  const rows: string[] = [CSV_COLUMNS.join(',')];
  walk(doc, (n, depth) => {
    rows.push(
      [
        n.id, n.parentId ?? '', depth + 1, contentTypeForDepth(depth), n.title, n.section, n.intent, n.status,
        n.priority ?? '', n.targetKeyword, n.secondaryKeywords.join(LIST_SEPARATOR), n.questions.join(LIST_SEPARATOR),
        n.slug, urlPath(doc, n.id), n.url, n.metrics?.volume ?? '', n.metrics?.totalVolume ?? '', n.metrics?.kd ?? '',
        n.metrics?.cpc ?? '', n.metrics?.intent ?? '', priorityScore(n) ?? '', n.owner, n.publishDate,
        n.performance?.page?.clicks ?? '', n.performance?.page?.impressions ?? '', n.performance?.page?.position ?? '', n.notes, n.rationale,
      ]
        .map(csvCell)
        .join(',')
    );
  });
  return '\uFEFF' + rows.join('\r\n') + '\r\n'; // BOM so Excel reads UTF-8
}

/** RFC 4180 parser; handles quotes, escaped quotes, line breaks in cells, and , ; or tab delimiters. */
export function parseCSV(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  const header = src.split(/\r?\n/, 1)[0] ?? '';
  const delimiter = [',', ';', '\t']
    .map(d => [d, header.split(d).length] as const)
    .sort((a, b) => b[1] - a[1])[0][0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && cell === '') quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows.filter(r => r.some(c => c.trim() !== ''));
}

function matchOption<T extends string>(value: string, options: readonly T[], labels: Record<T, string>): T | undefined {
  const v = value.trim().toLowerCase();
  if (!v) return undefined;
  return options.find(o => o === v || labels[o].toLowerCase() === v || (v.length >= 3 && o.startsWith(v)));
}

function parsePriority(value: string): Priority | null | undefined {
  const v = value.trim().toLowerCase();
  if (!v) return undefined;
  if (v === '1' || v === 'high') return 1;
  if (v === '2' || v === 'medium') return 2;
  if (v === '3' || v === 'low') return 3;
  return null;
}

const splitList = (v: string) => v.split(/\s*\|\s*/).map(s => s.trim()).filter(Boolean);
const unguard = (v: string) => v.replace(/^'(?=[=+\-@\t\r])/, '');
const parseNumber = (v: string) => {
  const n = Number(v.replace(/[, ]/g, ''));
  return v.trim() !== '' && Number.isFinite(n) ? n : undefined;
};

export function csvToOutline(rows: string[][]): OutlineItem[] {
  if (rows.length < 2) return [];
  const header = rows[0].map(h => h.trim().toLowerCase().replace(/[\s-]+/g, '_'));
  const col = (...names: string[]) => header.findIndex(h => names.includes(h));
  const c = {
    id: col('id'),
    parent: col('parent_id', 'parent'),
    level: col('level', 'depth', 'type'),
    title: col('title', 'topic', 'page', 'name'),
    keyword: col('target_keyword', 'keyword', 'primary_keyword'),
    section: col('section'),
    intent: col('intent', 'search_intent'),
    status: col('status'),
    priority: col('priority'),
    secondary: col('secondary_keywords', 'secondary'),
    questions: col('questions'),
    slug: col('slug'),
    url: col('url'),
    volume: col('volume', 'search_volume'),
    kd: col('kd', 'difficulty', 'keyword_difficulty'),
    cpc: col('cpc'),
    totalVolume: col('total_volume'),
    dataIntent: col('data_intent'),
    notes: col('notes'),
    rationale: col('rationale', 'why'),
    owner: col('owner', 'author', 'writer', 'assignee'),
    publishDate: col('publish_date', 'publish date', 'date', 'due', 'due_date'),
  };
  const titleCol = c.title >= 0 ? c.title : c.keyword;
  if (titleCol < 0) return [];
  const get = (r: string[], i: number) => (i >= 0 ? unguard(r[i] ?? '').trim() : '');

  const toItem = (r: string[]): OutlineItem | null => {
    const title = get(r, titleCol);
    if (!title) return null;
    const item: OutlineItem = { title, children: [] };
    const keyword = get(r, c.keyword);
    if (keyword) item.targetKeyword = keyword;
    const section = matchOption(get(r, c.section), SECTIONS, SECTION_LABELS);
    if (section) item.section = section;
    const intent = matchOption(get(r, c.intent), INTENTS, INTENT_LABELS);
    if (intent) item.intent = intent;
    const status = matchOption(get(r, c.status), STATUSES, STATUS_LABELS);
    if (status) item.status = status;
    const priority = parsePriority(get(r, c.priority));
    if (priority !== undefined) item.priority = priority;
    if (get(r, c.secondary)) item.secondaryKeywords = splitList(get(r, c.secondary));
    if (get(r, c.questions)) item.questions = splitList(get(r, c.questions));
    if (get(r, c.slug)) item.slug = get(r, c.slug);
    if (get(r, c.url)) item.url = get(r, c.url);
    if (get(r, c.notes)) item.notes = get(r, c.notes);
    if (get(r, c.rationale)) item.rationale = get(r, c.rationale);
    if (get(r, c.owner)) item.owner = get(r, c.owner);
    if (/^\d{4}-\d{2}-\d{2}$/.test(get(r, c.publishDate))) item.publishDate = get(r, c.publishDate);
    const volume = parseNumber(get(r, c.volume));
    const kd = parseNumber(get(r, c.kd));
    const cpc = parseNumber(get(r, c.cpc));
    const totalVolume = parseNumber(get(r, c.totalVolume));
    const dataIntent = matchOption(get(r, c.dataIntent), INTENTS, INTENT_LABELS);
    if (volume !== undefined || kd !== undefined || cpc !== undefined || totalVolume !== undefined || dataIntent) {
      item.metrics = {
        ...(volume !== undefined ? { volume } : {}),
        ...(kd !== undefined ? { kd } : {}),
        ...(cpc !== undefined ? { cpc } : {}),
        ...(totalVolume !== undefined ? { totalVolume } : {}),
        ...(dataIntent ? { intent: dataIntent } : {}),
      };
    }
    return item;
  };

  const body = rows.slice(1);

  // 1. id + parent_id columns: rebuild the exact hierarchy.
  if (c.id >= 0 && c.parent >= 0) {
    const byId = new Map<string, OutlineItem>();
    const order: [string, string][] = [];
    body.forEach(r => {
      const item = toItem(r);
      const id = get(r, c.id);
      if (!item || !id) return;
      byId.set(id, item);
      order.push([id, get(r, c.parent)]);
    });
    const roots: OutlineItem[] = [];
    order.forEach(([id, parent]) => {
      const item = byId.get(id)!;
      const p = parent && parent !== id ? byId.get(parent) : undefined;
      (p ? p.children : roots).push(item);
    });
    return roots;
  }

  // 2. A level column (1/2/3 or pillar/cluster/supporting): rebuild by indentation.
  if (c.level >= 0) {
    const levelOf = (v: string): number => {
      const t = v.trim().toLowerCase();
      if (t.startsWith('pillar')) return 0;
      if (t.startsWith('cluster')) return 1;
      if (t.startsWith('support')) return 2;
      const n = parseInt(t, 10);
      return Number.isFinite(n) ? Math.max(0, n - 1) : 0;
    };
    const roots: OutlineItem[] = [];
    const stack: { depth: number; item: OutlineItem }[] = [];
    body.forEach(r => {
      const item = toItem(r);
      if (!item) return;
      const depth = levelOf(get(r, c.level));
      while (stack.length && stack[stack.length - 1].depth >= depth) stack.pop();
      (stack.length ? stack[stack.length - 1].item.children : roots).push(item);
      stack.push({ depth, item });
    });
    return roots;
  }

  // 3. A flat list.
  return body.map(toItem).filter((i): i is OutlineItem => i !== null);
}

// ---------------------------------------------------------------------------
// Markdown and plain-text outlines
// ---------------------------------------------------------------------------

export function exportMarkdown(doc: TopicalMapDoc): string {
  const lines: string[] = [`# ${doc.name || 'Topical map'}`];
  walk(doc, (n, depth) => {
    if (depth === 0) lines.push('', `## ${n.title}`);
    else if (depth === 1) lines.push('', `### ${n.title}`);
    else lines.push(`- ${n.title}`);
  });
  return lines.join('\n') + '\n';
}

const HEADING = /^(#{1,6})\s+(.*)$/;
const BULLET = /^(?:[-*+•▪◦]|\d+[.)])\s+/;

function cleanTitle(s: string): string {
  return s
    .replace(BULLET, '')
    .replace(/^\[[ xX]\]\s+/, '')
    .replace(/^(\*\*|__)(.*)\1$/, '$2')
    .trim();
}

/**
 * Parses an indented list, Markdown headings and bullets, or numbered lists.
 * A lone "# Title" at the top names the map rather than becoming a topic.
 */
export function parseOutlineText(text: string): { title?: string; items: OutlineItem[] } {
  let lines = text
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(l => l.replace(/\t/g, '    ').replace(/\s+$/, ''))
    .filter(l => l.trim() !== '');

  let title: string | undefined;
  const h1Count = lines.filter(l => /^#\s+/.test(l.trim())).length;
  if (lines.length > 1 && h1Count === 1 && /^#\s+/.test(lines[0].trim())) {
    title = lines[0].trim().replace(/^#\s+/, '').trim();
    lines = lines.slice(1);
  }

  const levels = lines.map(l => l.trim().match(HEADING)?.[1].length).filter((n): n is number => !!n);
  const minHeading = levels.length ? Math.min(...levels) : 0;

  const parsed: { depth: number; title: string }[] = [];
  let headingDepth = -1;
  const indents: number[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    const h = trimmed.match(HEADING);
    if (h) {
      headingDepth = h[1].length - minHeading;
      indents.length = 0;
      parsed.push({ depth: headingDepth, title: cleanTitle(h[2]) });
      continue;
    }
    const indent = line.length - line.trimStart().length;
    while (indents.length && indents[indents.length - 1] >= indent) indents.pop();
    parsed.push({ depth: headingDepth + 1 + indents.length, title: cleanTitle(trimmed) });
    indents.push(indent);
  }

  const items: OutlineItem[] = [];
  const stack: { depth: number; item: OutlineItem }[] = [];
  let prevDepth = -1;
  for (const p of parsed) {
    if (!p.title) continue;
    const depth = Math.max(0, Math.min(p.depth, prevDepth + 1));
    prevDepth = depth;
    const item: OutlineItem = { title: p.title, children: [] };
    while (stack.length && stack[stack.length - 1].depth >= depth) stack.pop();
    (stack.length ? stack[stack.length - 1].item.children : items).push(item);
    stack.push({ depth, item });
  }
  return { title, items };
}

// ---------------------------------------------------------------------------
// OPML (mind-map and outliner apps)
// ---------------------------------------------------------------------------

const xml = (s: string) =>
  s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/\n/g, '&#10;');

export function exportOPML(doc: TopicalMapDoc): string {
  const out: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<opml version="2.0">',
    `  <head><title>${xml(doc.name || 'Topical map')}</title><dateCreated>${new Date(doc.createdAt).toUTCString()}</dateCreated></head>`,
    '  <body>',
  ];
  const emit = (id: string, depth: number) => {
    const n = doc.nodes[id];
    if (!n) return;
    const attrs = [`text="${xml(n.title)}"`, `_intent="${n.intent}"`, `_section="${n.section}"`, `_status="${n.status}"`];
    if (n.targetKeyword) attrs.push(`_keyword="${xml(n.targetKeyword)}"`);
    if (n.slug) attrs.push(`_slug="${xml(n.slug)}"`);
    if (n.url) attrs.push(`_url="${xml(n.url)}"`);
    if (n.notes) attrs.push(`_note="${xml(n.notes)}"`);
    if (n.rationale) attrs.push(`_rationale="${xml(n.rationale)}"`);
    const pad = '    ' + '  '.repeat(depth);
    if (n.childIds.length === 0) out.push(`${pad}<outline ${attrs.join(' ')}/>`);
    else {
      out.push(`${pad}<outline ${attrs.join(' ')}>`);
      n.childIds.forEach(c => emit(c, depth + 1));
      out.push(`${pad}</outline>`);
    }
  };
  doc.rootIds.forEach(id => emit(id, 0));
  out.push('  </body>', '</opml>');
  return out.join('\n') + '\n';
}

export function parseOPML(text: string): { title?: string; items: OutlineItem[] } | null {
  const dom = new DOMParser().parseFromString(text, 'text/xml');
  if (dom.getElementsByTagName('parsererror').length) return null;
  const body = dom.getElementsByTagName('body')[0];
  if (!body) return null;
  const read = (el: Element): OutlineItem[] =>
    Array.from(el.children)
      .filter(c => c.tagName === 'outline')
      .flatMap(c => {
        const title = (c.getAttribute('text') || c.getAttribute('title') || '').trim();
        const children = read(c);
        if (!title) return children;
        const item: OutlineItem = { title, children };
        const intent = INTENTS.find(i => i === c.getAttribute('_intent'));
        if (intent) item.intent = intent;
        const section = SECTIONS.find(s => s === c.getAttribute('_section'));
        if (section) item.section = section;
        const status = STATUSES.find(s => s === c.getAttribute('_status')) as NodeStatus | undefined;
        if (status) item.status = status;
        const kw = c.getAttribute('_keyword');
        if (kw) item.targetKeyword = kw;
        const slug = c.getAttribute('_slug');
        if (slug) item.slug = slug;
        const url = c.getAttribute('_url');
        if (url) item.url = url;
        const note = c.getAttribute('_note');
        if (note) item.notes = note;
        const rationale = c.getAttribute('_rationale');
        if (rationale) item.rationale = rationale;
        return [item];
      });
  const title = dom.getElementsByTagName('title')[0]?.textContent?.trim() || undefined;
  return { title, items: read(body) };
}

// ---------------------------------------------------------------------------
// Import: detect the format and parse
// ---------------------------------------------------------------------------

export type ImportFormat = 'json' | 'csv' | 'opml' | 'outline';

export type ImportResult =
  | { ok: true; format: ImportFormat; title?: string; doc?: TopicalMapDoc; items: OutlineItem[]; count: number }
  | { ok: false; error: string };

export const FORMAT_LABELS: Record<ImportFormat, string> = {
  json: 'JSON',
  csv: 'CSV',
  opml: 'OPML',
  outline: 'outline',
};

function countItems(items: OutlineItem[]): number {
  return items.reduce((sum, i) => sum + 1 + countItems(i.children), 0);
}

function detectFormat(text: string, fileName?: string): ImportFormat {
  const ext = fileName?.toLowerCase().split('.').pop();
  if (ext === 'json') return 'json';
  if (ext === 'csv' || ext === 'tsv') return 'csv';
  if (ext === 'opml' || ext === 'xml') return 'opml';
  if (ext === 'md' || ext === 'markdown' || ext === 'txt') return 'outline';
  const t = text.trimStart();
  if (t.startsWith('{') || t.startsWith('[')) return 'json';
  if (t.startsWith('<')) return 'opml';
  const header = t.split(/\r?\n/, 1)[0].toLowerCase();
  if (/[,;\t]/.test(header) && /\b(title|topic|keyword|level|parent_id)\b/.test(header)) return 'csv';
  return 'outline';
}

export function parseImport(text: string, fileName?: string): ImportResult {
  if (!text.trim()) return { ok: false, error: 'There is nothing to import yet.' };
  const format = detectFormat(text, fileName);
  const done = (items: OutlineItem[], extra: { title?: string; doc?: TopicalMapDoc } = {}): ImportResult => {
    const count = countItems(items);
    if (count === 0) return { ok: false, error: `No topics found in this ${FORMAT_LABELS[format]}.` };
    return { ok: true, format, items, count, ...extra };
  };

  if (format === 'json') {
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return { ok: false, error: 'This JSON could not be read. Check that the file is complete.' };
    }
    const record = data && typeof data === 'object' ? (data as Record<string, unknown>) : {};
    if (record.schemaVersion === 2) {
      const parsed = parseDoc(data);
      if (!parsed.ok) return parsed;
      return done(docToOutline(parsed.doc), { doc: parsed.doc, title: parsed.doc.name || undefined });
    }
    // Phase 0 storage ({ version: 1, nodes }) or a bare nested array.
    const legacy = outlineFromLegacy(Array.isArray(data) ? data : record.nodes);
    return done(legacy);
  }
  if (format === 'csv') return done(csvToOutline(parseCSV(text)));
  if (format === 'opml') {
    const parsed = parseOPML(text);
    if (!parsed) return { ok: false, error: 'This OPML file could not be read.' };
    return done(parsed.items, { title: parsed.title });
  }
  const parsed = parseOutlineText(text);
  return done(parsed.items, { title: parsed.title });
}

// ---------------------------------------------------------------------------
// Share links: the whole map, compressed into the URL hash
// ---------------------------------------------------------------------------

/** Drops default values so links stay short; parseDoc restores them. */
function compactDoc(doc: TopicalMapDoc): unknown {
  const defaults = defaultFields();
  const nodes = Object.fromEntries(
    Object.values(doc.nodes).map(n => {
      const c: Record<string, unknown> = { id: n.id, title: n.title };
      if (n.childIds.length) c.childIds = n.childIds;
      (['section', 'intent', 'status', 'priority', 'targetKeyword', 'slug', 'url', 'notes', 'rationale', 'owner', 'publishDate'] as const).forEach(k => {
        if (n[k] !== defaults[k]) c[k] = n[k];
      });
      if (n.secondaryKeywords.length) c.secondaryKeywords = n.secondaryKeywords;
      if (n.questions.length) c.questions = n.questions;
      if (n.metrics) c.metrics = n.metrics;
      return [n.id, c];
    })
  );
  const { createdAt: _c, updatedAt: _u, ...rest } = doc;
  return { ...rest, nodes };
}

export function encodeShareHash(doc: TopicalMapDoc): string {
  return `map=${LZString.compressToEncodedURIComponent(JSON.stringify(compactDoc(doc)))}`;
}

export function decodeShareHash(hash: string): TopicalMapDoc | null {
  const match = hash.replace(/^#/, '').match(/(?:^|&)map=([^&]+)/);
  if (!match) return null;
  try {
    const json = LZString.decompressFromEncodedURIComponent(match[1]);
    if (!json) return null;
    const parsed = parseDoc(JSON.parse(json));
    return parsed.ok ? parsed.doc : null;
  } catch {
    return null;
  }
}

export const LONG_LINK_CHARS = 8000;

// ---------------------------------------------------------------------------
// Keyword lists (Ahrefs, Semrush, Search Console exports, or one per line)
// ---------------------------------------------------------------------------

export interface ParsedKeyword {
  keyword: string;
  volume?: number;
  kd?: number;
  cpc?: number;
  intent?: IntentType;
}

export interface KeywordList {
  rows: ParsedKeyword[];
  /** Search Console exports have impressions, not volume; they're used in its place. */
  volumeFrom: 'volume' | 'impressions' | null;
  truncated: boolean;
}

const KEYWORD_HEADERS = ['keyword', 'keywords', 'query', 'queries', 'top queries', 'search term', 'search query', 'keyword phrase'];
export const MAX_IMPORT_KEYWORDS = 1000;

export function parseKeywordList(text: string): KeywordList {
  const clean = text.replace(/^\uFEFF/, '').trim();
  const firstLine = clean.split(/\r?\n/, 1)[0] ?? '';
  const headerish = firstLine
    .toLowerCase()
    .split(/[,;\t]/)
    .map(h => h.replace(/"/g, '').trim());
  const out = new Map<string, ParsedKeyword>();
  let volumeFrom: KeywordList['volumeFrom'] = null;

  const add = (row: ParsedKeyword) => {
    const k = row.keyword.toLowerCase().replace(/\s+/g, ' ').trim();
    if (k.length < 2 || k.length > 200) return;
    const existing = out.get(k);
    if (!existing || (row.volume ?? -1) > (existing.volume ?? -1)) out.set(k, { ...row, keyword: k });
  };

  if (/[,;\t]/.test(firstLine) && headerish.some(h => KEYWORD_HEADERS.includes(h))) {
    const rows = parseCSV(clean);
    const header = rows[0].map(h => h.trim().toLowerCase());
    const col = (...names: string[]) => header.findIndex(h => names.includes(h));
    const kw = col(...KEYWORD_HEADERS);
    let vol = col('volume', 'search volume', 'avg. monthly searches', 'monthly searches', 'sv', 'global volume');
    if (vol >= 0) volumeFrom = 'volume';
    else {
      vol = col('impressions');
      if (vol >= 0) volumeFrom = 'impressions';
    }
    const kd = col('kd', 'keyword difficulty', 'difficulty', 'kd %', 'kd%');
    const cpc = col('cpc', 'cpc (usd)', 'cpc (gbp)', 'cpc (eur)', 'cost per click');
    const intent = col('intent', 'intents', 'search intent');
    const num = (r: string[], i: number) => {
      if (i < 0) return undefined;
      const n = Number((r[i] ?? '').replace(/[,£$€\s%]/g, ''));
      return (r[i] ?? '').trim() !== '' && Number.isFinite(n) && n >= 0 ? n : undefined;
    };
    for (const r of rows.slice(1)) {
      const keyword = (r[kw] ?? '').trim();
      if (!keyword) continue;
      const intentText = intent >= 0 ? (r[intent] ?? '').toLowerCase() : '';
      add({
        keyword,
        volume: num(r, vol),
        kd: (() => {
          const v = num(r, kd);
          return v !== undefined && v <= 100 ? v : undefined;
        })(),
        cpc: num(r, cpc),
        // Tools list the main intent first ("Commercial, Informational").
        intent: INTENTS.filter(i => intentText.includes(i)).sort((a, b) => intentText.indexOf(a) - intentText.indexOf(b))[0],
      });
    }
  } else {
    for (const line of clean.split(/\r?\n/)) {
      const keyword = line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').trim();
      if (keyword) add({ keyword });
    }
  }
  const all = [...out.values()];
  return { rows: all.slice(0, MAX_IMPORT_KEYWORDS), volumeFrom, truncated: all.length > MAX_IMPORT_KEYWORDS };
}
