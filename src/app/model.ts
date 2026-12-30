// zod/mini: same validation, about a fifteenth of the bundle size of the full zod import.
import * as z from 'zod/mini';

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/** Pillar (depth 0) → cluster (depth 1) → supporting (depth 2). Nothing nests deeper. */
export const MAX_DEPTH = 2;

export const INTENTS = ['informational', 'navigational', 'commercial', 'transactional'] as const;
export type IntentType = (typeof INTENTS)[number];

export const SECTIONS = ['core', 'outer'] as const;
export type Section = (typeof SECTIONS)[number];

export const STATUSES = ['idea', 'planned', 'briefed', 'writing', 'published', 'refresh'] as const;
export type NodeStatus = (typeof STATUSES)[number];

export const PRIORITIES = [1, 2, 3] as const;
export type Priority = (typeof PRIORITIES)[number];

export type ContentType = 'pillar' | 'cluster' | 'supporting';

export const BUSINESS_TYPES = ['local', 'saas', 'ecommerce', 'affiliate', 'publisher', 'other'] as const;
export type BusinessType = (typeof BUSINESS_TYPES)[number];

export const BUSINESS_LABELS: Record<BusinessType, string> = {
  local: 'Local service business',
  saas: 'Software or SaaS company',
  ecommerce: 'Online shop',
  affiliate: 'Affiliate or review site',
  publisher: 'Publisher or blog',
  other: 'Something else',
};

export const MAP_SIZES = ['small', 'medium', 'large'] as const;
export type MapSize = (typeof MAP_SIZES)[number];

/** Clusters per pillar for each map size (must match the server's SIZES). */
export const CLUSTERS_PER_PILLAR: Record<MapSize, number> = { small: 3, medium: 4, large: 5 };

export const MAP_SIZE_LABELS: Record<MapSize, string> = {
  small: 'Small, about 30 topics',
  medium: 'Medium, about 80 topics',
  large: 'Large, about 190 topics',
};

const TYPES_BY_DEPTH: ContentType[] = ['pillar', 'cluster', 'supporting'];

/** A node's type follows its position in the tree, so the hierarchy can't be broken. */
export function contentTypeForDepth(depth: number): ContentType {
  return TYPES_BY_DEPTH[Math.min(Math.max(depth, 0), MAX_DEPTH)];
}

export const CONTENT_TYPE_LABELS: Record<ContentType, string> = {
  pillar: 'Pillar',
  cluster: 'Cluster',
  supporting: 'Supporting',
};

export const INTENT_LABELS: Record<IntentType, string> = {
  informational: 'Informational',
  navigational: 'Navigational',
  commercial: 'Commercial',
  transactional: 'Transactional',
};

export const INTENT_SHORT: Record<IntentType, string> = {
  informational: 'Info',
  navigational: 'Nav',
  commercial: 'Comm',
  transactional: 'Trans',
};

export const SECTION_LABELS: Record<Section, string> = { core: 'Core', outer: 'Outer' };

export const STATUS_LABELS: Record<NodeStatus, string> = {
  idea: 'Idea',
  planned: 'Planned',
  briefed: 'Briefed',
  writing: 'Writing',
  published: 'Published',
  refresh: 'Needs refresh',
};

export const PRIORITY_LABELS: Record<Priority, string> = { 1: 'High', 2: 'Medium', 3: 'Low' };

// Explicit colours (not theme classes) so exported SVG and PNG files keep them.
export const INTENT_COLORS: Record<IntentType, string> = {
  informational: '#3d6db5',
  navigational: '#a87b14',
  commercial: '#2e8b63',
  transactional: '#f0561d',
};

export const STATUS_COLORS: Record<NodeStatus, string> = {
  idea: '#8c8c8c',
  planned: '#7f6bb8',
  briefed: '#3d6db5',
  writing: '#a87b14',
  published: '#2e8b63',
  refresh: '#f0561d',
};

