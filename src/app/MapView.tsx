import { PointerEvent as ReactPointerEvent, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { hierarchy, tree, HierarchyPointNode } from 'd3-hierarchy';
import { zoom, zoomIdentity, ZoomBehavior, ZoomTransform } from 'd3-zoom';
import { select } from 'd3-selection';
import { Download, Maximize2, Minus, Plus, RotateCcw } from 'lucide-react';
import {
  INTENTS,
  INTENT_COLORS,
  INTENT_LABELS,
  MapNode,
  SECTIONS,
  SECTION_COLORS,
  SECTION_LABELS,
  STATUSES,
  STATUS_COLORS,
  STATUS_LABELS,
  TopicalMapDoc,
} from './model';
import { ColorBy, useMapStore, useUiStore } from './store';
import { filtersActive, nodeMatches } from './tree-ops';
import { downloadBlob, downloadText } from './dom';
import { exportFileName } from './io';
import { track } from './analytics';
import Menu from './Menu';

const ROOT_ID = '__root__';
const LABEL_COLOR = '#fcfdff';
const LABEL_MUTED = '#a1a4a5';
const HALO_COLOR = '#000000';
const PILL_BG = '#0d0d10';
const PILL_BORDER = 'rgba(255, 255, 255, 0.14)';
const EXPORT_BACKGROUND = '#08080a';
const FONT = 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
const RING_GAP = 128;

interface Datum {
  id: string;
  title: string;
  node?: MapNode;
  children: Datum[];
}

interface Pos {
  x: number;
  y: number;
}

const FONT_SIZE = [13.5, 12.5, 11.5, 10.5];
const BASE_RADIUS = [14, 10, 7, 4.5];
const MAX_LABEL = [32, 26, 26, 30];

function truncate(s: string, max: number) {
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function colorFor(node: MapNode, by: ColorBy): string {
  if (by === 'status') return STATUS_COLORS[node.status];
  if (by === 'section') return SECTION_COLORS[node.section];
  return INTENT_COLORS[node.intent];
}

function radiusFor(depth: number, volume?: number | null): number {
  const base = BASE_RADIUS[Math.min(depth, 3)];
  return volume ? base + Math.min(7, Math.sqrt(volume) / 14) : base;
}

const toCartesian = (p: HierarchyPointNode<Datum>): Pos => ({
  x: p.y * Math.sin(p.x),
  y: -p.y * Math.cos(p.x),
});

function buildLayout(doc: TopicalMapDoc) {
  const toDatum = (id: string): Datum => {
    const n = doc.nodes[id];
    return { id, title: n.title, node: n, children: n.childIds.filter(c => doc.nodes[c]).map(toDatum) };
  };
  const rootDatum: Datum = {
    id: ROOT_ID,
    title: doc.centralEntity || doc.name || 'Your site',
    children: doc.rootIds.filter(id => doc.nodes[id]).map(toDatum),
  };
  const root = hierarchy(rootDatum, d => d.children);
  const leaves = root.leaves().length;
  const radius = Math.max(root.height * RING_GAP, (leaves * 42) / (2 * Math.PI), 220);

  // If there is only 1 pillar, center it and spread its clusters across the full 360° ring.
  const singlePillar = root.children?.length === 1;
  const laidOut = tree<Datum>()
    .size([2 * Math.PI, radius])
    .separation((a, b) => (a.parent === b.parent ? 1 : 1.7) / Math.max(a.depth, 1))(root);

  const nodes = laidOut.descendants();
  const links = laidOut.links();
  const basePositions: Record<string, Pos> = {};

  for (const p of nodes) {
    if (singlePillar && p.data.id === ROOT_ID) {
      basePositions[p.data.id] = { x: 0, y: 0 };
    } else if (singlePillar && p.depth === 1) {
      basePositions[p.data.id] = { x: 0, y: 0 };
    } else {
      basePositions[p.data.id] = toCartesian(p);
    }
  }

  // Filter out the hidden root when singlePillar is active so the pillar itself sits at center.
  const visibleNodes = singlePillar ? nodes.filter(p => p.data.id !== ROOT_ID) : nodes;
  const visibleLinks = singlePillar ? links.filter(l => l.source.data.id !== ROOT_ID) : links;

  return { nodes: visibleNodes, links: visibleLinks, basePositions, singlePillar };
}

/** Smooth curved edge between any two points (works seamlessly during live node dragging). */
function edgePath(a: Pos, b: Pos): string {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const mx = (a.x + b.x) / 2;
  const my = (a.y + b.y) / 2;
  const dist = Math.hypot(dx, dy) || 1;
  const pull = Math.min(28, dist * 0.14);
  const nx = -dy / dist;
  const ny = dx / dist;
  return `M ${a.x} ${a.y} Q ${mx + nx * pull} ${my + ny * pull} ${b.x} ${b.y}`;
}

function estimateLabelWidth(text: string, fontSize: number): number {
  return Math.max(36, text.length * fontSize * 0.56 + 14);
}

function Legend({ colorBy }: { colorBy: ColorBy }) {
  const entries: [string, string][] =
    colorBy === 'status'
      ? STATUSES.map(s => [STATUS_COLORS[s], STATUS_LABELS[s]])
      : colorBy === 'section'
        ? SECTIONS.map(s => [SECTION_COLORS[s], SECTION_LABELS[s]])
        : INTENTS.map(i => [INTENT_COLORS[i], INTENT_LABELS[i]]);
  return (
    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground" aria-label="Colour key">
      {entries.map(([color, label]) => (
        <li key={label} className="flex items-center gap-1.5">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
          {label}
        </li>
      ))}
    </ul>
  );
}

const toolButton =
  'inline-flex items-center gap-1 rounded-md border border-border bg-card p-1.5 text-muted-foreground transition-all hover:border-white/20 hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-primary/50';

interface DragState {
  id: string;
  startClientX: number;
  startClientY: number;
  startPos: Pos;
  moved: boolean;
}

export default function MapView() {
  const doc = useMapStore(s => s.doc);
  const filters = useUiStore(s => s.filters);
  const selectedId = useUiStore(s => s.selectedId);
  const colorBy = useUiStore(s => s.colorBy);
  const mapFocus = useUiStore(s => s.mapFocus);

  const containerRef = useRef<HTMLDivElement>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const zoomRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const [size, setSize] = useState({ w: 0, h: 0 });
  const [transform, setTransform] = useState<ZoomTransform>(zoomIdentity);
  const [offsets, setOffsets] = useState<Record<string, Pos>>({});
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const layout = useMemo(() => buildLayout(doc), [doc]);
  const filtering = filtersActive(filters);
  const hasCustomPositions = Object.keys(offsets).length > 0;

  // Resolve current position for any node (base radial layout + user drag offset).
  const positions = useMemo(() => {
    const out: Record<string, Pos> = {};
    for (const p of layout.nodes) {
      const base = layout.basePositions[p.data.id] ?? { x: 0, y: 0 };
      const off = offsets[p.data.id];
      out[p.data.id] = off ? { x: base.x + off.x, y: base.y + off.y } : base;
    }
    return out;
  }, [layout, offsets]);

  // Adjacency map for knowledge-graph hover highlighting.
  const neighbors = useMemo(() => {
    const map = new Map<string, Set<string>>();
    const add = (a: string, b: string) => {
      if (!map.has(a)) map.set(a, new Set());
      if (!map.has(b)) map.set(b, new Set());
      map.get(a)!.add(b);
      map.get(b)!.add(a);
    };
    for (const l of layout.links) add(l.source.data.id, l.target.data.id);
    for (const link of doc.links) {
      if (positions[link.from] && positions[link.to]) add(link.from, link.to);
    }
    return map;
  }, [layout.links, doc.links, positions]);

  const computeBounds = useCallback(() => {
    let minX = -100;
    let maxX = 100;
    let minY = -100;
    let maxY = 100;
    for (const p of layout.nodes) {
      const pos = positions[p.data.id];
      if (!pos) continue;
      const r = radiusFor(p.depth, p.data.node?.metrics?.volume);
      const level = Math.min(layout.singlePillar ? Math.max(0, p.depth - 1) : p.depth, 3);
      const label = truncate(p.data.title, MAX_LABEL[level]);
      const lw = estimateLabelWidth(label, FONT_SIZE[level]) / 2;
      minX = Math.min(minX, pos.x - Math.max(r + 12, lw));
      maxX = Math.max(maxX, pos.x + Math.max(r + 12, lw));
      minY = Math.min(minY, pos.y - r - 16);
      maxY = Math.max(maxY, pos.y + r + 30);
    }
    return {
      minX: minX - 24,
      maxX: maxX + 24,
      minY: minY - 24,
      maxY: maxY + 24,
      width: maxX - minX + 48,
      height: maxY - minY + 48,
      cx: (minX + maxX) / 2,
      cy: (minY + maxY) / 2,
    };
  }, [layout, positions]);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const behaviour = zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.15, 4])
      .filter(e => !e.target?.closest?.('[data-map-node]'))
      .on('zoom', e => setTransform(e.transform));
    zoomRef.current = behaviour;
    select(svg).call(behaviour).on('dblclick.zoom', null);
    return () => {
      select(svg).on('.zoom', null);
    };
  }, []);

  const fit = useCallback(() => {
    const svg = svgRef.current;
    const behaviour = zoomRef.current;
    if (!svg || !behaviour) return;
    const rect = containerRef.current?.getBoundingClientRect() ?? svg.getBoundingClientRect();
    const width = rect.width;
    const height = rect.height;
    if (!width || !height) return;
    const bounds = computeBounds();
    const scale = Math.min(1.6, Math.max(0.25, Math.min(width / bounds.width, height / bounds.height) * 0.94));
    select(svg).call(
      behaviour.transform,
      zoomIdentity.translate(width / 2 - bounds.cx * scale, height / 2 - bounds.cy * scale).scale(scale)
    );
  }, [computeBounds]);

  const zoomBy = (k: number) => {
    if (svgRef.current && zoomRef.current) select(svgRef.current).call(zoomRef.current.scaleBy, k);
  };

  // Measure exact remaining viewport height down to the footer so the map fills the screen cleanly.
  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const footer = document.querySelector('footer');
      const footerH = footer ? footer.getBoundingClientRect().height : 28;
      const availableH = Math.max(240, Math.floor(window.innerHeight - rect.top - footerH));
      const availableW = Math.floor(rect.width);
      if (availableW > 0 && availableH > 0) {
        setSize(prev => (prev.w === availableW && prev.h === availableH ? prev : { w: availableW, h: availableH }));
      }
    };
    measure();
    window.addEventListener('resize', measure);
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure);
      ro.observe(el.parentElement ?? el);
    }
    return () => {
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, []);

  // Auto-fit once on mount / size change / doc change (never snaps back while dragging nodes).
  const initialFitDoneRef = useRef(false);
  useLayoutEffect(() => {
    if (size.w > 0 && size.h > 0 && !initialFitDoneRef.current) {
      initialFitDoneRef.current = true;
      fit();
    }
  }, [size.w, size.h, fit]);

  // Refit when viewport size changes significantly.
  useEffect(() => {
    if (size.w > 0 && size.h > 0 && !hasCustomPositions) fit();
  }, [size.w, size.h, hasCustomPositions, fit]);

  // Centre on a topic when someone chooses "Show in map".
  useEffect(() => {
    if (!mapFocus) return;
    const svg = svgRef.current;
    const behaviour = zoomRef.current;
    const pos = positions[mapFocus.id];
    if (!svg || !behaviour || !pos) return;
    const rect = containerRef.current?.getBoundingClientRect() ?? svg.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const k = 1.35;
    select(svg).call(behaviour.transform, zoomIdentity.translate(rect.width / 2 - pos.x * k, rect.height / 2 - pos.y * k).scale(k));
  }, [mapFocus, positions]);

  // Global pointer listeners for smooth 60fps node dragging.
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const d = dragRef.current;
      if (!d) return;
      const dxScreen = e.clientX - d.startClientX;
      const dyScreen = e.clientY - d.startClientY;
      if (!d.moved && Math.hypot(dxScreen, dyScreen) < 4) return;
      d.moved = true;
      const base = layout.basePositions[d.id] ?? { x: 0, y: 0 };
      const nextX = d.startPos.x + dxScreen / transform.k - base.x;
      const nextY = d.startPos.y + dyScreen / transform.k - base.y;
      setOffsets(prev => ({ ...prev, [d.id]: { x: nextX, y: nextY } }));
    };
    const onUp = () => {
      const d = dragRef.current;
      if (!d) return;
      dragRef.current = null;
      setDraggingId(null);
      if (!d.moved && d.id !== ROOT_ID) {
        useUiStore.getState().select(d.id, { openPanel: true });
      }
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [layout.basePositions, transform.k]);

  const startNodeDrag = (e: ReactPointerEvent<SVGGElement>, id: string) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const pos = positions[id] ?? { x: 0, y: 0 };
    dragRef.current = {
      id,
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPos: pos,
      moved: false,
    };
    setDraggingId(id);
  };

  const resetLayout = () => {
    setOffsets({});
    window.requestAnimationFrame(() => fit());
  };

  const buildExportSvg = (): string | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const b = computeBounds();
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('viewBox', `${b.minX} ${b.minY} ${b.width} ${b.height}`);
    clone.setAttribute('width', String(Math.round(b.width)));
    clone.setAttribute('height', String(Math.round(b.height)));
    clone.removeAttribute('class');
    clone.removeAttribute('style');
    clone.querySelector('[data-zoom-layer]')?.removeAttribute('transform');
    clone.querySelectorAll('[data-selection-ring]').forEach(el => el.remove());
    clone.querySelector('[data-dot-grid]')?.remove();
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bg.setAttribute('x', String(b.minX));
    bg.setAttribute('y', String(b.minY));
    bg.setAttribute('width', String(b.width));
    bg.setAttribute('height', String(b.height));
    bg.setAttribute('fill', EXPORT_BACKGROUND);
    clone.insertBefore(bg, clone.firstChild);
    return new XMLSerializer().serializeToString(clone);
  };

  const exportSvg = () => {
    const text = buildExportSvg();
    if (!text) return;
    downloadText(text, exportFileName(doc, 'svg'), 'image/svg+xml');
    track('map_exported', { format: 'svg' });
  };

  const exportPng = () => {
    const text = buildExportSvg();
    if (!text) return;
    const b = computeBounds();
    const maxDim = 4096;
    const ratio = Math.min(2, maxDim / Math.max(b.width, b.height));
    const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml;charset=utf-8' }));
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(b.width * ratio);
      canvas.height = Math.round(b.height * ratio);
      canvas.getContext('2d')?.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob(blob => {
        if (blob) downloadBlob(blob, exportFileName(doc, 'png'));
      }, 'image/png');
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      useUiStore.getState().showToast({ message: 'The PNG could not be created. Try the SVG download instead.', tone: 'warning' });
    };
    img.src = url;
    track('map_exported', { format: 'png' });
  };

  const activeFocusId = hoveredId ?? draggingId;
  const activeNeighbors = activeFocusId ? neighbors.get(activeFocusId) : undefined;
  const isNodeDimmed = (id: string, node?: MapNode) => {
    if (activeFocusId && id !== activeFocusId && !activeNeighbors?.has(id)) return true;
    if (filtering && node && !nodeMatches(node, filters)) return true;
    return false;
  };

  const gridStep = Math.max(24, 32 * transform.k);
  const gridX = ((transform.x % gridStep) + gridStep) % gridStep;
  const gridY = ((transform.y % gridStep) + gridStep) % gridStep;

  return (
    <div className="flex h-full min-h-0 flex-1 flex-col bg-background">
      <div className="flex flex-wrap items-center gap-2 border-b border-border bg-panel/60 px-4 py-2 flex-shrink-0">
        <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
          Colour by
          <select
            value={colorBy}
            onChange={e => useUiStore.getState().setColorBy(e.target.value as ColorBy)}
            className="rounded-md border border-input bg-card px-2 py-1 text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary/50"
          >
            <option value="intent">Search intent</option>
            <option value="status">Status</option>
            <option value="section">Section</option>
          </select>
        </label>
        <Legend colorBy={colorBy} />
        <div className="ml-auto flex items-center gap-1">
          {hasCustomPositions && (
            <button
              type="button"
              onClick={resetLayout}
              aria-label="Reset node positions"
              title="Reset layout"
              className={toolButton + ' px-2 text-xs'}
            >
              <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Reset</span>
            </button>
          )}
          <button type="button" onClick={() => zoomBy(1.3)} aria-label="Zoom in" title="Zoom in" className={toolButton}>
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button type="button" onClick={() => zoomBy(1 / 1.3)} aria-label="Zoom out" title="Zoom out" className={toolButton}>
            <Minus className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <button type="button" onClick={fit} aria-label="Fit map to screen" title="Fit to screen" className={toolButton}>
            <Maximize2 className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
          <Menu
            label="Download map image"
            showLabel={false}
            icon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
            buttonClassName={toolButton}
            items={[
              { label: 'SVG (scales cleanly)', onSelect: exportSvg },
              { label: 'PNG image', onSelect: exportPng },
            ]}
          />
        </div>
      </div>

      <div
        ref={containerRef}
        className="relative flex-1 min-h-0 w-full overflow-hidden"
        style={size.h ? { height: `${size.h}px`, minHeight: `${size.h}px` } : undefined}
      >
        <svg
          ref={svgRef}
          width={size.w || undefined}
          height={size.h || undefined}
          className="block cursor-grab touch-none select-none active:cursor-grabbing"
          role="group"
          aria-label="Interactive knowledge graph of all topics. Drag nodes to rearrange, scroll to zoom, or click a topic to edit it."
          style={{ color: LABEL_COLOR, width: size.w ? `${size.w}px` : '100%', height: size.h ? `${size.h}px` : '100%' }}
        >
          <defs>
            <pattern
              id="kg-dot-grid"
              x={gridX}
              y={gridY}
              width={gridStep}
              height={gridStep}
              patternUnits="userSpaceOnUse"
            >
              <circle cx={1} cy={1} r={1} fill="rgba(255, 255, 255, 0.085)" />
            </pattern>
            <filter id="kg-node-glow" x="-60%" y="-60%" width="220%" height="220%">
              <feGaussianBlur stdDeviation="4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
          </defs>

          {/* Subtle graph dot grid */}
          <rect data-dot-grid="" width="100%" height="100%" fill="url(#kg-dot-grid)" pointerEvents="none" />

          <g data-zoom-layer="" transform={transform.toString()} fontFamily={FONT}>
            {/* Subtle concentric guide rings around origin */}
            <g fill="none" stroke="rgba(255, 255, 255, 0.045)" strokeDasharray="3 6" pointerEvents="none">
              <circle r={RING_GAP} />
              <circle r={RING_GAP * 2} />
            </g>

            {/* Hierarchy edges */}
            <g fill="none">
              {layout.links.map(l => {
                const a = positions[l.source.data.id];
                const b = positions[l.target.data.id];
                if (!a || !b) return null;
                const edgeActive =
                  activeFocusId &&
                  (l.source.data.id === activeFocusId || l.target.data.id === activeFocusId);
                const edgeDim =
                  (activeFocusId && !edgeActive) ||
                  (filtering && l.target.data.node && !nodeMatches(l.target.data.node, filters));
                const targetColor = l.target.data.node ? colorFor(l.target.data.node, colorBy) : '#fcfdff';
                return (
                  <path
                    key={`${l.source.data.id}-${l.target.data.id}`}
                    d={edgePath(a, b)}
                    stroke={edgeActive ? targetColor : 'rgba(255, 255, 255, 0.2)'}
                    strokeWidth={edgeActive ? 1.8 : l.target.depth <= 2 ? 1.4 : 1}
                    strokeOpacity={edgeDim ? 0.12 : edgeActive ? 0.85 : 0.75}
                    className="transition-opacity duration-150"
                  />
                );
              })}
            </g>

            {/* Internal cross-links (knowledge graph relations) */}
            {doc.links.length > 0 && (
              <g fill="none">
                {doc.links.map((link, idx) => {
                  const a = positions[link.from];
                  const b = positions[link.to];
                  if (!a || !b) return null;
                  const edgeActive =
                    activeFocusId && (link.from === activeFocusId || link.to === activeFocusId);
                  const edgeDim = activeFocusId && !edgeActive;
                  return (
                    <path
                      key={`il-${idx}-${link.from}-${link.to}`}
                      d={edgePath(a, b)}
                      stroke={edgeActive ? '#7bd0ff' : 'rgba(123, 208, 255, 0.28)'}
                      strokeWidth={edgeActive ? 1.5 : 1}
                      strokeDasharray="4 4"
                      strokeOpacity={edgeDim ? 0.08 : 0.8}
                    />
                  );
                })}
              </g>
            )}

            {/* Draggable nodes */}
            {layout.nodes.map(p => {
              const id = p.data.id;
              const pos = positions[id];
              if (!pos) return null;
              const level = Math.min(layout.singlePillar ? Math.max(0, p.depth - 1) : p.depth, 3);
              const isHub = level === 0;
              const isCluster = level === 1;
              const node = p.data.node;
              const r = radiusFor(level, node?.metrics?.volume);
              const color = node ? colorFor(node, colorBy) : '#fcfdff';
              const dim = isNodeDimmed(id, node);
              const selected = id === selectedId;
              const hovered = id === hoveredId || id === draggingId;
              const label = truncate(p.data.title, MAX_LABEL[level]);
              const fontSize = FONT_SIZE[level];
              const pillW = estimateLabelWidth(label, fontSize);
              const pillH = fontSize + 10;

              return (
                <g
                  key={id}
                  data-map-node=""
                  data-map-id={id}
                  transform={`translate(${pos.x}, ${pos.y})`}
                  opacity={dim ? 0.18 : 1}
                  onPointerDown={e => startNodeDrag(e, id)}
                  onPointerEnter={() => setHoveredId(id)}
                  onPointerLeave={() => setHoveredId(prev => (prev === id ? null : prev))}
                  className={draggingId === id ? 'cursor-grabbing' : 'cursor-grab'}
                  style={{ transition: draggingId === id ? undefined : 'opacity 150ms ease' }}
                >
                  <title>{p.data.title}</title>

                  {/* Soft outer ring for hubs & hovered/selected nodes */}
                  {(isHub || hovered || selected) && (
                    <circle
                      data-selection-ring={selected ? '' : undefined}
                      r={r + (isHub ? 6 : 5)}
                      fill="none"
                      stroke={selected ? '#ffffff' : color}
                      strokeOpacity={selected ? 0.95 : 0.45}
                      strokeWidth={selected ? 2 : 1.5}
                    />
                  )}

                  {/* Main node orb */}
                  <circle
                    r={r}
                    fill={isHub || isCluster ? color : HALO_COLOR}
                    stroke={color}
                    strokeWidth={isHub || isCluster ? 0 : 1.8}
                    filter={isHub || hovered || selected ? 'url(#kg-node-glow)' : undefined}
                  />

                  {/* Always-horizontal readable label (pill badge for hubs & clusters) */}
                  {isHub || isCluster ? (
                    <g transform={`translate(0, ${r + 8})`}>
                      <rect
                        x={-pillW / 2}
                        y={0}
                        width={pillW}
                        height={pillH}
                        rx={pillH / 2}
                        fill={PILL_BG}
                        stroke={hovered || selected ? color : PILL_BORDER}
                        strokeWidth={1}
                      />
                      <text
                        x={0}
                        y={pillH / 2 + 0.5}
                        dy="0.32em"
                        textAnchor="middle"
                        fontSize={fontSize}
                        fontWeight={isHub ? 600 : 500}
                        fill={LABEL_COLOR}
                      >
                        {label}
                      </text>
                    </g>
                  ) : (
                    <text
                      x={0}
                      y={r + 13}
                      textAnchor="middle"
                      fontSize={fontSize}
                      fontWeight={hovered || selected ? 600 : 400}
                      fill={hovered || selected ? LABEL_COLOR : LABEL_MUTED}
                      stroke={HALO_COLOR}
                      strokeWidth={4}
                      paintOrder="stroke"
                    >
                      {label}
                    </text>
                  )}
                </g>
              );
            })}
          </g>
        </svg>

        {doc.rootIds.length === 0 && (
          <p className="pointer-events-none absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
            Add a pillar topic to see the map.
          </p>
        )}
      </div>
    </div>
  );
}
