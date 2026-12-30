import {
  IntentType,
  MapNode,
  MAX_DEPTH,
  NodeFields,
  NodeStatus,
  OutlineItem,
  Section,
  TopicalMapDoc,
  contentTypeForDepth,
  createDoc,
  createId,
  defaultFields,
} from './model';
import { keywordFromPillarTitle, normalizeTitle } from './text';
import { templateClusterTitles } from './templates';

// Every function here is pure: it returns a new doc (or null when nothing changes),
// which keeps undo history clean and lets rows re-render only when their node changes.

type Doc = TopicalMapDoc;

const stamp = (doc: Doc): Doc => ({ ...doc, updatedAt: new Date().toISOString() });
const clamp = (n: number, min: number, max: number) => Math.min(Math.max(n, min), max);

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

export function siblingIds(doc: Doc, parentId: string | null): string[] {
  return parentId ? doc.nodes[parentId]?.childIds ?? [] : doc.rootIds;
}

export function getDepth(doc: Doc, id: string): number {
  let depth = 0;
  let p = doc.nodes[id]?.parentId ?? null;
  while (p && depth <= MAX_DEPTH + 1) {
    depth++;
    p = doc.nodes[p]?.parentId ?? null;
  }
  return depth;
}

export function subtreeHeight(doc: Doc, id: string): number {
  const n = doc.nodes[id];
  if (!n || n.childIds.length === 0) return 0;
  return 1 + Math.max(...n.childIds.map(c => subtreeHeight(doc, c)));
}

export function collectSubtree(doc: Doc, id: string): string[] {
  const n = doc.nodes[id];
  if (!n) return [];
  return [id, ...n.childIds.flatMap(c => collectSubtree(doc, c))];
}

export function isDescendant(doc: Doc, ancestorId: string, id: string): boolean {
  let p = doc.nodes[id]?.parentId ?? null;
  while (p) {
    if (p === ancestorId) return true;
    p = doc.nodes[p]?.parentId ?? null;
  }
  return false;
}

export function ancestorsOf(doc: Doc, id: string): MapNode[] {
  const out: MapNode[] = [];
  let p = doc.nodes[id]?.parentId ?? null;
  while (p && doc.nodes[p]) {
    out.unshift(doc.nodes[p]);
    p = doc.nodes[p].parentId;
  }
  return out;
}

export interface MapStats {
  pillars: number;
  clusters: number;
  supporting: number;
  total: number;
  intents: Record<IntentType, number>;
}

export function computeStats(doc: Doc): MapStats {
  const stats: MapStats = {
    pillars: 0,
    clusters: 0,
    supporting: 0,
    total: 0,
    intents: { informational: 0, navigational: 0, commercial: 0, transactional: 0 },
  };
  const walk = (id: string, depth: number) => {
    const n = doc.nodes[id];
    if (!n) return;
    const type = contentTypeForDepth(depth);
    if (type === 'pillar') stats.pillars++;
    else if (type === 'cluster') stats.clusters++;
    else stats.supporting++;
    stats.total++;
    stats.intents[n.intent]++;
    n.childIds.forEach(c => walk(c, depth + 1));
  };
  doc.rootIds.forEach(id => walk(id, 0));
  return stats;
}

export function missingTemplateCount(doc: Doc, pillarId: string): number {
  const n = doc.nodes[pillarId];
  if (!n || n.parentId !== null) return 0;
  const existing = new Set(n.childIds.map(c => normalizeTitle(doc.nodes[c]?.title ?? '')));
  return templateClusterTitles(doc.businessType, keywordFromPillarTitle(n.title), doc.location).filter(
    t => !existing.has(normalizeTitle(t))
  ).length;
}

/** Every topic title in the map, used to avoid generating duplicates. */
export function allTitles(doc: Doc, limit = 500): string[] {
  const out: string[] = [];
  const walk = (ids: string[]) => {
    for (const id of ids) {
      if (out.length >= limit) return;
      const n = doc.nodes[id];
      if (!n) continue;
      out.push(n.title);
      walk(n.childIds);
    }
  };
  walk(doc.rootIds);
  return out;
}

