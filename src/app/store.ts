import { create } from 'zustand';
import { persist, createJSONStorage, PersistStorage } from 'zustand/middleware';
import { temporal } from 'zundo';
import { InternalLink, Locale, MapSize, NodeFields, OutlineItem, TopicalMapDoc, createDoc, outlineFromLegacy, parseDoc } from './model';
import { normalizeKeyword, normalizeUrl } from './seo';
import { businessTemplate } from './templates';
import { keywordFromPillarTitle, normalizeTitle } from './text';
import * as ops from './tree-ops';
import { EMPTY_FILTERS, Filters, SubtreeSnapshot } from './tree-ops';

export const STORAGE_KEY = 'topical-map-builder:v2';
export const LEGACY_KEY = 'topical-map-builder:v1';
export const BACKUP_KEY = 'topical-map-builder:backup';
const CORRUPT_KEY = 'topical-map-builder:unreadable';
const UI_KEY = 'topical-map-builder:ui';

// ---------------------------------------------------------------------------
// UI state: selection, panels, filters, toasts. Never part of undo history.
// ---------------------------------------------------------------------------

export type View = 'outline' | 'table' | 'board' | 'map' | 'audit';
export type ColorBy = 'intent' | 'status' | 'section';

/** Where the next typed topic will be inserted (the outline's input row). */
export interface Pending {
  parentId: string | null;
  index: number;
}

export interface Toast {
  id: number;
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  tone?: 'info' | 'warning';
  duration?: number;
}

/** What the generate panel shows while a map is being generated. */
export interface Generation {
  seed: string;
  source: 'ai' | 'template';
  phase: 'checking' | 'planning' | 'filling';
  pillarsTotal: number;
  pillarsDone: number;
  cancel: () => void;
}

/** Whether AI generation is available here, as reported by the server. */
export interface AiStatus {
  ai: boolean;
  /** Keyword data and search results (DataForSEO) are available. */
  data?: boolean;
  /** The server can fetch sitemaps. */
  sites?: boolean;
  reason?: string;
  message?: string;
  turnstileSiteKey?: string | null;
  remainingMaps?: number;
  dailyLimit?: number;
}

interface UiState {
  selectedId: string | null;
  editingId: string | null;
  panelOpen: boolean;
  pending: Pending | null;
  view: View;
  colorBy: ColorBy;
  collapsed: Record<string, true>;
  filters: Filters;
  toasts: Toast[];
  saveFailed: boolean;
  mapFocus: { id: string; nonce: number } | null;
  dialog: null | 'import' | 'keywords' | 'share' | 'shortcuts' | 'clear' | 'maps';
  /** Keywords to start the keyword import with (from the audit). */
  keywordPrefill: string | null;
  mapSize: MapSize;
  /** A running keyword-data job, shown as progress in the table. */
  dataTask: { label: string; done: number; total: number } | null;
  generation: Generation | null;
  busy: Record<string, true>;
  ai: AiStatus | null;
  select: (id: string | null, opts?: { openPanel?: boolean }) => void;
  setEditing: (id: string | null) => void;
  setPanelOpen: (open: boolean) => void;
  setPending: (pending: Pending | null) => void;
  setView: (view: View) => void;
  setColorBy: (colorBy: ColorBy) => void;
  setCollapsed: (id: string, collapsed: boolean) => void;
  setAllCollapsed: (ids: string[]) => void;
  setFilters: (patch: Partial<Filters>) => void;
  clearFilters: () => void;
  showToast: (toast: Omit<Toast, 'id'>) => number;
  dismissToast: (id: number) => void;
  setSaveFailed: (failed: boolean) => void;
  showInMap: (id: string) => void;
  openDialog: (dialog: UiState['dialog']) => void;
  setMapSize: (size: MapSize) => void;
  setGeneration: (generation: Generation | null) => void;
  updateGeneration: (patch: Partial<Generation>) => void;
  setBusy: (id: string, busy: boolean) => void;
  setAi: (ai: AiStatus | null) => void;
  setDataTask: (task: UiState['dataTask']) => void;
  openKeywordImport: (prefill?: string) => void;
}

let toastSeq = 0;