export const SECTION_COLORS: Record<Section, string> = { core: '#f0561d', outer: '#3d6db5' };

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface Metrics {
  volume?: number;
  kd?: number;
  cpc?: number;
  fetchedAt?: string;
  /** Search intent according to the keyword data provider. */
  intent?: IntentType;
  /** Combined volume of the page's keywords, set when a keyword cluster is imported. */
  totalVolume?: number;
  source?: 'dataforseo' | 'import' | 'manual';
}

/** Search Console figures for a page (by URL) or a query (by target keyword). */
export interface SearchStats {
  clicks: number;
  impressions: number;
  /** 0–1 */
  ctr: number;
  position: number;
}

export interface Performance {
  page?: SearchStats;
  query?: SearchStats;
  importedAt: string;
}

export interface BriefSection {
  heading: string;
  level: 2 | 3;
  notes: string;
}

export interface ContentBrief {
  generatedAt: string;
  summary: string;
  titleIdeas: string[];
  metaDescription: string;
  outline: BriefSection[];
  questions: string[];
  entities: string[];
  /** Pages ranking for the target keyword when the brief was written. */
  competitors: { title: string; url: string }[];
  serpFeatures: string[];
}

export const URL_STRUCTURES = ['nested', 'pillar', 'flat'] as const;
export type UrlStructure = (typeof URL_STRUCTURES)[number];

export const URL_STRUCTURE_LABELS: Record<UrlStructure, string> = {
  nested: 'Nested: /pillar/cluster/article',
  pillar: 'By pillar: /pillar/article',
  flat: 'Flat: /article',
};

export const LINK_KINDS = ['up', 'down', 'sibling', 'bridge', 'manual'] as const;
export type LinkKind = (typeof LINK_KINDS)[number];

export const LINK_KIND_LABELS: Record<LinkKind, string> = {
  up: 'To parent',
  down: 'To child',
  sibling: 'To sibling',
  bridge: 'Outer to core',
  manual: 'Added by hand',
};

/** Everything a person can edit on a topic. */
export interface NodeFields {
  title: string;
  section: Section;
  intent: IntentType;
  targetKeyword: string;
  secondaryKeywords: string[];
  questions: string[];
  slug: string;
  url: string;
  status: NodeStatus;
  priority: Priority | null;
  metrics?: Metrics;
  notes: string;
  /** Why the topic belongs in the map (written by AI generation, editable). */
  rationale: string;
  brief?: ContentBrief;
  /** Who's writing or responsible for the page. */
  owner: string;
  /** Planned or actual publish date, YYYY-MM-DD. */
  publishDate: string;
  performance?: Performance;
}

export interface MapNode extends NodeFields {
  id: string;
  parentId: string | null;
  childIds: string[];
}

export interface InternalLink {
  from: string;
  to: string;
  anchor?: string;
  kind: LinkKind;
}

export interface Locale {
  country: string;
  language: string;
}

export interface TopicalMapDoc {
  schemaVersion: 2;
  id: string;
  name: string;
  centralEntity: string;
  sourceContext: string;
  businessType: BusinessType;
  audience: string;
  location: string;
  urlStructure: UrlStructure;
  locale: Locale;
  rootIds: string[];
  nodes: Record<string, MapNode>;
  links: InternalLink[];
  createdAt: string;
  updatedAt: string;
}

/** A nested, ID-free tree used for templates, paste, imports and exports. */
export interface OutlineItem extends Partial<Omit<NodeFields, 'title'>> {
  title: string;
  children: OutlineItem[];
}

// ---------------------------------------------------------------------------
// Construction
// ---------------------------------------------------------------------------

export function createId(): string {
  // randomUUID needs a secure context (https or localhost); fall back elsewhere.
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
}

export function defaultLocale(): Locale {
  const tag = typeof navigator !== 'undefined' && navigator.language ? navigator.language : 'en-US';
  const [language, region] = tag.split('-');
  return { language: (language || 'en').toLowerCase(), country: (region || 'US').toUpperCase() };
}

export function defaultFields(): NodeFields {
  return {
    title: 'Untitled topic',
    section: 'outer',
    intent: 'informational',
    targetKeyword: '',
    secondaryKeywords: [],
    questions: [],
    slug: '',
    url: '',
    status: 'idea',
    priority: null,
    notes: '',
    rationale: '',
    owner: '',
    publishDate: '',
  };
}

