/** Validates requests from the browser and cleans what the model returns. */
import * as z from 'zod/mini';
import { BUSINESS_TYPES } from './prompts';

const INTENTS = ['informational', 'navigational', 'commercial', 'transactional'] as const;
const SECTIONS = ['core', 'outer'] as const;

const text = (max: number) => z.string().check(z.maxLength(max));
const required = (max: number) => z.string().check(z.minLength(1), z.maxLength(max));
const titles = (max: number) => z.array(text(160)).check(z.maxLength(max));

const locale = z.object({
  country: z.string().check(z.regex(/^[A-Za-z]{2}$/)),
  language: z.string().check(z.regex(/^[A-Za-z]{2,3}$/)),
});

const site = {
  businessType: z.enum(BUSINESS_TYPES),
  sourceContext: text(600),
  audience: z.optional(text(200)),
  location: z.optional(text(100)),
  locale,
  turnstileToken: z.optional(text(4096)),
};

export const planInput = z.object({
  ...site,
  seed: required(120),
  size: z.enum(['small', 'medium', 'large']),
  existingPillars: titles(60),
});
export type PlanInput = z.infer<typeof planInput>;

const keyed = z.object({ key: z.string().check(z.regex(/^c\d{1,2}$/)), title: required(160), targetKeyword: text(160) });

export const expandInput = z.object({
  ...site,
  mode: z.enum(['fill', 'more']),
  session: z.optional(text(2048)),
  centralEntity: required(160),
  existingTitles: titles(500),
  size: z.enum(['small', 'medium', 'large']),
  pillar: z.optional(z.object({ title: required(160), targetKeyword: text(160) })),
  clusters: z.optional(z.array(keyed).check(z.minLength(1), z.maxLength(10))),
  target: z.optional(
    z.object({
      title: required(160),
      targetKeyword: text(160),
      depth: z.union([z.literal(0), z.literal(1)]),
      path: titles(2),
      existingChildren: titles(60),
    })
  ),
  count: z.optional(z.number().check(z.gte(1), z.lte(8))),
});
export type ExpandInput = z.infer<typeof expandInput>;

// ---------------------------------------------------------------------------
// Model output → outline items (the browser's import shape)
// ---------------------------------------------------------------------------

export interface OutlineItem {
  title: string;
  targetKeyword?: string;
  intent?: (typeof INTENTS)[number];
  section?: (typeof SECTIONS)[number];
  questions?: string[];
  rationale?: string;
  children: OutlineItem[];
}

type Raw = Record<string, unknown>;

const clean = (v: unknown, max: number) =>
  String(v ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);

/** Enum values can come back with different capitalisation, so match case-insensitively. */
function pick<T extends string>(v: unknown, options: readonly T[], fallback: T): T {
  const s = clean(v, 40).toLowerCase();
  return options.find(o => o === s) ?? fallback;
}

const cleanList = (v: unknown, max: number) =>
  (Array.isArray(v) ? v : [])
    .map(q => clean(q, 200))
    .filter(Boolean)
    .slice(0, max);

const titleKey = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Drops items with empty or repeated titles (within the list and against `seen`),
 * then applies per-level limits: limits[0] for this level, limits[1] for children.
 * Removing duplicates before counting means a duplicate never costs a slot.
 */
export function dedupe(items: OutlineItem[], seen: Set<string>, limits: number[] = []): OutlineItem[] {
  const [limit = Infinity, ...rest] = limits;
  const out: OutlineItem[] = [];
  for (const item of items) {
    if (out.length >= limit) break;
    const k = titleKey(item.title);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    item.children = dedupe(item.children, seen, rest);
    out.push(item);
  }
  return out;
}

const SANITY_CAP = 20;

export function seenFrom(titles: string[]): Set<string> {
  return new Set(titles.map(titleKey));
}

/** First present value among alternative key names; JSON mode doesn't enforce key names. */
const field = (r: Raw, ...names: string[]) => names.map(n => r[n]).find(v => v !== undefined && v !== null);