export const useUiStore = create<UiState>()(
  persist(
    set => ({
      selectedId: null,
      editingId: null,
      panelOpen: false,
      pending: null,
      view: 'outline',
      colorBy: 'intent',
      collapsed: {},
      filters: EMPTY_FILTERS,
      toasts: [],
      saveFailed: false,
      mapFocus: null,
      dialog: null,
      mapSize: 'medium',
      dataTask: null,
      generation: null,
      busy: {},
      ai: null,
      select: (id, opts) =>
        set(s => ({ selectedId: id, editingId: null, panelOpen: opts?.openPanel ? true : s.panelOpen })),
      setEditing: id => set({ editingId: id }),
      setPanelOpen: open => set({ panelOpen: open }),
      setPending: pending => set({ pending }),
      setView: view => set({ view }),
      keywordPrefill: null,
      openKeywordImport: prefill => set({ dialog: 'keywords', keywordPrefill: prefill ?? null }),
      setColorBy: colorBy => set({ colorBy }),
      setCollapsed: (id, collapsed) =>
        set(s => {
          const next = { ...s.collapsed };
          if (collapsed) next[id] = true;
          else delete next[id];
          return { collapsed: next };
        }),
      setAllCollapsed: ids => set({ collapsed: Object.fromEntries(ids.map(id => [id, true as const])) }),
      setFilters: patch => set(s => ({ filters: { ...s.filters, ...patch } })),
      clearFilters: () => set({ filters: EMPTY_FILTERS }),
      showToast: toast => {
        const id = ++toastSeq;
        set(s => ({ toasts: [...s.toasts.slice(-2), { ...toast, id }] }));
        return id;
      },
      dismissToast: id => set(s => ({ toasts: s.toasts.filter(t => t.id !== id) })),
      setSaveFailed: saveFailed => set(s => (s.saveFailed === saveFailed ? s : { saveFailed })),
      showInMap: id => set({ view: 'map', selectedId: id, mapFocus: { id, nonce: Date.now() } }),
      openDialog: dialog => set({ dialog }),
      setMapSize: mapSize => set({ mapSize }),
      setGeneration: generation => set({ generation }),
      updateGeneration: patch => set(s => (s.generation ? { generation: { ...s.generation, ...patch } } : s)),
      setBusy: (id, busy) =>
        set(s => {
          const next = { ...s.busy };
          if (busy) next[id] = true;
          else delete next[id];
          return { busy: next };
        }),
      setAi: ai => set({ ai }),
      setDataTask: dataTask => set({ dataTask }),
    }),
    {
      name: UI_KEY,
      storage: createJSONStorage(() => localStorage),
      partialize: s => ({ collapsed: s.collapsed, view: s.view, colorBy: s.colorBy, mapSize: s.mapSize }),
    }
  )
);

// ---------------------------------------------------------------------------
// Map state: the document. Persisted, and every change is undoable.
// ---------------------------------------------------------------------------

type MetaPatch = Partial<Pick<TopicalMapDoc, 'name' | 'centralEntity' | 'sourceContext' | 'businessType' | 'audience' | 'location' | 'locale' | 'urlStructure'>>;

export interface MapState {
  doc: TopicalMapDoc;
  /** Adds a pillar with the business-type template. Returns null if that pillar already exists. */
  addPillarFromKeyword: (title: string) => string | null;
  insertItems: (parentId: string | null, index: number, items: OutlineItem[]) => string[];
  appendRoots: (items: OutlineItem[]) => string[];
  updateNode: (id: string, patch: Partial<NodeFields>) => void;
  /** Applies many node changes as one step (one undo, one save). */
  updateNodes: (patches: { id: string; patch: Partial<NodeFields> }[]) => number;
  setLinks: (links: InternalLink[]) => void;
  deleteNode: (id: string) => SubtreeSnapshot | null;
  restore: (snapshot: SubtreeSnapshot) => boolean;
  moveAfter: (id: string, parentId: string | null, afterId: string | null) => boolean;
  indent: (id: string) => boolean;
  outdent: (id: string) => boolean;
  moveUp: (id: string) => boolean;
  moveDown: (id: string) => boolean;
  addTemplateClusters: (pillarId: string) => number;
  updateMeta: (patch: MetaPatch) => void;
  replaceDoc: (doc: TopicalMapDoc) => void;
  clear: () => void;
}

