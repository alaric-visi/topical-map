import { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ArrowDown, ArrowUp, Loader2 } from 'lucide-react';
import {
  CONTENT_TYPE_LABELS,
  INTENTS,
  INTENT_SHORT,
  IntentType,
  MapNode,
  NodeStatus,
  SECTIONS,
  SECTION_LABELS,
  STATUSES,
  STATUS_LABELS,
  Section,
  contentTypeForDepth,
} from './model';
import { useMapStore, useUiStore } from './store';
import { flattenVisible } from './tree-ops';
import { SCORE_HELP, duplicatePaths, linksFrom, linksTo, priorityScore, urlPath } from './seo';
import { useOverlaps } from './hooks';
import { applyDataIntent, checkOverlaps, fetchKeywordData, fillEmptySlugs, generateLinkPlan, overlapLookupsNeeded } from './data';
import Menu from './Menu';
import { cn } from './utils';

type SortKey = 'tree' | 'title' | 'keyword' | 'volume' | 'kd' | 'cpc' | 'score' | 'clicks' | 'position' | 'intent' | 'section' | 'status' | 'path';

const cellInput =
  'w-full min-w-0 rounded border border-transparent bg-transparent px-1 py-0.5 text-xs text-foreground hover:border-border focus:border-primary/50 focus:outline-none';
const tool =
  'flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs text-foreground transition-colors hover:bg-muted disabled:pointer-events-none disabled:opacity-40';

/** A text or number cell that saves on blur or Enter and reverts on Escape. */
function CellInput({ value, onCommit, label, numeric, placeholder }: { value: string; onCommit: (v: string) => void; label: string; numeric?: boolean; placeholder?: string }) {
  const [draft, setDraft] = useState(value);
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setDraft(value);
  }, [value, focused]);
  return (
    <input
      value={draft}
      aria-label={label}
      placeholder={placeholder}
      inputMode={numeric ? 'decimal' : undefined}
      onFocus={() => setFocused(true)}
      onChange={e => setDraft(e.target.value)}
      onBlur={() => {
        setFocused(false);
        if (draft !== value) onCommit(draft);
      }}
      onKeyDown={e => {
        if (e.key === 'Enter') e.currentTarget.blur();
        if (e.key === 'Escape') {
          setDraft(value);
          e.currentTarget.blur();
        }
      }}
      className={cn(cellInput, numeric && 'text-right font-mono')}
    />
  );
}

function setMetric(n: MapNode, key: 'volume' | 'kd' | 'cpc', raw: string) {
  const v = raw.trim() === '' ? undefined : Number(raw.replace(/[, ]/g, ''));
  if (v !== undefined && (!Number.isFinite(v) || v < 0 || (key === 'kd' && v > 100))) return;
  const metrics = { ...(n.metrics ?? {}), source: 'manual' as const };
  if (v === undefined) delete metrics[key];
  else metrics[key] = v;
  useMapStore.getState().updateNode(n.id, { metrics });
}

const fmt = (v: number | undefined | null, digits = 0) => (v === undefined || v === null ? '' : v.toLocaleString('en-GB', { maximumFractionDigits: digits }));

