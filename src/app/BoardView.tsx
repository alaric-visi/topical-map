import { useMemo, useState } from 'react';
import { DndContext, DragEndEvent, DragOverlay, DragStartEvent, PointerSensor, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core';
import { AlertTriangle, CalendarDays, User } from 'lucide-react';
import { CONTENT_TYPE_LABELS, MapNode, NodeStatus, STATUSES, STATUS_COLORS, STATUS_LABELS, contentTypeForDepth } from './model';
import { useMapStore, useUiStore } from './store';
import { flattenVisible } from './tree-ops';
import { priorityScore } from './seo';
import { REFRESH_LABELS, overallProgress, refreshReason } from './audit';
import { inputClass } from './Fields';
import { track } from './analytics';
import { cn } from './utils';

const PAGE = 50;
const OPEN_STATUSES: NodeStatus[] = ['idea', 'planned', 'briefed', 'writing'];

const today = () => new Date().toISOString().slice(0, 10);

interface Card {
  node: MapNode;
  depth: number;
  pillar: string;
  score: number | null;
}

function CardBody({ card, overlay }: { card: Card; overlay?: boolean }) {
  const { node, depth, pillar, score } = card;
  const overdue = node.publishDate && node.publishDate < today() && OPEN_STATUSES.includes(node.status);
  const refresh = refreshReason(node);
  return (
    <div className={cn('space-y-1.5 rounded-md border border-border bg-card p-2 text-xs shadow-sm', overlay && 'rotate-1 shadow-lg ring-1 ring-primary/40')}>
      <div className="flex items-start justify-between gap-2">
        <button
          type="button"
          onClick={() => useUiStore.getState().select(node.id, { openPanel: true })}
          className="text-left text-sm font-medium leading-snug text-foreground hover:underline"
        >
          {node.title}
        </button>
        {score !== null && (
          <span className="shrink-0 font-mono text-muted-foreground" title="Priority score">
            {score}
          </span>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
        <span className="rounded bg-muted px-1 py-0.5 text-[10px] font-semibold uppercase tracking-wider">{CONTENT_TYPE_LABELS[contentTypeForDepth(depth)]}</span>
        {depth > 0 && <span className="truncate">{pillar}</span>}
      </div>
      {(node.owner || node.publishDate || refresh) && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
          {node.owner && (
            <span className="flex items-center gap-1 text-muted-foreground">
              <User className="h-3 w-3" aria-hidden="true" />
              {node.owner}
            </span>
          )}
          {node.publishDate && (
            <span className={cn('flex items-center gap-1', overdue ? 'font-semibold text-destructive' : 'text-muted-foreground')}>
              <CalendarDays className="h-3 w-3" aria-hidden="true" />
              {node.publishDate}
              {overdue && <span className="sr-only"> (overdue)</span>}
            </span>
          )}
          {refresh && (
            <span className="flex items-center gap-1 text-amber-400" title={REFRESH_LABELS[refresh]}>
              <AlertTriangle className="h-3 w-3" aria-hidden="true" />
              Refresh candidate
            </span>
          )}
        </div>
      )}
    </div>
  );
}

function DraggableCard({ card }: { card: Card }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: card.node.id });
  return (
    <li ref={setNodeRef} className={cn('touch-none', isDragging && 'opacity-40')} {...listeners} {...attributes} role="listitem" tabIndex={-1}>
      <CardBody card={card} />
      <label className="mt-1 flex items-center gap-1 text-[11px] text-muted-foreground">
        <span className="sr-only">Status for {card.node.title}</span>
        <select
          value={card.node.status}
          onPointerDown={e => e.stopPropagation()}
          onChange={e => {
            useMapStore.getState().updateNode(card.node.id, { status: e.target.value as NodeStatus });
            track('board_moved', { method: 'menu' });
          }}
          className={cn(inputClass, 'h-6 py-0 text-[11px]')}
        >
          {STATUSES.map(s => (
            <option key={s} value={s} className="bg-card">
              {STATUS_LABELS[s]}
            </option>
          ))}
        </select>
      </label>
    </li>
  );
}