/** Keeps a copy of the current map before anything replaces or clears it. */
export function backupCurrentDoc(doc: TopicalMapDoc): void {
  if (doc.rootIds.length === 0) return;
  try {
    localStorage.setItem(BACKUP_KEY, JSON.stringify({ savedAt: new Date().toISOString(), doc }));
  } catch {
    // Best effort only.
  }
}

/** Reads v2 data, migrates Phase 0 (v1) data on first load, and never discards unreadable data. */
const docStorage: PersistStorage<{ doc: TopicalMapDoc }> = {
  getItem: name => {
    try {
      const raw = localStorage.getItem(name);
      if (raw) {
        const stored = JSON.parse(raw) as { state?: { doc?: unknown }; version?: number };
        const parsed = parseDoc(stored?.state?.doc);
        if (parsed.ok) return { state: { doc: parsed.doc }, version: 2 };
        localStorage.setItem(CORRUPT_KEY, raw);
        return null;
      }
      const legacy = localStorage.getItem(LEGACY_KEY);
      if (legacy) {
        const items = outlineFromLegacy((JSON.parse(legacy) as { nodes?: unknown })?.nodes);
        if (items.length) {
          const doc = ops.docFromOutline(items, { name: items[0].title, centralEntity: items[0].title });
          return { state: { doc }, version: 2 };
        }
      }
    } catch {
      // Unreadable storage: start fresh rather than crash.
    }
    return null;
  },
  setItem: (name, value) => {
    try {
      localStorage.setItem(name, JSON.stringify(value));
      useUiStore.getState().setSaveFailed(false);
    } catch {
      useUiStore.getState().setSaveFailed(true);
    }
  },
  removeItem: name => {
    try {
      localStorage.removeItem(name);
    } catch {
      // ignore
    }
  },
};

export const useMapStore = create<MapState>()(
  temporal(
    persist(
      (set, get) => {
        /** Applies a pure operation; only real changes reach history and storage. */
        const run = (fn: (doc: TopicalMapDoc) => TopicalMapDoc | null): boolean => {
          const next = fn(get().doc);
          if (!next || next === get().doc) return false;
          set({ doc: next });
          return true;
        };

        return {
          doc: createDoc(),

          addPillarFromKeyword: title => {
            const clean = title.trim();
            const { doc } = get();
            if (!clean || doc.rootIds.some(id => normalizeTitle(doc.nodes[id]?.title ?? '') === normalizeTitle(clean))) {
              return null;
            }
            const item: OutlineItem = {
              title: clean,
              section: 'core',
              children: businessTemplate(doc.businessType, keywordFromPillarTitle(clean), doc.location),
            };
            const result = ops.insertOutline(doc, null, doc.rootIds.length, [item]);
            const named = doc.name ? result.doc : { ...result.doc, name: clean };
            set({ doc: named.centralEntity ? named : { ...named, centralEntity: clean } });
            return result.ids[0] ?? null;
          },

          insertItems: (parentId, index, items) => {
            const result = ops.insertOutline(get().doc, parentId, index, items);
            if (result.ids.length) set({ doc: result.doc });
            return result.ids;
          },

          appendRoots: items => get().insertItems(null, get().doc.rootIds.length, items),

          updateNode: (id, patch) => {
            run(doc => ops.updateNode(doc, id, patch));
          },

          updateNodes: patches => {
            let changed = 0;
            run(doc => {
              let next = doc;
              for (const { id, patch } of patches) {
                const updated = ops.updateNode(next, id, patch);
                if (updated) {
                  next = updated;
                  changed++;
                }
              }
              return next === doc ? null : next;
            });
            return changed;
          },

          setLinks: links => {
            run(doc => (JSON.stringify(doc.links) === JSON.stringify(links) ? null : { ...doc, links, updatedAt: new Date().toISOString() }));
          },

          deleteNode: id => {
            const result = ops.deleteNode(get().doc, id);
            if (!result) return null;
            set({ doc: result.doc });
            return result.snapshot;
          },

          restore: snapshot => run(doc => ops.restoreSubtree(doc, snapshot)),
          moveAfter: (id, parentId, afterId) => run(doc => ops.moveAfter(doc, id, parentId, afterId)),
          indent: id => run(doc => ops.indent(doc, id)),
          outdent: id => run(doc => ops.outdent(doc, id)),
          moveUp: id => run(doc => ops.shiftWithinSiblings(doc, id, -1)),
          moveDown: id => run(doc => ops.shiftWithinSiblings(doc, id, 1)),

          addTemplateClusters: pillarId => {
            const { doc } = get();
            const pillar = doc.nodes[pillarId];
            if (!pillar || pillar.parentId !== null) return 0;
            const existing = new Set(pillar.childIds.map(c => normalizeTitle(doc.nodes[c]?.title ?? '')));
            const fresh = businessTemplate(doc.businessType, keywordFromPillarTitle(pillar.title), doc.location).filter(
              c => !existing.has(normalizeTitle(c.title))
            );
            return get().insertItems(pillarId, pillar.childIds.length, fresh).length;
          },

          updateMeta: patch => {
            run(doc => {
              const changed = (Object.keys(patch) as (keyof MetaPatch)[]).some(
                k => JSON.stringify(doc[k]) !== JSON.stringify(patch[k])
              );
              return changed ? { ...doc, ...patch, updatedAt: new Date().toISOString() } : null;
            });
          },

          replaceDoc: doc => {
            backupCurrentDoc(get().doc);
            set({ doc });
          },

          clear: () => {
            backupCurrentDoc(get().doc);
            const fresh = createDoc();
            set({ doc: { ...fresh, locale: get().doc.locale } });
          },
        };
      },
      {
        name: STORAGE_KEY,
        version: 2,
        storage: docStorage,
        partialize: s => ({ doc: s.doc }),
      }
    ),
    {
      partialize: s => ({ doc: s.doc }),
      equality: (past, current) => past.doc === current.doc,
      limit: 100,
    }
  )
);

