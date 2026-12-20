/**
 * Several maps in one browser. The open map lives in the main store (with
 * undo); the others are kept in a library in localStorage. Switching saves the
 * open map to the library first and never switches if that save fails.
 */
import { TopicalMapDoc, createDoc, createId, parseDoc } from './model';
import { useAuditStore, useMapStore, useUiStore } from './store';
import { EMPTY_FILTERS } from './tree-ops';

const INDEX_KEY = 'topical-map-builder:library';
const docKey = (id: string) => `topical-map-builder:library:${id}`;

export interface SavedMap {
  id: string;
  name: string;
  topics: number;
  updatedAt: string;
}

const summary = (doc: TopicalMapDoc): SavedMap => ({
  id: doc.id,
  name: doc.name || doc.centralEntity || 'Untitled map',
  topics: Object.keys(doc.nodes).length,
  updatedAt: doc.updatedAt,
});

function readIndex(): SavedMap[] {
  try {
    const list = JSON.parse(localStorage.getItem(INDEX_KEY) ?? '[]');
    return Array.isArray(list) ? list.filter(e => e && typeof e.id === 'string') : [];
  } catch {
    return [];
  }
}

function writeIndex(list: SavedMap[]) {
  localStorage.setItem(INDEX_KEY, JSON.stringify(list));
}

/** Saved maps other than the open one, most recently changed first. */
export function listSavedMaps(): SavedMap[] {
  const current = useMapStore.getState().doc.id;
  return readIndex()
    .filter(m => m.id !== current)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
}

export function currentMapSummary(): SavedMap {
  return summary(useMapStore.getState().doc);
}

const isEmpty = (doc: TopicalMapDoc) => doc.rootIds.length === 0 && !doc.name && !doc.centralEntity;

function saveToLibrary(doc: TopicalMapDoc): boolean {
  try {
    localStorage.setItem(docKey(doc.id), JSON.stringify(doc));
    writeIndex([...readIndex().filter(m => m.id !== doc.id), summary(doc)]);
    return true;
  } catch {
    return false;
  }
}

function removeFromLibrary(id: string) {
  try {
    localStorage.removeItem(docKey(id));
    writeIndex(readIndex().filter(m => m.id !== id));
  } catch {
    // ignore
  }
}

function switchTo(doc: TopicalMapDoc) {
  useMapStore.setState({ doc });
  useMapStore.temporal.getState().clear();
  useUiStore.setState({ selectedId: null, editingId: null, panelOpen: false, pending: null, filters: EMPTY_FILTERS });
}

const FULL = 'Your browser’s storage is full, so the open map couldn’t be saved. Export it as JSON or delete a saved map first.';

/** Saves the open map to the library (unless it's empty) so another can be opened. */
function stashCurrent(): boolean {
  const doc = useMapStore.getState().doc;
  return isEmpty(doc) || saveToLibrary(doc);
}

export function openSavedMap(id: string): { ok: true } | { ok: false; message: string } {
  let doc: TopicalMapDoc;
  try {
    const parsed = parseDoc(JSON.parse(localStorage.getItem(docKey(id)) ?? 'null'));
    if (!parsed.ok) return { ok: false, message: 'That map couldn’t be read.' };
    doc = parsed.doc;
  } catch {
    return { ok: false, message: 'That map couldn’t be read.' };
  }
  if (!stashCurrent()) return { ok: false, message: FULL };
  removeFromLibrary(id);
  switchTo(doc);
  return { ok: true };
}

export function startNewMap(): { ok: true } | { ok: false; message: string } {
  const current = useMapStore.getState().doc;
  if (!stashCurrent()) return { ok: false, message: FULL };
  switchTo({ ...createDoc(), locale: current.locale });
  return { ok: true };
}

export function duplicateCurrentMap(): { ok: true; copy: SavedMap } | { ok: false; message: string } {
  const doc = useMapStore.getState().doc;
  const now = new Date().toISOString();
  const copy: TopicalMapDoc = { ...doc, id: createId(), name: `${summary(doc).name} (copy)`, createdAt: now, updatedAt: now };
  return saveToLibrary(copy) ? { ok: true, copy: summary(copy) } : { ok: false, message: 'There isn’t room in your browser’s storage for a copy.' };
}

export function deleteSavedMap(id: string) {
  removeFromLibrary(id);
  useAuditStore.getState().forget(id);
}

/** Roughly how much of the ~5 MB browser storage this tool uses. */
export function storageUsed(): number {
  let bytes = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i)!;
      if (key.startsWith('topical-map-builder')) bytes += (key.length + (localStorage.getItem(key)?.length ?? 0)) * 2;
    }
  } catch {
    // ignore
  }
  return bytes;
}