function Column({ status, cards }: { status: NodeStatus; cards: Card[] }) {
  const { setNodeRef, isOver } = useDroppable({ id: status });
  const [limit, setLimit] = useState(PAGE);
  const headingId = `board-col-${status}`;
  return (
    <section ref={setNodeRef} aria-labelledby={headingId} className={cn('flex w-64 shrink-0 flex-col rounded-lg border border-border bg-background/40', isOver && 'border-primary/60 bg-primary/5')}>
      <h3 id={headingId} className="flex items-center gap-2 border-b border-border px-3 py-2 text-xs font-semibold">
        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: STATUS_COLORS[status] }} aria-hidden="true" />
        {STATUS_LABELS[status]}
        <span className="ml-auto font-mono font-normal text-muted-foreground">{cards.length}</span>
      </h3>
      <ul className="flex-1 space-y-2 overflow-y-auto p-2" role="list">
        {cards.slice(0, limit).map(c => (
          <DraggableCard key={c.node.id} card={c} />
        ))}
        {cards.length === 0 && <li className="px-1 py-4 text-center text-[11px] text-muted-foreground">Nothing here</li>}
      </ul>
      {cards.length > limit && (
        <button type="button" onClick={() => setLimit(cards.length)} className="border-t border-border px-3 py-2 text-xs text-primary hover:underline">
          Show all {cards.length}
        </button>
      )}
    </section>
  );
}

export default function BoardView() {
  const doc = useMapStore(s => s.doc);
  const filters = useUiStore(s => s.filters);
  const [pillar, setPillar] = useState('all');
  const [owner, setOwner] = useState('all');
  const [dragging, setDragging] = useState<string | null>(null);
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const cards = useMemo(() => {
    const items = flattenVisible(doc, {}, filters);
    const pillarOf = (n: MapNode): MapNode => (n.parentId && doc.nodes[n.parentId] ? pillarOf(doc.nodes[n.parentId]) : n);
    return items.map(i => {
      const node = doc.nodes[i.id];
      const p = pillarOf(node);
      return { node, depth: i.depth, pillar: p.title, pillarId: p.id, score: priorityScore(node) };
    });
  }, [doc, filters]);

  const owners = useMemo(() => [...new Set(cards.map(c => c.node.owner).filter(Boolean))].sort(), [cards]);
  const shown = cards.filter(c => (pillar === 'all' || c.pillarId === pillar) && (owner === 'all' || (owner === '' ? !c.node.owner : c.node.owner === owner)));
  const byStatus = (status: NodeStatus) =>
    shown
      .filter(c => c.node.status === status)
      .sort((a, b) => (a.node.publishDate || '9999').localeCompare(b.node.publishDate || '9999') || (b.score ?? -1) - (a.score ?? -1));
  const progress = overallProgress(doc);

  const onDragStart = (e: DragStartEvent) => setDragging(String(e.active.id));
  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null);
    const id = String(e.active.id);
    const to = e.over?.id as NodeStatus | undefined;
    if (to && doc.nodes[id] && doc.nodes[id].status !== to) {
      useMapStore.getState().updateNode(id, { status: to });
      track('board_moved', { method: 'drag' });
    }
  };
  const active = dragging ? cards.find(c => c.node.id === dragging) : undefined;

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-2 text-xs">
        <label className="flex items-center gap-1.5">
          Pillar
          <select value={pillar} onChange={e => setPillar(e.target.value)} className={cn(inputClass, 'w-auto max-w-[14rem]')}>
            <option value="all" className="bg-card">
              All pillars
            </option>
            {doc.rootIds.map(id => (
              <option key={id} value={id} className="bg-card">
                {doc.nodes[id]?.title}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5">
          Owner
          <select value={owner} onChange={e => setOwner(e.target.value)} className={cn(inputClass, 'w-auto')}>
            <option value="all" className="bg-card">
              Anyone
            </option>
            <option value="" className="bg-card">
              Unassigned
            </option>
            {owners.map(o => (
              <option key={o} value={o} className="bg-card">
                {o}
              </option>
            ))}
          </select>
        </label>
        <span className="ml-auto text-muted-foreground" role="status">
          {progress.published} of {progress.total} published
        </span>
        <div
          className="h-1.5 w-32 overflow-hidden rounded-full bg-muted"
          role="progressbar"
          aria-label="Published pages"
          aria-valuemin={0}
          aria-valuemax={progress.total}
          aria-valuenow={progress.published}
        >
          <div className="h-full bg-primary" style={{ width: `${progress.total ? (progress.published / progress.total) * 100 : 0}%` }} />
        </div>
      </div>
      <DndContext sensors={sensors} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
        <div className="flex min-h-0 flex-1 gap-3 overflow-x-auto p-4">
          {STATUSES.map(s => (
            <Column key={s} status={s} cards={byStatus(s)} />
          ))}
        </div>
        <DragOverlay>{active ? <CardBody card={active} overlay /> : null}</DragOverlay>
      </DndContext>
    </div>
  );
}