// Loading from storage is not an edit, so it must not be undoable.
useMapStore.temporal.getState().clear();

// ---------------------------------------------------------------------------
// Batches: a whole generation (dozens of inserts) undoes in one step.
// ---------------------------------------------------------------------------

let batchDepth = 0;
let batchStart: TopicalMapDoc | null = null;

export function beginBatch(): void {
  if (batchDepth++ > 0) return;
  batchStart = useMapStore.getState().doc;
  useMapStore.temporal.getState().pause();
}

export function endBatch(): void {
  if (batchDepth === 0 || --batchDepth > 0) return;
  const temporal = useMapStore.temporal;
  temporal.getState().resume();
  const start = batchStart;
  batchStart = null;
  if (start && start !== useMapStore.getState().doc) {
    temporal.setState(t => ({ pastStates: [...t.pastStates, { doc: start }].slice(-100), futureStates: [] }));
  }
}

export const undo = () => useMapStore.temporal.getState().undo();
export const redo = () => useMapStore.temporal.getState().redo();

// ---------------------------------------------------------------------------
// Search results (top-10 URLs per keyword), kept apart from the map so they
// never enter undo history, exports or share links.
// ---------------------------------------------------------------------------

export interface SerpEntry {
  /** Normalised ranking URLs (host and path), in rank order. */
  urls: string[];
  results: { title: string; url: string }[];
  features: string[];
  fetchedAt: string;
}

const SERP_CAP = 2000;

export const serpKey = (locale: Locale, keyword: string) => `${locale.country}-${locale.language}|${normalizeKeyword(keyword)}`;

interface SerpState {
  entries: Record<string, SerpEntry>;
  put: (locale: Locale, results: { keyword: string; results: { url: string; title: string }[]; features: string[] }[]) => void;
}

export const useSerpStore = create<SerpState>()(
  persist(
    set => ({
      entries: {},
      put: (locale, results) =>
        set(s => {
          const now = new Date().toISOString();
          const next = { ...s.entries };
          for (const r of results) {
            next[serpKey(locale, r.keyword)] = {
              urls: r.results.map(x => normalizeUrl(x.url)),
              results: r.results.map(x => ({ title: x.title, url: x.url })),
              features: r.features,
              fetchedAt: now,
            };
          }
          const keys = Object.keys(next);
          if (keys.length > SERP_CAP) {
            keys
              .sort((a, b) => next[a].fetchedAt.localeCompare(next[b].fetchedAt))
              .slice(0, keys.length - SERP_CAP)
              .forEach(k => delete next[k]);
          }
          return { entries: next };
        }),
    }),
    { name: 'topical-map-builder:serps', storage: createJSONStorage(() => localStorage), partialize: s => ({ entries: s.entries }) }
  )
);

