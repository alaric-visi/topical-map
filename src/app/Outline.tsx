import { KeyboardEvent, ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Announcements,
  DndContext,
  DragOverlay,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
} from '@dnd-kit/core';
import { SortableContext, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { GripVertical, Plus } from 'lucide-react';
import { MAX_DEPTH, TopicalMapDoc, contentTypeForDepth } from './model';
import { Pending, useMapStore, useUiStore } from './store';
import {
  FlatItem,
  collectSubtree,
  filtersActive,
  flattenVisible,
  getDepth,
  getProjection,
  resolveDrop,
  siblingIds,
  subtreeHeight,
} from './tree-ops';
import { deleteWithUndo, explainBlockedMove, moveTopic, startPendingAfter, startPendingRoot } from './actions';
import { focusRow, isEditableTarget } from './dom';
import { parseImport } from './io';
import { plural } from './text';
import { track } from './analytics';
import OutlineRow, { INDENT } from './OutlineRow';

// ---------------------------------------------------------------------------
// The typing row: type a topic, Enter to add it and start the next one.
// ---------------------------------------------------------------------------

function PendingRow({ pending, depth }: { pending: Pending; depth: number }) {
  const [draft, setDraft] = useState('');
  const draftRef = useRef('');
  const inputRef = useRef<HTMLInputElement>(null);
  const closed = useRef(false);
  const type = contentTypeForDepth(depth);

  // Moving this row (Tab, Shift+Tab, Enter) can blur it, so re-focus after each move.
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [pending]);

  const set = (v: string) => {
    draftRef.current = v;
    setDraft(v);
  };

  const insert = (): string | null => {
    const title = draftRef.current.trim();
    if (!title) return null;
    const [id] = useMapStore.getState().insertItems(pending.parentId, pending.index, [{ title, children: [] }]);
    track('topic_added', { level: depth + 1 });
    return id ?? null;
  };

  const close = (focusId: string | null) => {
    if (closed.current) return;
    closed.current = true;
    useUiStore.getState().setPending(null);
    if (focusId) {
      useUiStore.getState().select(focusId);
      focusRow(focusId);
    }
  };

  const neighbour = (): string | null => {
    const { doc } = useMapStore.getState();
    return siblingIds(doc, pending.parentId)[pending.index - 1] ?? pending.parentId;
  };

  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    const ui = useUiStore.getState();
    const { doc } = useMapStore.getState();
    if (e.key === 'Enter') {
      e.preventDefault();
      const id = insert();
      if (!id) return close(neighbour());
      set('');
      ui.select(id);
      ui.setPending({ parentId: pending.parentId, index: pending.index + 1 });
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      const id = insert();
      close(id ?? neighbour());
    } else if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      const prev = siblingIds(doc, pending.parentId)[pending.index - 1];
      if (!prev || depth + 1 > MAX_DEPTH) return explainBlockedMove('indent');
      ui.setCollapsed(prev, false);
      ui.setPending({ parentId: prev, index: doc.nodes[prev].childIds.length });
    } else if (e.key === 'Tab' && e.shiftKey) {
      e.preventDefault();
      if (!pending.parentId) return explainBlockedMove('outdent');
      const parent = doc.nodes[pending.parentId];
      ui.setPending({ parentId: parent.parentId, index: siblingIds(doc, parent.parentId).indexOf(parent.id) + 1 });
    } else if (e.key === 'Backspace' && draftRef.current === '') {
      e.preventDefault();
      close(neighbour());
    }
  };

  const onBlur = () => {
    // Wait a tick: if focus comes straight back (the row moved), keep going.
    window.setTimeout(() => {
      if (closed.current || document.activeElement === inputRef.current) return;
      insert();
      close(null);
    }, 0);
  };

  return (
    <div role="treeitem" aria-level={depth + 1} aria-selected={false} style={{ paddingLeft: depth * INDENT }}>
      <div className="flex items-center gap-1.5 rounded-md border border-dashed border-primary/50 px-1 py-1.5">
        <Plus className="ml-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden="true" />
        <input
          ref={inputRef}
          value={draft}
          onChange={e => set(e.target.value)}
          onKeyDown={onKeyDown}
          onBlur={onBlur}
          aria-label={`New ${type} topic`}
          aria-describedby="pending-help"
          placeholder={`New ${type} topic`}
          className="min-w-0 flex-1 bg-transparent font-mono text-sm text-foreground outline-none placeholder:text-muted-foreground/50"
        />
        <span id="pending-help" className="hidden shrink-0 text-[10px] text-muted-foreground/70 md:inline">
          Enter to add, Tab to indent, Esc to finish
        </span>
      </div>
    </div>
  );
}

function pendingSlot(doc: TopicalMapDoc, items: FlatItem[], pending: Pending): { at: number; depth: number } {
  const depth = pending.parentId ? getDepth(doc, pending.parentId) + 1 : 0;
  const prevId = siblingIds(doc, pending.parentId)[pending.index - 1];
  if (prevId) {
    const i = items.findIndex(it => it.id === prevId);
    if (i < 0) return { at: items.length, depth };
    let at = i + 1;
    while (at < items.length && items[at].depth > items[i].depth) at++;
    return { at, depth };
  }
  if (pending.parentId) {
    const i = items.findIndex(it => it.id === pending.parentId);
    return { at: i < 0 ? items.length : i + 1, depth };
  }
  return { at: 0, depth };
}