export function createDoc(): TopicalMapDoc {
  const now = new Date().toISOString();
  return {
    schemaVersion: 2,
    id: createId(),
    name: '',
    centralEntity: '',
    sourceContext: '',
    businessType: 'other',
    audience: '',
    location: '',
    urlStructure: 'nested',
    locale: defaultLocale(),
    rootIds: [],
    nodes: {},
    links: [],
    createdAt: now,
    updatedAt: now,
  };
}

// ---------------------------------------------------------------------------
// Validation and repair
// ---------------------------------------------------------------------------

const now = () => new Date().toISOString();

const optionalCatch = <T extends z.ZodMiniType>(schema: T) => z.catch(z.optional(schema), undefined);

const metricsSchema = z.object({
  volume: optionalCatch(z.number().check(z.gte(0))),
  kd: optionalCatch(z.number().check(z.gte(0), z.lte(100))),
  cpc: optionalCatch(z.number().check(z.gte(0))),
  fetchedAt: optionalCatch(z.string()),
  intent: optionalCatch(z.enum(INTENTS)),
  totalVolume: optionalCatch(z.number().check(z.gte(0))),
  source: optionalCatch(z.enum(['dataforseo', 'import', 'manual'])),
});

const stringList = z.catch(z.array(z.string()), () => []);

const briefSchema = z.object({
  generatedAt: z.catch(z.string(), () => new Date().toISOString()),
  summary: z.catch(z.string(), ''),
  titleIdeas: stringList,
  metaDescription: z.catch(z.string(), ''),
  outline: z.catch(
    z.array(z.object({ heading: z.string(), level: z.catch(z.union([z.literal(2), z.literal(3)]), 2), notes: z.catch(z.string(), '') })),
    () => []
  ),
  questions: stringList,
  entities: stringList,
  competitors: z.catch(z.array(z.object({ title: z.catch(z.string(), ''), url: z.string() })), () => []),
  serpFeatures: stringList,
});

const statsSchema = z.object({
  clicks: z.catch(z.number().check(z.gte(0)), 0),
  impressions: z.catch(z.number().check(z.gte(0)), 0),
  ctr: z.catch(z.number().check(z.gte(0), z.lte(1)), 0),
  position: z.catch(z.number().check(z.gte(0)), 0),
});

const performanceSchema = z.object({
  page: optionalCatch(statsSchema),
  query: optionalCatch(statsSchema),
  importedAt: z.catch(z.string(), () => new Date().toISOString()),
});

// Lenient: a bad or missing field falls back to its default instead of failing the node.
const nodeSchema = z.object({
  id: z.string().check(z.minLength(1)),
  parentId: z.catch(z.nullable(z.string()), null),
  childIds: z.catch(z.array(z.string()), () => []),
  title: z.string(),
  section: z.catch(z.enum(SECTIONS), 'outer'),
  intent: z.catch(z.enum(INTENTS), 'informational'),
  targetKeyword: z.catch(z.string(), ''),
  secondaryKeywords: z.catch(z.array(z.string()), () => []),
  questions: z.catch(z.array(z.string()), () => []),
  slug: z.catch(z.string(), ''),
  url: z.catch(z.string(), ''),
  status: z.catch(z.enum(STATUSES), 'idea'),
  priority: z.catch(z.nullable(z.union([z.literal(1), z.literal(2), z.literal(3)])), null),
  metrics: z.catch(z.optional(metricsSchema), undefined),
  notes: z.catch(z.string(), ''),
  rationale: z.catch(z.string(), ''),
  brief: z.catch(z.optional(briefSchema), undefined),
  owner: z.catch(z.string(), ''),
  publishDate: z.catch(z.string().check(z.regex(/^(\d{4}-\d{2}-\d{2})?$/)), ''),
  performance: z.catch(z.optional(performanceSchema), undefined),
});

