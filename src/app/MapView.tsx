import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { hierarchy, tree, HierarchyPointNode } from 'd3-hierarchy';
import { zoom, zoomIdentity, ZoomBehavior, ZoomTransform } from 'd3-zoom';
import { select } from 'd3-selection';
import { linkRadial } from 'd3-shape';
import { Download, Maximize2, Minus, Plus } from 'lucide-react';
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
const HALO_COLOR = '#000000';
const EXPORT_BACKGROUND = '#08080a';
const FONT = 'Inter, ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif';
const RING_GAP = 112;
const CHAR_WIDTH = 0.54; // average glyph width as a share of font size

interface Datum {
  id: string;
  title: string;
  node?: MapNode;
  children: Datum[];
}

const FONT_SIZE = [14, 12.5, 11.5, 10.5];
const BASE_RADIUS = [11, 7, 5, 3.5];
const MAX_LABEL = [40, 28, 30, 38];

function truncate(s: string, max: number) {
  return s.length > max ? s.slice(0, max - 1) + '…' : s;
}

function colorFor(node: MapNode, by: ColorBy): string {
  if (by === 'status') return STATUS_COLORS[node.status];
  if (by === 'section') return SECTION_COLORS[node.section];
  return INTENT_COLORS[node.intent];
}

function radiusFor(p: HierarchyPointNode<Datum>): number {
  const base = BASE_RADIUS[Math.min(p.depth, 3)];
  const volume = p.data.node?.metrics?.volume;
  return volume ? base + Math.min(8, Math.sqrt(volume) / 12) : base;
}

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
  // Big enough for the rings to breathe and for the outer labels not to collide.
  const radius = Math.max(root.height * RING_GAP, (leaves * 18) / (2 * Math.PI), 140);
  const laidOut = tree<Datum>()
    .size([2 * Math.PI, radius])
    .separation((a, b) => (a.parent === b.parent ? 1 : 2) / Math.max(a.depth, 1))(root);
  const nodes = laidOut.descendants();
  const links = laidOut.links();
  const extent = Math.max(
    80,
    ...nodes.map(p => {
      const label = truncate(p.data.title, MAX_LABEL[Math.min(p.depth, 3)]);
      return p.y + radiusFor(p) + 8 + label.length * FONT_SIZE[Math.min(p.depth, 3)] * CHAR_WIDTH;
    })
  );
  return { nodes, links, extent: extent + 16 };
}

const radialLink = linkRadial<unknown, HierarchyPointNode<Datum>>()
  .angle(d => d.x)
  .radius(d => d.y);

const toCartesian = (p: HierarchyPointNode<Datum>) => [p.y * Math.sin(p.x), -p.y * Math.cos(p.x)] as const;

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
        <li key={label} className="flex items-center gap-1">
          <span className="h-2 w-2 rounded-full" style={{ backgroundColor: color }} aria-hidden="true" />
          {label}
        </li>
      ))}
    </ul>
  );
}

const toolButton =
  'rounded-md border border-border bg-card p-1.5 text-muted-foreground transition-all hover:border-white/20 hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-primary/50';