// ---------------------------------------------------------------------------
// The outline
// ---------------------------------------------------------------------------

function DragPreview({ id }: { id: string }) {
  const doc = useMapStore(s => s.doc);
  const node = doc.nodes[id];
  if (!node) return null;
  const below = collectSubtree(doc, id).length - 1;
  return (
    <div className="flex items-center gap-2 rounded-md border border-primary/60 bg-card px-2 py-1.5 text-sm text-foreground shadow-2xl">
      <GripVertical className="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
      <span className="max-w-[20rem] truncate">{node.title}</span>
      {below > 0 && <span className="rounded bg-muted px-1.5 text-[10px] text-muted-foreground">+{below}</span>}
    </div>
  );
}

interface DragState {
  activeId: string;
  overId: string | null;
  offsetX: number;
}

export default function Outline({ emptyState }: { emptyState: ReactNode }) {
  const doc = useMapStore(s => s.doc);
  const collapsed = useUiStore(s => s.collapsed);
  const filters = useUiStore(s => s.filters);
  const pending = useUiStore(s => s.pending);
  const selectedId = useUiStore(s => s.selectedId);
  const [drag, setDrag] = useState<DragState | null>(null);
  const filtering = filtersActive(filters);

  const items = useMemo(
    () => flattenVisible(doc, collapsed, filters, drag?.activeId),
    [doc, collapsed, filters, drag?.activeId]
  );
  const ids = useMemo(() => items.map(i => i.id), [items]);
  const projection =
    drag && drag.overId
      ? getProjection(items, drag.activeId, drag.overId, drag.offsetX, INDENT, subtreeHeight(doc, drag.activeId))
      : null;

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const title = (id: unknown) => doc.nodes[String(id)]?.title ?? 'topic';
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${title(active.id)}.`,
    onDragOver: ({ active, over }) => (over ? `${title(active.id)} is over ${title(over.id)}.` : `${title(active.id)} is no longer over a topic.`),
    onDragEnd: ({ active, over }) => (over ? `${title(active.id)} was dropped.` : `${title(active.id)} was put back.`),
    onDragCancel: ({ active }) => `Moving ${title(active.id)} was cancelled.`,
  };

  const selectedVisible = items.some(i => i.id === selectedId);

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (isEditableTarget(e.target) || e.defaultPrevented) return;
    const ui = useUiStore.getState();
    const idx = items.findIndex(i => i.id === ui.selectedId);
    const cur = idx >= 0 ? items[idx] : undefined;
    const go = (i: number) => {
      const it = items[Math.max(0, Math.min(i, items.length - 1))];
      if (it) {
        ui.select(it.id);
        focusRow(it.id);
      }
    };
    const move = (kind: 'up' | 'down' | 'indent' | 'outdent') => {
      if (!cur) return;
      if (filtering) {
        ui.showToast({ message: 'Clear search and filters to move topics.', duration: 2500 });
        return;
      }
      if (moveTopic(cur.id, kind)) focusRow(cur.id);
    };

    let handled = true;
    switch (e.key) {
      case 'ArrowDown':
        if (e.altKey) move('down');
        else go(idx + 1);
        break;
      case 'ArrowUp':
        if (e.altKey) move('up');
        else go(idx < 0 ? 0 : idx - 1);
        break;
      case 'ArrowRight':
        if (e.altKey) move('indent');
        else if (!cur) go(0);
        else if (cur.hasChildren && !cur.expanded) ui.setCollapsed(cur.id, false);
        else if (cur.hasChildren) go(idx + 1);
        break;
      case 'ArrowLeft':
        if (e.altKey) move('outdent');
        else if (cur?.hasChildren && cur.expanded && !filtering) ui.setCollapsed(cur.id, true);
        else if (cur?.parentId) {
          ui.select(cur.parentId);
          focusRow(cur.parentId);
        }
        break;
      case 'Home':
        go(0);
        break;
      case 'End':
        go(items.length - 1);
        break;
      case 'Enter':
        if (cur) startPendingAfter(cur.id);
        else startPendingRoot();
        break;
      case 'F2':
        if (cur) ui.setEditing(cur.id);
        break;
      case ' ':
        if (cur) ui.select(cur.id, { openPanel: true });
        break;
      case 'Delete':
      case 'Backspace':
        if (cur && !e.metaKey && !e.ctrlKey) {
          deleteWithUndo(cur.id);
          const next = useUiStore.getState().selectedId;
          if (next) focusRow(next);
        }
        break;
      default:
        handled = false;
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const onPaste = (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (isEditableTarget(e.target)) return;
    const text = e.clipboardData.getData('text/plain');
    if (!text.trim()) return;
    const result = parseImport(text);
    if (!result.ok) return;
    e.preventDefault();
    const { doc: current } = useMapStore.getState();
    const sel = useUiStore.getState().selectedId;
    const anchor = sel ? current.nodes[sel] : undefined;
    const parentId = anchor ? anchor.parentId : null;
    const index = anchor ? siblingIds(current, parentId).indexOf(anchor.id) + 1 : current.rootIds.length;
    const added = useMapStore.getState().insertItems(parentId, index, result.items);
    if (!added.length) return;
    track('outline_pasted', { topics: result.count });
    useUiStore.getState().showToast({
      message: `Added ${plural(result.count, 'topic')} from the clipboard.`,
      actionLabel: 'Undo',
      onAction: () => added.forEach(id => useMapStore.getState().deleteNode(id)),
    });
  };

  // Keep the selected row in view when selection changes from elsewhere (the map, search).
  useEffect(() => {
    if (!selectedId) return;
    const el = Array.from(document.querySelectorAll<HTMLElement>('[data-row-id]')).find(r => r.dataset.rowId === selectedId);
    el?.scrollIntoView?.({ block: 'nearest' });
  }, [selectedId]);

  if (doc.rootIds.length === 0 && !pending) return <>{emptyState}</>;

  const slot = pending ? pendingSlot(doc, items, pending) : null;
  const rows: ReactNode[] = [];
  items.forEach((item, i) => {
    if (pending && slot && slot.at === i) rows.push(<PendingRow key="__pending" pending={pending} depth={slot.depth} />);
    const isActive = drag?.activeId === item.id;
    rows.push(
      <OutlineRow
        key={item.id}
        item={item}
        depthOverride={isActive && projection ? projection.depth : undefined}
        invalidDrop={isActive && projection ? !projection.valid : undefined}
        dragDisabled={filtering}
      />
    );
  });
  if (pending && slot && slot.at >= items.length) {
    rows.push(<PendingRow key="__pending" pending={pending} depth={slot.depth} />);
  }

  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      accessibility={{ announcements }}
      onDragStart={({ active }) => {
        useUiStore.getState().setPending(null);
        setDrag({ activeId: String(active.id), overId: String(active.id), offsetX: 0 });
      }}
      onDragMove={({ delta }) => {
        const offsetX = Math.round(delta.x / INDENT) * INDENT;
        setDrag(d => (d && d.offsetX !== offsetX ? { ...d, offsetX } : d));
      }}
      onDragOver={({ over }) => setDrag(d => (d ? { ...d, overId: over ? String(over.id) : null } : d))}
      onDragEnd={({ active, over, delta }) => {
        const activeId = String(active.id);
        if (over) {
          const p = getProjection(items, activeId, String(over.id), delta.x, INDENT, subtreeHeight(doc, activeId));
          if (p?.valid) {
            const target = resolveDrop(items, activeId, String(over.id), p);
            if (useMapStore.getState().moveAfter(activeId, target.parentId, target.afterId)) {
              if (target.parentId) useUiStore.getState().setCollapsed(target.parentId, false);
              useUiStore.getState().select(activeId);
              track('topic_dragged', { level: p.depth + 1 });
            }
          } else if (p && !p.valid) {
            useUiStore.getState().showToast({
              message: 'That branch can’t go there: topics nest three levels deep at most.',
              duration: 3500,
            });
          }
        }
        setDrag(null);
      }}
      onDragCancel={() => setDrag(null)}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <div
          role="tree"
          aria-label="Topical map outline"
          aria-describedby="outline-help"
          tabIndex={selectedVisible ? -1 : 0}
          onFocus={e => {
            if (e.target === e.currentTarget && items[0]) {
              useUiStore.getState().select(items[0].id);
              focusRow(items[0].id);
            }
          }}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
          className="space-y-0.5 rounded-md outline-none focus-visible:ring-1 focus-visible:ring-primary/50"
        >
          {rows}
        </div>
      </SortableContext>
      <p id="outline-help" className="sr-only">
        Arrow keys move between topics. Enter adds a topic below, F2 renames, Space opens details, Delete removes. Alt with arrow keys moves and indents. Press question mark for all shortcuts.
      </p>
      {filtering && items.length === 0 && (
        <p className="py-8 text-center text-sm text-muted-foreground">
          No topics match.{' '}
          <button onClick={() => useUiStore.getState().clearFilters()} className="font-semibold text-primary hover:underline">
            Clear search and filters
          </button>
        </p>
      )}
      {!pending && (
        <button
          onClick={startPendingRoot}
          className="mt-2 flex w-full items-center gap-2 rounded-md border border-dashed border-border/60 px-2 py-1.5 text-left font-mono text-sm text-muted-foreground transition-colors hover:border-primary/40 hover:text-foreground"
        >
          <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          Add a pillar topic
        </button>
      )}
      {typeof document !== 'undefined' &&
        createPortal(<DragOverlay dropAnimation={null}>{drag ? <DragPreview id={drag.activeId} /> : null}</DragOverlay>, document.body)}
    </DndContext>
  );
}
