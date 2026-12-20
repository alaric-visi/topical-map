import { memo, useRef, useState } from 'react';
import { useSortable } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { ChevronRight, GripVertical, Loader2, MoreHorizontal } from 'lucide-react';
import {
  CONTENT_TYPE_LABELS,
  ContentType,
  INTENTS,
  INTENT_LABELS,
  INTENT_SHORT,
  IntentType,
  MAX_DEPTH,
  STATUS_COLORS,
  STATUS_LABELS,
  contentTypeForDepth,
} from './model';
import { useMapStore, useUiStore } from './store';
import { FlatItem, missingTemplateCount } from './tree-ops';
import { addTemplateClusters, deleteWithUndo, moveTopic, startPendingAfter, startPendingChild } from './actions';
import { expandWithAi, fillEmptyClustersWithAi, hasEmptyClusters } from './generation';
import { fetchKeywordData, generateBrief } from './data';
import { pillarProgress } from './audit';
import { focusRow } from './dom';
import Menu, { MenuEntry } from './Menu';
import { cn } from './utils';

export const INDENT = 20;

const rowTone: Record<ContentType, string> = {
  pillar: 'border-primary/40 bg-primary/[0.08]',
  cluster: 'border-border bg-card',
  supporting: 'border-border/50 bg-transparent',
};

const typeBadge: Record<ContentType, string> = {
  pillar: 'bg-primary/20 text-primary',
  cluster: 'bg-muted text-muted-foreground',
  supporting: 'bg-muted/50 text-muted-foreground',
};

const intentText: Record<IntentType, string> = {
  informational: 'text-blue-400',
  navigational: 'text-amber-400',
  commercial: 'text-emerald-400',
  transactional: 'text-rose-400',
};

const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();

function TitleInput({ id, initial }: { id: string; initial: string }) {
  const [draft, setDraft] = useState(initial);
  const done = useRef(false);

  const finish = (save: boolean, refocus: boolean) => {
    if (done.current) return;
    done.current = true;
    const title = draft.trim();
    if (save && title && title !== initial) useMapStore.getState().updateNode(id, { title });
    useUiStore.getState().setEditing(null);
    if (refocus) focusRow(id);
  };

  return (
    <input
      autoFocus
      value={draft}
      onChange={e => setDraft(e.target.value)}
      onFocus={e => e.currentTarget.select()}
      onBlur={() => finish(true, false)}
      onKeyDown={e => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          finish(true, true);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          finish(false, true);
        }
      }}
      onClick={stop}
      onDoubleClick={stop}
      onPointerDown={stop}
      aria-label="Topic title"
      className="min-w-0 flex-1 border-b border-primary/50 bg-transparent py-0 font-mono text-sm text-foreground outline-none"
    />
  );
}

interface RowProps {
  item: FlatItem;
  depthOverride?: number;
  invalidDrop?: boolean;
  dragDisabled: boolean;
}