function topic(raw: Raw): OutlineItem | null {
  const title = clean(field(raw, 'title', 'name', 'topic'), 120);
  if (!title) return null;
  return {
    title,
    targetKeyword: clean(field(raw, 'target_keyword', 'targetKeyword', 'keyword', 'primary_keyword'), 120)
      .toLowerCase()
      .replace(/["“”]/g, ''),
    intent: pick(field(raw, 'intent', 'search_intent', 'searchIntent'), INTENTS, 'informational'),
    section: pick(field(raw, 'section'), SECTIONS, 'outer'),
    questions: cleanList(field(raw, 'questions'), 5),
    children: [],
  };
}

const CHILD_KEYS = ['supporting', 'supporting_articles', 'supportingArticles', 'articles', 'children'];

/**
 * Finds the array a response should contain, wherever the model put it:
 * under the expected key at any depth, or the response itself if it is an array.
 */
export function findArray(value: unknown, keys: string[], depth = 0): unknown[] | null {
  if (Array.isArray(value)) return value;
  if (!value || typeof value !== 'object' || depth > 3) return null;
  const r = value as Raw;
  for (const k of keys) if (Array.isArray(r[k])) return r[k] as unknown[];
  for (const v of Object.values(r)) {
    const found = v && typeof v === 'object' ? findArray(v, keys, depth + 1) : null;
    if (found) return found;
  }
  return null;
}

/** Top-level string fields, tolerating camelCase. */
export function stringField(value: unknown, ...names: string[]): string {
  if (!value || typeof value !== 'object') return '';
  const v = field(value as Raw, ...names);
  return typeof v === 'string' ? v : '';
}

export function supportingItem(raw: unknown): OutlineItem | null {
  return raw && typeof raw === 'object' ? topic(raw as Raw) : null;
}

export function clusterItem(raw: unknown): OutlineItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Raw;
  const item = topic(r);
  if (!item) return null;
  item.rationale = clean(field(r, 'rationale', 'reason', 'why'), 240);
  const kids = field(r, ...CHILD_KEYS);
  item.children = (Array.isArray(kids) ? kids : [])
    .map(supportingItem)
    .filter((i): i is OutlineItem => i !== null)
    .slice(0, SANITY_CAP);
  return item;
}

const ATTRIBUTE_LABEL = { root: 'Root', rare: 'Rare', unique: 'Unique' } as const;

export function pillarItem(raw: unknown): OutlineItem | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Raw;
  const item = topic(r);
  if (!item) return null;
  const kind = ATTRIBUTE_LABEL[pick(field(r, 'attribute_type', 'attributeType'), ['root', 'rare', 'unique'] as const, 'root')];
  const attribute = clean(field(r, 'attribute'), 80);
  const why = clean(field(r, 'rationale', 'reason', 'why'), 240);
  item.rationale = [attribute ? `${kind} attribute: ${attribute}.` : '', why].filter(Boolean).join(' ');
  // Pillars are planned on their own; clusters come from a separate request per pillar.
  item.children = [];
  return item;
}

// ---------------------------------------------------------------------------
// Keyword data, SERPs and briefs
// ---------------------------------------------------------------------------

const auth = { session: z.optional(text(2048)), turnstileToken: z.optional(text(4096)) };

export const metricsInput = z.object({ ...auth, locale, keywords: z.array(text(200)).check(z.minLength(1), z.maxLength(300)) });
export type MetricsInput = z.infer<typeof metricsInput>;

export const sitemapInput = z.object({ ...auth, site: text(500).check(z.minLength(3)) });
export type SitemapInput = z.infer<typeof sitemapInput>;

export const serpInput = z.object({ ...auth, locale, keywords: z.array(text(200)).check(z.minLength(1), z.maxLength(20)) });
export type SerpInput = z.infer<typeof serpInput>;

export const briefInput = z.object({
  ...site,
  ...auth,
  centralEntity: text(160),
  fresh: z.optional(z.boolean()),
  page: z.object({
    title: required(160),
    targetKeyword: text(160),
    secondaryKeywords: titles(30),
    questions: titles(15),
    intent: z.enum(INTENTS),
    section: z.enum(SECTIONS),
    level: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    path: titles(3),
    children: titles(60),
    siblings: titles(60),
  }),
});
export type BriefInput = z.infer<typeof briefInput>;

/** Lowercase, single-spaced: the form keyword data and caches are keyed by. */
export function normalizeKeyword(k: string): string {
  return k.toLowerCase().replace(/\s+/g, ' ').trim();
}

export interface CleanBrief {
  summary: string;
  titleIdeas: string[];
  metaDescription: string;
  outline: { heading: string; level: 2 | 3; notes: string }[];
  questions: string[];
  entities: string[];
}

export function cleanBrief(raw: unknown): CleanBrief | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Raw;
  const outlineRaw = field(r, 'outline', 'headings', 'sections');
  const outline = (Array.isArray(outlineRaw) ? outlineRaw : [])
    .map(o => {
      if (!o || typeof o !== 'object') return null;
      const h = o as Raw;
      const heading = clean(field(h, 'heading', 'title', 'h'), 160);
      if (!heading) return null;
      const level: 2 | 3 = Number(field(h, 'level')) === 3 ? 3 : 2;
      return { heading, level, notes: clean(field(h, 'notes', 'note', 'guidance'), 300) };
    })
    .filter((o): o is { heading: string; level: 2 | 3; notes: string } => o !== null)
    .slice(0, 20);
  const brief: CleanBrief = {
    summary: clean(field(r, 'summary', 'angle'), 800),
    titleIdeas: cleanList(field(r, 'title_ideas', 'titleIdeas', 'titles'), 3).map(t => t.slice(0, 90)),
    metaDescription: clean(field(r, 'meta_description', 'metaDescription'), 200),
    outline,
    questions: cleanList(field(r, 'questions'), 10),
    entities: cleanList(field(r, 'entities'), 20).map(e => e.slice(0, 80)),
  };
  return brief.outline.length || brief.summary ? brief : null;
}