export function countItems(items: OutlineItem[]): number {
  return items.reduce((sum, i) => sum + 1 + countItems(i.children), 0);
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

function setSiblings(doc: Doc, parentId: string | null, ids: string[]): Doc {
  if (!parentId) return { ...doc, rootIds: ids };
  return { ...doc, nodes: { ...doc.nodes, [parentId]: { ...doc.nodes[parentId], childIds: ids } } };
}

function fieldsFromItem(item: OutlineItem): Partial<NodeFields> {
  const f: Partial<NodeFields> = { title: item.title.trim() || 'Untitled topic' };
  if (item.section) f.section = item.section;
  if (item.intent) f.intent = item.intent;
  if (item.targetKeyword) f.targetKeyword = item.targetKeyword;
  if (item.secondaryKeywords) f.secondaryKeywords = item.secondaryKeywords;
  if (item.questions) f.questions = item.questions;
  if (item.slug) f.slug = item.slug;
  if (item.url) f.url = item.url;
  if (item.status) f.status = item.status;
  if (item.priority !== undefined) f.priority = item.priority;
  if (item.metrics) f.metrics = item.metrics;
  if (item.notes) f.notes = item.notes;
  if (item.rationale) f.rationale = item.rationale;
  if (item.owner) f.owner = item.owner;
  if (item.publishDate) f.publishDate = item.publishDate;
  return f;
}

/**
 * Inserts nested items under parentId at index. Items nested deeper than
 * supporting level are lifted to supporting level rather than dropped.
 */
export function insertOutline(
  doc: Doc,
  parentId: string | null,
  index: number,
  items: OutlineItem[]
): { doc: Doc; ids: string[] } {
  if (parentId && !doc.nodes[parentId]) return { doc, ids: [] };
  const startDepth = parentId ? getDepth(doc, parentId) + 1 : 0;
  if (startDepth > MAX_DEPTH || items.length === 0) return { doc, ids: [] };

  const nodes = { ...doc.nodes };
  const build = (item: OutlineItem, pid: string | null, depth: number, inherited?: Section): string[] => {
    const id = createId();
    const atLeaf = depth >= MAX_DEPTH;
    const section: Section = item.section ?? inherited ?? (depth === 0 ? 'core' : 'outer');
    const kids = item.children.flatMap(c => build(c, atLeaf ? pid : id, atLeaf ? depth : depth + 1, section));
    nodes[id] = { ...defaultFields(), ...fieldsFromItem(item), section, id, parentId: pid, childIds: atLeaf ? [] : kids };
    return atLeaf ? [id, ...kids] : [id];
  };

  const inherited = parentId ? doc.nodes[parentId].section : undefined;
  const ids = items.flatMap(item => build(item, parentId, startDepth, inherited));
  const siblings = [...siblingIds(doc, parentId)];
  siblings.splice(clamp(index, 0, siblings.length), 0, ...ids);
  return { doc: stamp(setSiblings({ ...doc, nodes }, parentId, siblings)), ids };
}

export function docFromOutline(items: OutlineItem[], meta: Partial<Pick<Doc, 'name' | 'centralEntity'>> = {}): Doc {
  const base = { ...createDoc(), ...meta };
  return insertOutline(base, null, 0, items).doc;
}

export function docToOutline(doc: Doc, ids: string[] = doc.rootIds): OutlineItem[] {
  return ids.flatMap(id => {
    const n = doc.nodes[id];
    if (!n) return [];
    const { id: _id, parentId: _p, childIds, ...fields } = n;
    return [{ ...fields, children: docToOutline(doc, childIds) }];
  });
}

const sameValue = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);

export function updateNode(doc: Doc, id: string, patch: Partial<NodeFields>): Doc | null {
  const n = doc.nodes[id];
  if (!n) return null;
  const changed = (Object.keys(patch) as (keyof NodeFields)[]).some(k => !sameValue(n[k], patch[k]));
  if (!changed) return null;
  return stamp({ ...doc, nodes: { ...doc.nodes, [id]: { ...n, ...patch } } });
}

/** Everything needed to put a deleted branch back where it was. */
export interface SubtreeSnapshot {
  rootId: string;
  parentId: string | null;
  index: number;
  nodes: Record<string, MapNode>;
}

export function deleteNode(doc: Doc, id: string): { doc: Doc; snapshot: SubtreeSnapshot } | null {
  const node = doc.nodes[id];
  if (!node) return null;
  const ids = new Set(collectSubtree(doc, id));
  const snapshot: SubtreeSnapshot = {
    rootId: id,
    parentId: node.parentId,
    index: siblingIds(doc, node.parentId).indexOf(id),
    nodes: Object.fromEntries([...ids].map(i => [i, doc.nodes[i]])),
  };
  const nodes = { ...doc.nodes };
  ids.forEach(i => delete nodes[i]);
  const links = doc.links.filter(l => !ids.has(l.from) && !ids.has(l.to));
  const next = setSiblings({ ...doc, nodes, links }, node.parentId, siblingIds(doc, node.parentId).filter(c => c !== id));
  return { doc: stamp(next), snapshot };
}