const docSchema = z.object({
  schemaVersion: z.literal(2),
  id: z.catch(z.string().check(z.minLength(1)), () => createId()),
  name: z.catch(z.string(), ''),
  centralEntity: z.catch(z.string(), ''),
  sourceContext: z.catch(z.string(), ''),
  businessType: z.catch(z.enum(BUSINESS_TYPES), 'other'),
  audience: z.catch(z.string(), ''),
  location: z.catch(z.string(), ''),
  urlStructure: z.catch(z.enum(URL_STRUCTURES), 'nested'),
  locale: z.catch(
    z.object({ country: z.string().check(z.minLength(1)), language: z.string().check(z.minLength(1)) }),
    () => defaultLocale()
  ),
  rootIds: z.catch(z.array(z.string()), () => []),
  nodes: z.catch(z.record(z.string(), z.unknown()), () => ({})),
  links: z.catch(
    z.array(z.object({ from: z.string(), to: z.string(), anchor: z.catch(z.optional(z.string()), undefined), kind: z.catch(z.enum(LINK_KINDS), 'manual') })),
    () => []
  ),
  createdAt: z.catch(z.string(), now),
  updatedAt: z.catch(z.string(), now),
});

export type ParseResult = { ok: true; doc: TopicalMapDoc } | { ok: false; error: string };

/** Validates untrusted data (storage, imports, share links) and repairs its structure. */
export function parseDoc(input: unknown): ParseResult {
  const parsed = docSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: 'This is not a topical map file (schema version 2).' };
  const nodes: Record<string, MapNode> = {};
  for (const [key, raw] of Object.entries(parsed.data.nodes)) {
    const withId = raw && typeof raw === 'object' && !('id' in raw) ? { ...raw, id: key } : raw;
    const node = nodeSchema.safeParse(withId);
    if (node.success) nodes[node.data.id] = node.data;
  }
  return { ok: true, doc: repairDoc({ ...parsed.data, nodes }) };
}

/**
 * Rebuilds parent and child links from the root down. Over-deep nodes are lifted
 * to supporting level, cycles are broken, and unreachable nodes become pillars,
 * so nothing a person wrote is silently dropped.
 */
export function repairDoc(input: TopicalMapDoc): TopicalMapDoc {
  const src = input.nodes;
  const nodes: Record<string, MapNode> = {};
  const visited = new Set<string>();

  const place = (id: string, parentId: string | null, depth: number): string[] => {
    const node = src[id];
    if (!node || visited.has(id)) return [];
    visited.add(id);
    const atLeaf = depth >= MAX_DEPTH;
    const kids = node.childIds.flatMap(cid => place(cid, atLeaf ? parentId : id, atLeaf ? depth : depth + 1));
    nodes[id] = { ...node, id, parentId, childIds: atLeaf ? [] : kids };
    return atLeaf ? [id, ...kids] : [id];
  };

  const rootIds = input.rootIds.flatMap(id => place(id, null, 0));

  for (const id of Object.keys(src)) {
    if (visited.has(id)) continue;
    // Climb to the highest unplaced ancestor so orphaned branches stay together.
    let top = id;
    const seen = new Set([id]);
    for (;;) {
      const p = src[top]?.parentId;
      if (!p || !src[p] || visited.has(p) || seen.has(p)) break;
      seen.add(p);
      top = p;
    }
    rootIds.push(...place(top, null, 0));
    if (!visited.has(id)) rootIds.push(...place(id, null, 0));
  }

  const links = input.links.filter(l => nodes[l.from] && nodes[l.to]);
  return { ...input, rootIds, nodes, links };
}

// ---------------------------------------------------------------------------
// Legacy (Phase 0) data
// ---------------------------------------------------------------------------

/** Converts the Phase 0 nested format ({ id, title, intent, children }) to outline items. */
export function outlineFromLegacy(input: unknown): OutlineItem[] {
  if (!Array.isArray(input)) return [];
  return input.flatMap((raw): OutlineItem[] => {
    if (!raw || typeof raw !== 'object') return [];
    const r = raw as Record<string, unknown>;
    if (typeof r.title !== 'string') return [];
    const intent = INTENTS.find(i => i === r.intent);
    return [{ title: r.title, ...(intent ? { intent } : {}), children: outlineFromLegacy(r.children) }];
  });
}