export default function TableView() {
  const doc = useMapStore(s => s.doc);
  const filters = useUiStore(s => s.filters);
  const ai = useUiStore(s => s.ai);
  const dataTask = useUiStore(s => s.dataTask);
  const selectedId = useUiStore(s => s.selectedId);
  const overlaps = useOverlaps();
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'tree', dir: 1 });
  const [checked, setChecked] = useState<Set<string>>(new Set());

  const items = useMemo(() => flattenVisible(doc, {}, filters), [doc, filters]);
  const dupes = useMemo(() => duplicatePaths(doc), [doc]);
  const dupeIds = useMemo(() => new Set([...dupes.values()].flat()), [dupes]);
  const hasGsc = useMemo(() => Object.values(doc.nodes).some(n => n.performance?.page), [doc]);

  const rows = useMemo(() => {
    const base = items.map(i => {
      const n = doc.nodes[i.id];
      return { item: i, n, score: priorityScore(n), path: urlPath(doc, i.id) };
    });
    if (sort.key === 'tree') return base;
    const value = (r: (typeof base)[number]): string | number | null => {
      switch (sort.key) {
        case 'title':
          return r.n.title.toLowerCase();
        case 'keyword':
          return r.n.targetKeyword.toLowerCase() || null;
        case 'volume':
          return r.n.metrics?.totalVolume ?? r.n.metrics?.volume ?? null;
        case 'kd':
          return r.n.metrics?.kd ?? null;
        case 'cpc':
          return r.n.metrics?.cpc ?? null;
        case 'score':
          return r.score;
        case 'clicks':
          return r.n.performance?.page?.clicks ?? null;
        case 'position':
          return r.n.performance?.page?.position || null;
        case 'intent':
          return r.n.intent;
        case 'section':
          return r.n.section;
        case 'status':
          return STATUSES.indexOf(r.n.status);
        case 'path':
          return r.path;
        default:
          return null;
      }
    };
    return [...base].sort((a, b) => {
      const va = value(a);
      const vb = value(b);
      if (va === null && vb === null) return 0;
      if (va === null) return 1; // empty values always last
      if (vb === null) return -1;
      return (va < vb ? -1 : va > vb ? 1 : 0) * sort.dir;
    });
  }, [items, doc, sort]);

  // Forget checked rows that no longer exist.
  useEffect(() => {
    setChecked(prev => {
      const next = new Set([...prev].filter(id => doc.nodes[id]));
      return next.size === prev.size ? prev : next;
    });
  }, [doc]);

  const scope = checked.size ? [...checked] : undefined;
  const scopeLabel = checked.size ? `${checked.size} selected` : 'all topics';
  const allChecked = rows.length > 0 && rows.every(r => checked.has(r.item.id));
  const update = useMapStore.getState().updateNode;
  const lookups = ai?.data ? overlapLookupsNeeded() : 0;
  const totals = rows.reduce(
    (t, r) => {
      if (!checked.size || checked.has(r.item.id)) {
        t.volume += r.n.metrics?.totalVolume ?? r.n.metrics?.volume ?? 0;
        t.count++;
      }
      return t;
    },
    { volume: 0, count: 0 }
  );

  const header = (key: SortKey, label: string, opts: { numeric?: boolean; title?: string; className?: string } = {}) => {
    const active = sort.key === key;
    return (
      <th
        scope="col"
        aria-sort={active ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}
        className={cn('sticky top-0 z-10 whitespace-nowrap border-b border-border bg-card px-2 py-2 text-left font-medium text-muted-foreground', opts.numeric && 'text-right', opts.className)}
      >
        <button
          type="button"
          title={opts.title}
          onClick={() => setSort(s => (s.key === key ? (s.dir === 1 ? { key, dir: -1 } : { key: 'tree', dir: 1 }) : { key, dir: key === 'volume' || key === 'score' || key === 'clicks' ? -1 : 1 }))}
          className={cn('inline-flex items-center gap-1 hover:text-foreground', opts.numeric && 'flex-row-reverse')}
        >
          {label}
          {active && (sort.dir === 1 ? <ArrowUp className="h-3 w-3" aria-hidden="true" /> : <ArrowDown className="h-3 w-3" aria-hidden="true" />)}
        </button>
      </th>
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-border/60 px-4 py-2">
        <button type="button" disabled={!ai?.data || !!dataTask} onClick={() => void fetchKeywordData(scope)} className={tool} title={ai?.data ? undefined : 'Keyword data isn’t set up on this site'}>
          Fetch keyword data ({scopeLabel})
        </button>
        <button
          type="button"
          disabled={!ai?.data || !!dataTask}
          onClick={() => void checkOverlaps()}
          className={tool}
          title="Compares the top 10 results for every target keyword to find pages that would compete"
        >
          Check search overlap{lookups ? ` (${lookups} lookups)` : ''}
        </button>
        <Menu
          label="More actions"
          align="start"
          buttonClassName={tool}
          items={[
            { label: `Use the data’s search intent (${scopeLabel})`, onSelect: () => applyDataIntent(scope) },
            { label: 'Fill empty slugs', onSelect: () => fillEmptySlugs() },
            { label: 'Plan internal links', onSelect: () => generateLinkPlan() },
            ...(checked.size
              ? [
                  { type: 'heading' as const, label: `Set status of ${checked.size} selected` },
                  ...STATUSES.map(st => ({
                    label: STATUS_LABELS[st],
                    onSelect: () => useMapStore.getState().updateNodes([...checked].map(id => ({ id, patch: { status: st } }))),
                  })),
                ]
              : []),
          ]}
        />
        {checked.size > 0 && (
          <button type="button" onClick={() => setChecked(new Set())} className="text-xs text-muted-foreground hover:text-foreground">
            Clear selection
          </button>
        )}
        <span role="status" aria-live="polite" className="ml-auto flex items-center gap-1.5 text-xs text-muted-foreground">
          {dataTask ? (
            <>
              <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
              {dataTask.label}: {dataTask.done} of {dataTask.total}
            </>
          ) : (
            <>
              {totals.count} topics, {fmt(totals.volume)} monthly searches
            </>
          )}
        </span>
      </div>
      {ai && !ai.data && (
        <p className="border-b border-border/60 px-4 py-2 text-xs text-muted-foreground">
          Keyword data isn’t connected on this site. You can still type volumes in, or import a keyword list with volumes from Ahrefs, Semrush or Search Console.
        </p>
      )}

      <div className="min-h-0 flex-1 overflow-auto">
        <table className="w-full border-separate border-spacing-0 text-xs">
          <caption className="sr-only">Topics with keyword data. Column headers sort the table.</caption>
          <thead>
            <tr>
              <th scope="col" className="sticky top-0 z-10 w-8 border-b border-border bg-card px-2 py-2">
                <input
                  type="checkbox"
                  aria-label={allChecked ? 'Unselect all rows' : 'Select all rows'}
                  checked={allChecked}
                  onChange={() => setChecked(allChecked ? new Set() : new Set(rows.map(r => r.item.id)))}
                />
              </th>
              {header('title', 'Topic', { className: 'min-w-[16rem]' })}
              {header('keyword', 'Target keyword', { className: 'min-w-[12rem]' })}
              {header('volume', 'Volume', { numeric: true })}
              {header('kd', 'KD', { numeric: true, title: 'Keyword difficulty, 0 to 100' })}
              {header('cpc', 'CPC', { numeric: true })}
              {header('score', 'Score', { numeric: true, title: SCORE_HELP })}
              {hasGsc && header('clicks', 'Clicks', { numeric: true, title: 'Search Console clicks for the page' })}
              {hasGsc && header('position', 'Pos.', { numeric: true, title: 'Average Search Console position for the page' })}
              {header('intent', 'Intent')}
              {header('section', 'Section')}
              {header('status', 'Status')}
              {header('path', 'URL', { className: 'min-w-[10rem]' })}
              <th scope="col" className="sticky top-0 z-10 border-b border-border bg-card px-2 py-2 text-right font-medium text-muted-foreground">
                Links
              </th>
              <th scope="col" className="sticky top-0 z-10 w-8 border-b border-border bg-card px-2 py-2">
                <span className="sr-only">Warnings</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ item, n, score, path }) => {
              const type = contentTypeForDepth(item.depth);
              const competing = overlaps.get(n.id) ?? [];
              const dupe = dupeIds.has(n.id);
              const out = linksFrom(doc, n.id).length;
              const inbound = linksTo(doc, n.id).length;
              const dataIntent = n.metrics?.intent;
              const warnings = [
                ...competing.map(o => `Competes with “${doc.nodes[o.other]?.title}” (${o.reason === 'same_keyword' ? 'same target keyword' : `${o.shared} shared results`})`),
                ...(dupe ? [`Another page has the URL ${path}`] : []),
              ];
              return (
                <tr key={n.id} className={cn('group hover:bg-muted/40', selectedId === n.id && 'bg-primary/[0.06]', !item.matches && 'opacity-60')}>
                  <td className="border-b border-border/50 px-2 py-1">
                    <input
                      type="checkbox"
                      aria-label={`Select ${n.title}`}
                      checked={checked.has(n.id)}
                      onChange={() =>
                        setChecked(prev => {
                          const next = new Set(prev);
                          if (next.has(n.id)) next.delete(n.id);
                          else next.add(n.id);
                          return next;
                        })
                      }
                    />
                  </td>
                  <td className="border-b border-border/50 px-2 py-1" style={{ paddingLeft: sort.key === 'tree' ? 8 + item.depth * 14 : 8 }}>
                    <button
                      type="button"
                      onClick={() => useUiStore.getState().select(n.id, { openPanel: true })}
                      className="flex max-w-[22rem] items-center gap-1.5 text-left hover:underline"
                    >
                      <span className={cn('shrink-0 rounded px-1 text-[9px] font-semibold uppercase', type === 'pillar' ? 'bg-primary/20 text-primary' : 'bg-muted text-muted-foreground')}>
                        {CONTENT_TYPE_LABELS[type].slice(0, 3)}
                      </span>
                      <span className="truncate">{n.title}</span>
                    </button>
                  </td>
                  <td className="border-b border-border/50 px-1 py-1">
                    <CellInput label={`Target keyword for ${n.title}`} value={n.targetKeyword} placeholder="Add keyword" onCommit={v => update(n.id, { targetKeyword: v.trim() })} />
                  </td>
                  <td className="w-24 border-b border-border/50 px-1 py-1">
                    <CellInput
                      numeric
                      label={`Monthly searches for ${n.title}`}
                      value={fmt(n.metrics?.totalVolume ?? n.metrics?.volume)}
                      onCommit={v => setMetric(n, 'volume', v)}
                    />
                  </td>
                  <td className="w-16 border-b border-border/50 px-1 py-1">
                    <CellInput numeric label={`Keyword difficulty for ${n.title}`} value={fmt(n.metrics?.kd)} onCommit={v => setMetric(n, 'kd', v)} />
                  </td>
                  <td className="w-16 border-b border-border/50 px-1 py-1">
                    <CellInput numeric label={`Cost per click for ${n.title}`} value={fmt(n.metrics?.cpc, 2)} onCommit={v => setMetric(n, 'cpc', v)} />
                  </td>
                  <td className="w-14 border-b border-border/50 px-2 py-1 text-right font-mono" title={SCORE_HELP}>
                    {score ?? ''}
                  </td>
                  {hasGsc && (
                    <td className="w-16 border-b border-border/50 px-2 py-1 text-right font-mono">{n.performance?.page?.clicks.toLocaleString('en-GB') ?? ''}</td>
                  )}
                  {hasGsc && (
                    <td className="w-14 border-b border-border/50 px-2 py-1 text-right font-mono">{n.performance?.page ? n.performance.page.position.toFixed(1) : ''}</td>
                  )}
                  <td className="border-b border-border/50 px-1 py-1">
                    <div className="flex items-center gap-1">
                      <select
                        value={n.intent}
                        aria-label={`Search intent for ${n.title}`}
                        onChange={e => update(n.id, { intent: e.target.value as IntentType })}
                        className={cellInput}
                      >
                        {INTENTS.map(i => (
                          <option key={i} value={i} className="bg-card">
                            {INTENT_SHORT[i]}
                          </option>
                        ))}
                      </select>
                      {dataIntent && dataIntent !== n.intent && (
                        <button
                          type="button"
                          onClick={() => update(n.id, { intent: dataIntent })}
                          title={`Keyword data says ${dataIntent}. Click to use it.`}
                          aria-label={`Use the data’s intent (${dataIntent}) for ${n.title}`}
                          className="h-2 w-2 shrink-0 rounded-full bg-amber-400"
                        />
                      )}
                    </div>
                  </td>
                  <td className="border-b border-border/50 px-1 py-1">
                    <select value={n.section} aria-label={`Section for ${n.title}`} onChange={e => update(n.id, { section: e.target.value as Section })} className={cellInput}>
                      {SECTIONS.map(sec => (
                        <option key={sec} value={sec} className="bg-card">
                          {SECTION_LABELS[sec]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="border-b border-border/50 px-1 py-1">
                    <select value={n.status} aria-label={`Status for ${n.title}`} onChange={e => update(n.id, { status: e.target.value as NodeStatus })} className={cellInput}>
                      {STATUSES.map(st => (
                        <option key={st} value={st} className="bg-card">
                          {STATUS_LABELS[st]}
                        </option>
                      ))}
                    </select>
                  </td>
                  <td className="max-w-[16rem] truncate border-b border-border/50 px-2 py-1 font-mono text-[11px] text-muted-foreground" title={path}>
                    {path}
                  </td>
                  <td className="whitespace-nowrap border-b border-border/50 px-2 py-1 text-right font-mono text-muted-foreground" title={`${out} out, ${inbound} in`}>
                    {out || inbound ? `${out}↗ ${inbound}↙` : ''}
                  </td>
                  <td className="border-b border-border/50 px-2 py-1">
                    {warnings.length > 0 && (
                      <span title={warnings.join('\n')} className="flex text-amber-400">
                        <AlertTriangle className="h-3.5 w-3.5" aria-hidden="true" />
                        <span className="sr-only">{warnings.join('. ')}</span>
                      </span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {rows.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">No topics to show.</p>}
      </div>
    </div>
  );
}