/** Looks up stored top-10 URLs for keywords in the map's locale. */
export function serpLookup(locale: Locale, entries = useSerpStore.getState().entries) {
  return (keyword: string) => entries[serpKey(locale, keyword)]?.urls;
}

// ---------------------------------------------------------------------------
// Audit data: sitemaps of your site and competitors, kept per map
// ---------------------------------------------------------------------------

export interface SiteSnapshot {
  /** Hostname, e.g. example.com */
  origin: string;
  urls: string[];
  fetchedAt: string;
  source: 'fetched' | 'pasted';
  truncated: boolean;
}

export interface AuditData {
  site?: SiteSnapshot;
  competitors: SiteSnapshot[];
  updatedAt: string;
}

export const MAX_COMPETITORS = 3;
const MAX_AUDITED_MAPS = 5;
export const EMPTY_AUDIT: AuditData = { competitors: [], updatedAt: '' };

interface AuditState {
  byDoc: Record<string, AuditData>;
  /** False when the last save didn't fit in browser storage. */
  saved: boolean;
  setSite: (docId: string, site: SiteSnapshot | null) => void;
  addCompetitor: (docId: string, site: SiteSnapshot) => void;
  removeCompetitor: (docId: string, origin: string) => void;
  forget: (docId: string) => void;
}

function withAudit(byDoc: Record<string, AuditData>, docId: string, change: (a: AuditData) => AuditData) {
  const next = { ...byDoc, [docId]: { ...change(byDoc[docId] ?? EMPTY_AUDIT), updatedAt: new Date().toISOString() } };
  const ids = Object.keys(next);
  if (ids.length > MAX_AUDITED_MAPS) {
    ids
      .filter(id => id !== docId)
      .sort((a, b) => next[a].updatedAt.localeCompare(next[b].updatedAt))
      .slice(0, ids.length - MAX_AUDITED_MAPS)
      .forEach(id => delete next[id]);
  }
  return next;
}

/** Sitemaps can be large; if they don't fit in storage, keep them for this visit and say so. */
const auditStorage: PersistStorage<{ byDoc: Record<string, AuditData> }> = {
  getItem: name => {
    try {
      const raw = localStorage.getItem(name);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  },
  setItem: (name, value) => {
    try {
      localStorage.setItem(name, JSON.stringify(value));
      if (!useAuditStore.getState().saved) useAuditStore.setState({ saved: true });
    } catch {
      if (useAuditStore.getState().saved) useAuditStore.setState({ saved: false });
    }
  },
  removeItem: name => {
    try {
      localStorage.removeItem(name);
    } catch {
      // ignore
    }
  },
};

export const useAuditStore = create<AuditState>()(
  persist(
    set => ({
      byDoc: {},
      saved: true,
      setSite: (docId, site) =>
        set(s => ({ byDoc: withAudit(s.byDoc, docId, a => (site ? { ...a, site } : { competitors: a.competitors, updatedAt: a.updatedAt })) })),
      addCompetitor: (docId, site) =>
        set(s => ({
          byDoc: withAudit(s.byDoc, docId, a => ({ ...a, competitors: [...a.competitors.filter(c => c.origin !== site.origin), site].slice(-MAX_COMPETITORS) })),
        })),
      removeCompetitor: (docId, origin) =>
        set(s => ({ byDoc: withAudit(s.byDoc, docId, a => ({ ...a, competitors: a.competitors.filter(c => c.origin !== origin) })) })),
      forget: docId =>
        set(s => {
          const next = { ...s.byDoc };
          delete next[docId];
          return { byDoc: next };
        }),
    }),
    { name: 'topical-map-builder:audit', storage: auditStorage, partialize: s => ({ byDoc: s.byDoc }) }
  )
);