/** Restores a deleted branch; falls back to the end of the map if its parent has gone. */
export function restoreSubtree(doc: Doc, snap: SubtreeSnapshot): Doc | null {
  if (Object.keys(snap.nodes).some(id => doc.nodes[id])) return null; // already restored
  let parentId = snap.parentId && doc.nodes[snap.parentId] ? snap.parentId : null;
  let index = parentId === snap.parentId ? snap.index : doc.rootIds.length;
  const heightOf = (id: string): number => {
    const n = snap.nodes[id];
    return n && n.childIds.length ? 1 + Math.max(...n.childIds.map(heightOf)) : 0;
  };
  const height = heightOf(snap.rootId);
  if (parentId && getDepth(doc, parentId) + 1 + height > MAX_DEPTH) {
    parentId = null;
    index = doc.rootIds.length;
  }
  const nodes = { ...doc.nodes, ...snap.nodes, [snap.rootId]: { ...snap.nodes[snap.rootId], parentId } };
  const siblings = [...siblingIds(doc, parentId)];
  siblings.splice(clamp(index, 0, siblings.length), 0, snap.rootId);
  return stamp(setSiblings({ ...doc, nodes }, parentId, siblings));
}

/**
 * Moves a node (and its branch) under newParentId at index, where index counts
 * siblings after the node has been taken out. Returns null if the move is
 * invalid (into itself, or deeper than supporting level) or changes nothing.
 */
export function moveNode(doc: Doc, id: string, newParentId: string | null, index: number): Doc | null {
  const node = doc.nodes[id];
  if (!node) return null;
  if (newParentId !== null) {
    if (!doc.nodes[newParentId] || newParentId === id || isDescendant(doc, id, newParentId)) return null;
  }
  const newDepth = newParentId ? getDepth(doc, newParentId) + 1 : 0;
  if (newDepth + subtreeHeight(doc, id) > MAX_DEPTH) return null;

  const before = siblingIds(doc, node.parentId);
  let next = setSiblings(doc, node.parentId, before.filter(c => c !== id));
  const target = siblingIds(next, newParentId).filter(c => c !== id);
  target.splice(clamp(index, 0, target.length), 0, id);
  if (newParentId === node.parentId && sameValue(target, before)) return null;
  next = setSiblings(next, newParentId, target);
  next = { ...next, nodes: { ...next.nodes, [id]: { ...next.nodes[id], parentId: newParentId } } };
  return stamp(next);
}

export function moveAfter(doc: Doc, id: string, parentId: string | null, afterId: string | null): Doc | null {
  const siblings = siblingIds(doc, parentId).filter(c => c !== id);
  const index = afterId ? siblings.indexOf(afterId) + 1 : 0;
  return moveNode(doc, id, parentId, index);
}

/** Makes the node the last child of its previous sibling. */
export function indent(doc: Doc, id: string): Doc | null {
  const n = doc.nodes[id];
  if (!n) return null;
  const siblings = siblingIds(doc, n.parentId);
  const i = siblings.indexOf(id);
  if (i <= 0) return null;
  const newParent = siblings[i - 1];
  return moveNode(doc, id, newParent, doc.nodes[newParent].childIds.length);
}

/** Moves the node up a level, placing it straight after its old parent. */
export function outdent(doc: Doc, id: string): Doc | null {
  const n = doc.nodes[id];
  if (!n || !n.parentId) return null;
  const parent = doc.nodes[n.parentId];
  const index = siblingIds(doc, parent.parentId).indexOf(parent.id) + 1;
  return moveNode(doc, id, parent.parentId, index);
}

export function shiftWithinSiblings(doc: Doc, id: string, delta: -1 | 1): Doc | null {
  const n = doc.nodes[id];
  if (!n) return null;
  const siblings = siblingIds(doc, n.parentId);
  const j = siblings.indexOf(id) + delta;
  if (j < 0 || j >= siblings.length) return null;
  return moveNode(doc, id, n.parentId, j);
}

// ---------------------------------------------------------------------------
// Flattening for the outline (visibility, filters, drag and drop)
// ---------------------------------------------------------------------------

export interface Filters {
  query: string;
  intents: IntentType[];
  sections: Section[];
  statuses: NodeStatus[];
}

export const EMPTY_FILTERS: Filters = { query: '', intents: [], sections: [], statuses: [] };

export function filtersActive(f: Filters): boolean {
  return f.query.trim() !== '' || f.intents.length > 0 || f.sections.length > 0 || f.statuses.length > 0;
}

export function nodeMatches(n: MapNode, f: Filters): boolean {
  const q = f.query.trim().toLowerCase();
  if (q && ![n.title, n.targetKeyword, ...n.secondaryKeywords].some(t => t.toLowerCase().includes(q))) return false;
  if (f.intents.length && !f.intents.includes(n.intent)) return false;
  if (f.sections.length && !f.sections.includes(n.section)) return false;
  if (f.statuses.length && !f.statuses.includes(n.status)) return false;
  return true;
}

export interface FlatItem {
  id: string;
  parentId: string | null;
  depth: number;
  index: number;
  setSize: number;
  hasChildren: boolean;
  expanded: boolean;
  /** False for ancestors shown only to give a filtered match its context. */
  matches: boolean;
}