function OutlineRowInner({ item, depthOverride, invalidDrop, dragDisabled }: RowProps) {
  const node = useMapStore(s => s.doc.nodes[item.id]);
  const missing = useMapStore(s => (item.depth === 0 ? missingTemplateCount(s.doc, item.id) : 0));
  const selected = useUiStore(s => s.selectedId === item.id);
  const editing = useUiStore(s => s.editingId === item.id);
  const busy = useUiStore(s => !!s.busy[item.id]);
  const aiOn = useUiStore(s => !!s.ai?.ai);
  const dataOn = useUiStore(s => !!s.ai?.data);
  const emptyClusters = useMapStore(s => (item.depth === 0 ? hasEmptyClusters(s.doc, item.id) : false));
  // A string so the selector result is stable between renders.
  const progress = useMapStore(s => {
    if (item.depth !== 0) return '';
    const p = pillarProgress(s.doc, item.id);
    return p.published ? `${p.published}/${p.total}` : '';
  });
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
    disabled: dragDisabled,
  });
  if (!node) return null;

  const depth = depthOverride ?? item.depth;
  const type = contentTypeForDepth(depth);
  const controlTab = selected ? 0 : -1;
  const ui = () => useUiStore.getState();

  const menu: MenuEntry[] = [
    { label: 'Edit details', onSelect: () => ui().select(item.id, { openPanel: true }) },
    { label: 'Rename', hint: 'F2', onSelect: () => ui().setEditing(item.id) },
    { label: 'Add topic below', hint: 'Enter', onSelect: () => startPendingAfter(item.id) },
    ...(item.depth < MAX_DEPTH ? [{ label: 'Add subtopic', onSelect: () => startPendingChild(item.id) }] : []),
    ...(aiOn && item.depth < MAX_DEPTH
      ? [
          {
            label: item.depth === 0 ? 'Add clusters with AI' : 'Add supporting articles with AI',
            disabled: busy,
            onSelect: () => void expandWithAi(item.id),
          },
        ]
      : []),
    ...(aiOn && emptyClusters
      ? [{ label: 'Fill empty clusters with AI', disabled: busy, onSelect: () => void fillEmptyClustersWithAi(item.id) }]
      : []),
    ...(item.depth === 0 && missing > 0
      ? [
          {
            label: node.childIds.length ? `Add ${missing} missing template clusters` : 'Add template clusters',
            onSelect: () => addTemplateClusters(item.id),
          },
        ]
      : []),
    ...(aiOn ? [{ label: node.brief ? 'Rewrite brief with AI' : 'Write brief with AI', disabled: busy, onSelect: () => void generateBrief(item.id, !!node.brief) }] : []),
    ...(dataOn ? [{ label: 'Fetch keyword data', onSelect: () => void fetchKeywordData([item.id]) }] : []),
    { type: 'separator' },
    { label: 'Move up', hint: 'Alt+↑', onSelect: () => moveTopic(item.id, 'up') },
    { label: 'Move down', hint: 'Alt+↓', onSelect: () => moveTopic(item.id, 'down') },
    { label: 'Indent', hint: 'Alt+→', onSelect: () => moveTopic(item.id, 'indent') },
    { label: 'Outdent', hint: 'Alt+←', onSelect: () => moveTopic(item.id, 'outdent') },
    { label: 'Show in map', onSelect: () => ui().showInMap(item.id) },
    { type: 'separator' },
    { label: 'Delete', hint: 'Del', danger: true, onSelect: () => deleteWithUndo(item.id) },
  ];

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition, paddingLeft: depth * INDENT }}
      role="treeitem"
      aria-level={depth + 1}
      aria-setsize={item.setSize}
      aria-posinset={item.index + 1}
      aria-expanded={item.hasChildren ? item.expanded : undefined}
      aria-selected={selected}
      aria-label={`${node.title}. ${CONTENT_TYPE_LABELS[type]}, ${INTENT_LABELS[node.intent]}, ${STATUS_LABELS[node.status]}`}
      tabIndex={selected ? 0 : -1}
      data-row-id={item.id}
      onClick={() => ui().select(item.id, { openPanel: true })}
      onDoubleClick={e => {
        e.preventDefault();
        ui().setEditing(item.id);
      }}
      className={cn('outline-none focus-visible:[&>div]:ring-2 focus-visible:[&>div]:ring-primary/60', isDragging && 'opacity-60')}
    >
      <div
        className={cn(
          'group flex items-center gap-1.5 rounded-md border px-1 py-1.5 transition-colors',
          rowTone[type],
          selected ? 'border-primary/70 ring-1 ring-primary/40' : 'hover:border-primary/30',
          !item.matches && 'opacity-50',
          invalidDrop && 'border-destructive/70'
        )}
      >
        <button
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          tabIndex={-1}
          type="button"
          onClick={stop}
          aria-label={`Drag to move ${node.title}`}
          title={dragDisabled ? 'Clear search and filters to drag' : 'Drag to move'}
          className={cn(
            'shrink-0 touch-none rounded p-0.5 text-muted-foreground/40 transition-colors',
            dragDisabled ? 'cursor-not-allowed' : 'cursor-grab hover:text-muted-foreground active:cursor-grabbing'
          )}
        >
          <GripVertical className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        {item.hasChildren ? (
          <button
            type="button"
            tabIndex={-1}
            onClick={e => {
              e.stopPropagation();
              ui().setCollapsed(item.id, item.expanded);
            }}
            aria-label={`${item.expanded ? 'Collapse' : 'Expand'} ${node.title}`}
            className="shrink-0 rounded p-0.5 transition-colors hover:bg-muted"
          >
            <ChevronRight
              className={cn('h-3.5 w-3.5 text-muted-foreground transition-transform duration-200', item.expanded && 'rotate-90')}
              aria-hidden="true"
            />
          </button>
        ) : (
          <span className="w-[18px] shrink-0" aria-hidden="true" />
        )}

        {editing ? (
          <TitleInput id={item.id} initial={node.title} />
        ) : (
          <span className="min-w-0 flex-1 cursor-default select-none truncate text-sm text-foreground/90">{node.title}</span>
        )}

        {busy && (
          <span className="flex shrink-0 items-center gap-1 text-[10px] text-primary" title="AI is adding topics here">
            <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden="true" />
            <span className="sr-only">AI is adding topics here</span>
          </span>
        )}

        {node.targetKeyword && !editing && (
          <span className="hidden max-w-[12rem] shrink truncate font-mono text-[10px] text-muted-foreground lg:inline" title="Target keyword">
            {node.targetKeyword}
          </span>
        )}

        <span
          className={cn(
            'hidden shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider sm:inline-block',
            typeBadge[type]
          )}
        >
          {CONTENT_TYPE_LABELS[type]}
        </span>

        <select
          value={node.intent}
          tabIndex={controlTab}
          onChange={e => useMapStore.getState().updateNode(item.id, { intent: e.target.value as IntentType })}
          onClick={stop}
          onDoubleClick={stop}
          onKeyDown={stop}
          aria-label={`Search intent for ${node.title}`}
          className={cn(
            'shrink-0 cursor-pointer appearance-none rounded bg-transparent px-1 font-mono text-[10px] font-medium focus:outline-none focus-visible:ring-1 focus-visible:ring-primary/50',
            intentText[node.intent]
          )}
        >
          {INTENTS.map(i => (
            <option key={i} value={i} className="bg-card text-foreground">
              {INTENT_SHORT[i]}
            </option>
          ))}
        </select>

        {progress && (
          <span className="hidden shrink-0 font-mono text-[10px] text-muted-foreground sm:inline" title="Published pages in this pillar">
            {progress}
            <span className="sr-only"> published</span>
          </span>
        )}

        <span
          className="h-2 w-2 shrink-0 rounded-full"
          style={{ backgroundColor: STATUS_COLORS[node.status] }}
          title={`Status: ${STATUS_LABELS[node.status]}`}
          aria-hidden="true"
        />

        <span onKeyDown={stop} className="shrink-0">
          <Menu
            label={`Actions for ${node.title}`}
            showLabel={false}
            items={menu}
            icon={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
            buttonClassName={cn(
              'rounded p-1.5 text-muted-foreground transition-opacity hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-primary/50',
              '[@media(hover:hover)]:p-0.5 [@media(hover:hover)]:opacity-0 [@media(hover:hover)]:group-hover:opacity-100 [@media(hover:hover)]:focus-visible:opacity-100 aria-expanded:opacity-100',
              selected && '[@media(hover:hover)]:opacity-100'
            )}
          />
        </span>
      </div>
    </div>
  );
}

const sameItem = (a: FlatItem, b: FlatItem) =>
  a.id === b.id &&
  a.depth === b.depth &&
  a.parentId === b.parentId &&
  a.index === b.index &&
  a.setSize === b.setSize &&
  a.hasChildren === b.hasChildren &&
  a.expanded === b.expanded &&
  a.matches === b.matches;

/** Re-renders only when this row's own position, node or state changes. */
const OutlineRow = memo(
  OutlineRowInner,
  (prev, next) =>
    sameItem(prev.item, next.item) &&
    prev.depthOverride === next.depthOverride &&
    prev.invalidDrop === next.invalidDrop &&
    prev.dragDisabled === next.dragDisabled
);

export default OutlineRow;