export default function MapView() {
  const doc = useMapStore(s => s.doc);
  const filters = useUiStore(s => s.filters);
  const selectedId = useUiStore(s => s.selectedId);
  const colorBy = useUiStore(s => s.colorBy);
  const mapFocus = useUiStore(s => s.mapFocus);
  const svgRef = useRef<SVGSVGElement>(null);
  const zoomRef = useRef<ZoomBehavior<SVGSVGElement, unknown> | null>(null);
  const [transform, setTransform] = useState<ZoomTransform>(zoomIdentity);

  const layout = useMemo(() => buildLayout(doc), [doc]);
  const filtering = filtersActive(filters);

  useEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const behaviour = zoom<SVGSVGElement, unknown>()
      .scaleExtent([0.1, 4])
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
    const { width, height } = svg.getBoundingClientRect();
    if (!width || !height) return;
    const scale = Math.min(1.5, Math.max(0.25, (Math.min(width, height) / (2 * layout.extent)) * 0.94));
    select(svg).call(behaviour.transform, zoomIdentity.translate(width / 2, height / 2).scale(scale));
  }, [layout.extent]);

  const zoomBy = (k: number) => {
    if (svgRef.current && zoomRef.current) select(svgRef.current).call(zoomRef.current.scaleBy, k);
  };

  // Fit on first show and whenever the container size changes (e.g. window resize or panel toggle).
  const hasFittedRef = useRef(false);
  useLayoutEffect(() => {
    const svg = svgRef.current;
    if (!svg) return;
    const runFit = () => {
      const { width, height } = svg.getBoundingClientRect();
      if (width > 0 && height > 0) {
        hasFittedRef.current = true;
        fit();
      }
    };
    runFit();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (!hasFittedRef.current) runFit();
      else fit();
    });
    ro.observe(svg);
    return () => ro.disconnect();
  }, [fit]);

  // Centre on a topic when someone chooses "Show in map".
  useEffect(() => {
    if (!mapFocus) return;
    const svg = svgRef.current;
    const behaviour = zoomRef.current;
    const p = layout.nodes.find(n => n.data.id === mapFocus.id);
    if (!svg || !behaviour || !p) return;
    const { width, height } = svg.getBoundingClientRect();
    if (!width || !height) return;
    const [x, y] = toCartesian(p);
    const k = 1.4;
    select(svg).call(behaviour.transform, zoomIdentity.translate(width / 2 - x * k, height / 2 - y * k).scale(k));
  }, [mapFocus, layout]);

  const buildExportSvg = (): string | null => {
    const svg = svgRef.current;
    if (!svg) return null;
    const e = layout.extent;
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
    clone.setAttribute('viewBox', `${-e} ${-e} ${2 * e} ${2 * e}`);
    clone.setAttribute('width', String(Math.round(2 * e)));
    clone.setAttribute('height', String(Math.round(2 * e)));
    clone.removeAttribute('class');
    clone.querySelector('[data-zoom-layer]')?.removeAttribute('transform');
    clone.querySelectorAll('[data-selection-ring]').forEach(el => el.remove());
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
    bg.setAttribute('x', String(-e));
    bg.setAttribute('y', String(-e));
    bg.setAttribute('width', String(2 * e));
    bg.setAttribute('height', String(2 * e));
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
    const size = Math.min(4096, Math.round(2 * layout.extent * 2));
    const url = URL.createObjectURL(new Blob([text], { type: 'image/svg+xml;charset=utf-8' }));
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = size;
      canvas.height = size;
      canvas.getContext('2d')?.drawImage(img, 0, 0, size, size);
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

  const openTopic = (id: string) => useUiStore.getState().select(id, { openPanel: true });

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

      <div className="relative min-h-[320px] flex-1 w-full overflow-hidden">
        <svg
          ref={svgRef}
          className="absolute inset-0 block h-full w-full cursor-grab touch-none select-none active:cursor-grabbing"
          role="group"
          aria-label="Map of all topics. The outline view lists the same topics for keyboard and screen reader use."
          style={{ color: LABEL_COLOR }}
        >
          <g data-zoom-layer="" transform={transform.toString()} fontFamily={FONT}>
            <g fill="none" stroke="rgba(255, 255, 255, 0.22)" strokeOpacity={0.9}>
              {layout.links.map(l => (
                <path
                  key={`${l.source.data.id}-${l.target.data.id}`}
                  d={radialLink(l) ?? undefined}
                  strokeWidth={l.target.depth === 1 ? 1.6 : 1}
                  opacity={filtering && l.target.data.node && !nodeMatches(l.target.data.node, filters) ? 0.25 : 1}
                />
              ))}
            </g>
            {layout.nodes.map(p => {
              const isRoot = p.data.id === ROOT_ID;
              const level = Math.min(p.depth, 3);
              const r = radiusFor(p);
              const deg = (p.x * 180) / Math.PI;
              const flip = p.x >= Math.PI;
              const node = p.data.node;
              const color = node ? colorFor(node, colorBy) : '#f8fafc';
              const dim = filtering && node && !nodeMatches(node, filters);
              const selected = p.data.id === selectedId;
              const label = truncate(p.data.title, MAX_LABEL[level]);

              if (isRoot) {
                return (
                  <g key={ROOT_ID}>
                    <circle r={r} fill={color} />
                    <text
                      y={r + 18}
                      textAnchor="middle"
                      fontSize={FONT_SIZE[0]}
                      fontWeight={700}
                      fill="currentColor"
                      stroke={HALO_COLOR}
                      strokeWidth={4}
                      paintOrder="stroke"
                    >
                      {label}
                    </text>
                  </g>
                );
              }
              const hasChildren = !!p.children?.length;
              // Internal nodes place their label toward the center so it never collides with child spokes.
              const outward = !hasChildren;
              const anchorStart = flip ? !outward : outward;
              const labelX = anchorStart ? r + 7 : -(r + 7);
              return (
                <g
                  key={p.data.id}
                  transform={`rotate(${deg - 90}) translate(${p.y},0)`}
                  opacity={dim ? 0.25 : 1}
                  onClick={() => openTopic(p.data.id)}
                  className="cursor-pointer"
                  data-map-id={p.data.id}
                >
                  <title>{p.data.title}</title>
                  {selected && <circle data-selection-ring="" r={r + 4} fill="none" stroke="#ffffff" strokeWidth={2} />}
                  <circle r={r} fill={level === 1 ? color : HALO_COLOR} stroke={color} strokeWidth={level === 1 ? 0 : 1.75} />
                  <text
                    dy={hasChildren ? '-0.65em' : '0.32em'}
                    x={hasChildren ? (anchorStart ? 4 : -4) : labelX}
                    textAnchor={anchorStart ? 'start' : 'end'}
                    transform={flip ? 'rotate(180)' : undefined}
                    fontSize={FONT_SIZE[level]}
                    fontWeight={level === 1 ? 700 : level === 2 ? 600 : 400}
                    fill="currentColor"
                    stroke={HALO_COLOR}
                    strokeWidth={3.5}
                    paintOrder="stroke"
                  >
                    {label}
                  </text>
                </g>
              );
            })}
          </g>
        </svg>
        {doc.rootIds.length === 0 && (
          <p className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">
            Add a pillar topic to see the map.
          </p>
        )}
        <p className="pointer-events-none absolute bottom-2 left-4 text-[10px] text-muted-foreground/60">
          Drag to pan, scroll or pinch to zoom, click a topic to edit it
        </p>
      </div>
    </div>
  );
}