/**
 * Lists the rows the outline should show, in order. With filters on, matching
 * nodes and their ancestors are shown and collapse state is ignored.
 * hideChildrenOf hides the branch being dragged.
 */
export function flattenVisible(
  doc: Doc,
  collapsed: Record<string, boolean>,
  filters: Filters = EMPTY_FILTERS,
  hideChildrenOf?: string
): FlatItem[] {
  const active = filtersActive(filters);
  const keep = new Map<string, boolean>();
  const mark = (id: string): boolean => {
    const n = doc.nodes[id];
    if (!n) return false;
    const kids = n.childIds.map(mark).some(Boolean);
    const result = kids || nodeMatches(n, filters);
    keep.set(id, result);
    return result;
  };
  if (active) doc.rootIds.forEach(mark);

  const out: FlatItem[] = [];
  const walk = (ids: string[], parentId: string | null, depth: number) => {
    const visible = (active ? ids.filter(id => keep.get(id)) : ids).filter(id => doc.nodes[id]);
    visible.forEach((id, index) => {
      const n = doc.nodes[id];
      const childCount = active ? n.childIds.filter(c => keep.get(c)).length : n.childIds.length;
      const expanded = active ? true : !collapsed[id];
      out.push({
        id,
        parentId,
        depth,
        index,
        setSize: visible.length,
        hasChildren: childCount > 0,
        expanded,
        matches: active ? nodeMatches(n, filters) : true,
      });
      if (expanded && id !== hideChildrenOf) walk(n.childIds, id, depth + 1);
    });
  };
  walk(doc.rootIds, null, 0);
  return out;
}

// ---------------------------------------------------------------------------
// Drag and drop: where a dragged row would land
// ---------------------------------------------------------------------------

function arrayMove<T>(items: T[], from: number, to: number): T[] {
  const next = [...items];
  next.splice(to, 0, next.splice(from, 1)[0]);
  return next;
}

export interface Projection {
  depth: number;
  parentId: string | null;
  valid: boolean;
}

/**
 * Works out the depth and parent a dragged row would get, from where it is
 * hovering and how far it has been dragged sideways. Respects the three-level
 * limit for the whole dragged branch.
 */
export function getProjection(
  items: FlatItem[],
  activeId: string,
  overId: string,
  offsetX: number,
  indentWidth: number,
  activeHeight: number
): Projection | null {
  const activeIndex = items.findIndex(i => i.id === activeId);
  const overIndex = items.findIndex(i => i.id === overId);
  if (activeIndex < 0 || overIndex < 0) return null;
  const active = items[activeIndex];
  const moved = arrayMove(items, activeIndex, overIndex);
  const prev = moved[overIndex - 1];
  const next = moved[overIndex + 1];
  const projected = active.depth + Math.round(offsetX / indentWidth);
  const maxDepth = Math.min(prev ? prev.depth + 1 : 0, MAX_DEPTH - activeHeight);
  const minDepth = next ? next.depth : 0;
  if (maxDepth < minDepth) return { depth: active.depth, parentId: active.parentId, valid: false };
  const depth = clamp(projected, minDepth, maxDepth);

  let parentId: string | null = null;
  if (depth > 0 && prev) {
    if (depth === prev.depth) parentId = prev.parentId;
    else if (depth > prev.depth) parentId = prev.id;
    else parentId = moved.slice(0, overIndex).reverse().find(i => i.depth === depth)?.parentId ?? null;
  }
  return { depth, parentId, valid: true };
}

/** Turns a projection into "put it under parentId, after afterId". */
export function resolveDrop(
  items: FlatItem[],
  activeId: string,
  overId: string,
  projection: Projection
): { parentId: string | null; afterId: string | null } {
  const activeIndex = items.findIndex(i => i.id === activeId);
  const overIndex = items.findIndex(i => i.id === overId);
  const moved = arrayMove(items, activeIndex, overIndex);
  for (let j = overIndex - 1; j >= 0; j--) {
    const it = moved[j];
    if (it.id === projection.parentId) break;
    if (it.parentId === projection.parentId && it.depth === projection.depth) {
      return { parentId: projection.parentId, afterId: it.id };
    }
  }
  return { parentId: projection.parentId, afterId: null };
}

/** Outline number from the topic's place in the map: 01, 1.2, 1.2.3. */
export function outlineNumber(doc: TopicalMapDoc, id: string): string {
  const parts: number[] = [];
  for (let node = doc.nodes[id]; node; node = doc.nodes[node.parentId ?? '']) {
    const siblings = node.parentId ? doc.nodes[node.parentId]?.childIds ?? [] : doc.rootIds;
    parts.unshift(siblings.indexOf(node.id) + 1);
  }
  return parts.length === 1 ? String(parts[0]).padStart(2, '0') : parts.join('.');
}
