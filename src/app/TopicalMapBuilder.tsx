import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import {
  FolderOpen,
  ChevronsDownUp,
  ChevronsUpDown,
  Download,
  Filter,
  MoreHorizontal,
  Network,
  Redo2,
  Search,
  Share2,
  Undo2,
  Upload,
  X,
} from 'lucide-react';
import {
  INTENTS,
  INTENT_COLORS,
  INTENT_LABELS,
  SECTIONS,
  SECTION_LABELS,
  STATUSES,
  STATUS_LABELS,
  TopicalMapDoc,
} from './model';
import { redo, undo, useMapStore, useUiStore, View } from './store';
import { computeStats, filtersActive } from './tree-ops';
import { decodeShareHash, exportCSV, exportFileName, exportJSON, exportMarkdown, exportOPML } from './io';
import { downloadText, isEditableTarget } from './dom';
import { plural } from './text';
import { track } from './analytics';
import Outline from './Outline';
import DetailPanel from './DetailPanel';
import Toasts from './Toasts';
import Menu, { MenuEntry } from './Menu';
import { ClearDialog, ImportDialog, ShareDialog, SharedLinkDialog, ShortcutsDialog } from './Dialogs';
import GeneratePanel from './GeneratePanel';
import { checkOverlaps, fetchKeywordData, fillEmptySlugs, generateLinkPlan } from './data';
import { allBriefsMarkdown, linkMatrixCSV } from './seo';
import { overallProgress } from './audit';
import { generateMap } from './generation';
import { cn } from './utils';

// The map view (and d3) only downloads when someone opens the Map tab.
const MapView = lazy(() => import('./MapView'));
const TableView = lazy(() => import('./TableView'));
const KeywordImportDialog = lazy(() => import('./KeywordImportDialog'));
const BoardView = lazy(() => import('./BoardView'));
const AuditView = lazy(() => import('./AuditView'));
const MapsDialog = lazy(() => import('./MapsDialog'));

const VIEW_LABELS: Record<View, string> = { outline: 'Outline', table: 'Table', board: 'Board', map: 'Map', audit: 'Audit' };
const loading = (what: string) => <p className="p-6 text-sm text-muted-foreground">Loading the {what}…</p>;

const EXAMPLE_KEYWORDS = ['espresso machines', 'emergency plumber', 'CRM software', 'running shoes'];

const toolButton =
  'flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-xs font-medium text-foreground/85 transition-all hover:border-white/20 hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-1 focus-visible:ring-primary/50 disabled:pointer-events-none disabled:opacity-40';

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter(v => v !== value) : [...list, value];
}

function useStats() {
  return useMapStore(
    useShallow(s => {
      const st = computeStats(s.doc);
      return {
        pillars: st.pillars,
        clusters: st.clusters,
        supporting: st.supporting,
        total: st.total,
        informational: st.intents.informational,
        navigational: st.intents.navigational,
        commercial: st.intents.commercial,
        transactional: st.intents.transactional,
      };
    })
  );
}

function IntentMix({ stats }: { stats: ReturnType<typeof useStats> }) {
  if (!stats.total) return null;
  const summary = INTENTS.map(i => `${INTENT_LABELS[i]} ${stats[i]}`).join(', ');
  return (
    <div className="flex h-1.5 w-24 overflow-hidden rounded-full bg-muted" role="img" aria-label={`Search intent mix: ${summary}`} title={summary}>
      {INTENTS.map(i =>
        stats[i] ? <span key={i} style={{ width: `${(stats[i] / stats.total) * 100}%`, backgroundColor: INTENT_COLORS[i] }} /> : null
      )}
    </div>
  );
}

function EmptyState({ onExample }: { onExample: (keyword: string) => void }) {
  return (
    <div className="flex flex-col items-center justify-center py-20 text-center">
      <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-xl border border-border bg-card shadow-sm">
        <Network className="h-5 w-5 text-muted-foreground" aria-hidden="true" />
      </div>
      <h2 className="mb-1.5 text-sm font-semibold tracking-tight text-foreground">Start a topical map</h2>
      <p className="max-w-sm text-xs text-muted-foreground">Type a seed keyword above, or launch one of these examples:</p>
      <div className="mt-5 flex flex-wrap justify-center gap-2">
        {EXAMPLE_KEYWORDS.map(example => (
          <button
            key={example}
            type="button"
            onClick={() => onExample(example)}
            className="rounded-full border border-border bg-card px-3.5 py-1.5 font-mono text-xs text-muted-foreground transition-all hover:border-white/25 hover:bg-muted hover:text-foreground"
          >
            {example}
          </button>
        ))}
      </div>
      <p className="mt-7 text-xs text-muted-foreground/80">
        Already have a list?{' '}
        <button type="button" onClick={() => useUiStore.getState().openDialog('import')} className="font-medium text-foreground underline decoration-white/25 underline-offset-4 transition-colors hover:decoration-white">
          Import or paste an outline
        </button>
      </p>
    </div>
  );
}

export interface TopicalMapBuilderProps {
  /** Link shown above the title. Pass null to hide it. */
  backHref?: string | null;
  backLabel?: string;
}

export default function TopicalMapBuilder({ backHref = null, backLabel = 'Back to Tools' }: TopicalMapBuilderProps = {}) {
  const view = useUiStore(s => s.view);
  const filters = useUiStore(s => s.filters);
  const saveFailed = useUiStore(s => s.saveFailed);
  const ai = useUiStore(s => s.ai);
  const keywordDialog = useUiStore(s => s.dialog === 'keywords');
  const mapsDialog = useUiStore(s => s.dialog === 'maps');
  // A string so the selector result is stable between renders.
  const published = useMapStore(s => {
    const p = overallProgress(s.doc);
    return p.published ? `${p.published} of ${p.total} published` : '';
  });
  const hasMap = useMapStore(s => s.doc.rootIds.length > 0);
  const stats = useStats();
  const canUndo = useStore(useMapStore.temporal, s => s.pastStates.length > 0);
  const canRedo = useStore(useMapStore.temporal, s => s.futureStates.length > 0);
  const [shared, setShared] = useState<TopicalMapDoc | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const filtering = filtersActive(filters);
  const filterCount = filters.intents.length + filters.sections.length + filters.statuses.length;

  // Ensure the loading animation plays for 8 seconds before smoothly fading out
  useEffect(() => {
    const loader = document.getElementById('topical-map-loader');
    if (!loader) return;

    const startTime = (window as any).__topicalMapLoadStartTime || performance.now();
    const elapsed = performance.now() - startTime;
    const remainingTime = Math.max(0, 8000 - elapsed);

    const timer = setTimeout(() => {
      requestAnimationFrame(() => {
        loader.style.opacity = '0';
        loader.style.pointerEvents = 'none';
        document.documentElement.style.overflow = '';
        document.body.style.overflow = '';
        document.body.classList.remove('topical-map-loading');
        window.scrollTo(0, 0);
        const cleanupTimer = setTimeout(() => {
          loader.remove();
        }, 700);
        return () => clearTimeout(cleanupTimer);
      });
    }, remainingTime);

    return () => clearTimeout(timer);
  }, []);

  // Open a map shared by link.
  useEffect(() => {
    const doc = decodeShareHash(window.location.hash);
    if (!window.location.hash.includes('map=')) return;
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
    if (!doc) {
      useUiStore.getState().showToast({ message: 'That shared link is incomplete or damaged, so it couldn’t be opened.', tone: 'warning' });
      return;
    }
    if (useMapStore.getState().doc.rootIds.length === 0) {
      useMapStore.getState().replaceDoc(doc);
      useUiStore.getState().showToast({ message: `Opened “${doc.name || 'shared map'}”. It’s now saved in this browser.` });
      track('share_link_opened', { mode: 'empty', topics: Object.keys(doc.nodes).length });
    } else {
      setShared(doc);
    }
  }, []);

  // Drop selection, editing or the typing row when what they point at disappears (undo, delete, import).
  useEffect(
    () =>
      useMapStore.subscribe(s => {
        const ui = useUiStore.getState();
        if (ui.selectedId && !s.doc.nodes[ui.selectedId]) ui.select(null);
        if (ui.editingId && !s.doc.nodes[ui.editingId]) ui.setEditing(null);
        if (ui.pending?.parentId && !s.doc.nodes[ui.pending.parentId]) ui.setPending(null);
      }),
    []
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      const mod = e.metaKey || e.ctrlKey;
      const editable = isEditableTarget(e.target);
      const key = e.key.toLowerCase();
      if (mod && !e.altKey && key === 'z' && !editable) {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        track(e.shiftKey ? 'redo' : 'undo', { via: 'keyboard' });
        return;
      }
      if (mod && key === 'y' && !editable) {
        e.preventDefault();
        redo();
        return;
      }
      if (editable || mod || e.altKey) return;
      if (e.key === '?') {
        e.preventDefault();
        useUiStore.getState().openDialog('shortcuts');
      } else if (e.key === '/') {
        e.preventDefault();
        useUiStore.getState().setView('outline');
        window.setTimeout(() => searchRef.current?.focus(), 0);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  const exportAs = (format: 'json' | 'csv' | 'md' | 'opml') => {
    const { doc } = useMapStore.getState();
    if (format === 'json') downloadText(exportJSON(doc), exportFileName(doc, 'json'), 'application/json');
    if (format === 'csv') downloadText(exportCSV(doc), exportFileName(doc, 'csv'), 'text/csv');
    if (format === 'md') downloadText(exportMarkdown(doc), exportFileName(doc, 'md'), 'text/markdown');
    if (format === 'opml') downloadText(exportOPML(doc), exportFileName(doc, 'opml'), 'text/x-opml');
    track('map_exported', { format });
  };

  const setView = (v: View) => {
    useUiStore.getState().setView(v);
    track('view_changed', { view: v });
  };

  const allParents = () =>
    Object.values(useMapStore.getState().doc.nodes)
      .filter(n => n.childIds.length > 0)
      .map(n => n.id);

  const filterMenu: MenuEntry[] = [
    { type: 'heading', label: 'Search intent' },
    ...INTENTS.map(i => ({
      label: INTENT_LABELS[i],
      checked: filters.intents.includes(i),
      onSelect: () => useUiStore.getState().setFilters({ intents: toggle(filters.intents, i) }),
    })),
    { type: 'heading', label: 'Section' },
    ...SECTIONS.map(s => ({
      label: SECTION_LABELS[s],
      checked: filters.sections.includes(s),
      onSelect: () => useUiStore.getState().setFilters({ sections: toggle(filters.sections, s) }),
    })),
    { type: 'heading', label: 'Status' },
    ...STATUSES.map(s => ({
      label: STATUS_LABELS[s],
      checked: filters.statuses.includes(s),
      onSelect: () => useUiStore.getState().setFilters({ statuses: toggle(filters.statuses, s) }),
    })),
    { type: 'separator' },
    { label: 'Clear filters', disabled: filterCount === 0, onSelect: () => useUiStore.getState().setFilters({ intents: [], sections: [], statuses: [] }) },
  ];

  const exportLinks = () => {
    if (!useMapStore.getState().doc.links.length) generateLinkPlan();
    const { doc } = useMapStore.getState();
    downloadText(linkMatrixCSV(doc), exportFileName(doc, 'csv').replace('topical-map-', 'internal-links-'), 'text/csv');
    track('map_exported', { format: 'links_csv' });
  };

  const exportBriefs = () => {
    const { doc } = useMapStore.getState();
    const md = allBriefsMarkdown(doc);
    if (!md) {
      useUiStore.getState().showToast({ message: 'No briefs yet. Open a topic and choose “Generate brief”.' });
      return;
    }
    downloadText(md, exportFileName(doc, 'md').replace('topical-map-', 'content-briefs-'), 'text/markdown');
    track('map_exported', { format: 'briefs_md' });
  };

  const exportMenu: MenuEntry[] = [
    { label: 'JSON (full backup, re-importable)', onSelect: () => exportAs('json') },
    { label: 'CSV (spreadsheets)', onSelect: () => exportAs('csv') },
    { label: 'Markdown outline', onSelect: () => exportAs('md') },
    { label: 'OPML (mind-map apps)', onSelect: () => exportAs('opml') },
    { type: 'separator' },
    { label: 'Internal link plan (CSV)', onSelect: exportLinks },
    { label: 'Content briefs (Markdown)', onSelect: exportBriefs },
  ];

  const moreMenu: MenuEntry[] = [
    { label: 'Map settings', onSelect: () => useUiStore.getState().select(null, { openPanel: true }) },
    { label: 'Your maps…', onSelect: () => useUiStore.getState().openDialog('maps') },
    { type: 'separator' },
    { label: 'Plan internal links', disabled: !hasMap, onSelect: () => generateLinkPlan() },
    { label: 'Fill empty slugs', disabled: !hasMap, onSelect: () => fillEmptySlugs() },
    ...(ai?.data
      ? [
          { label: 'Fetch keyword data for all topics', disabled: !hasMap, onSelect: () => void fetchKeywordData() },
          { label: 'Check search overlap', disabled: !hasMap, onSelect: () => void checkOverlaps() },
        ]
      : []),
    { type: 'separator' },
    { label: 'Keyboard shortcuts', hint: '?', onSelect: () => useUiStore.getState().openDialog('shortcuts') },
    { label: 'Clear map…', danger: true, disabled: !hasMap, onSelect: () => useUiStore.getState().openDialog('clear') },
  ];

  return (
    <div className="studio-shell flex flex-col flex-1 w-full min-h-dvh text-foreground font-sans selection:bg-white selection:text-black relative">
      {/* SMALL VIEWPORTS (< 1024px): Desktop Required Notice */}
      <div className="flex lg:hidden flex-1 w-full flex-col justify-center px-6 py-6 sm:py-8">
        <main className="w-full max-w-[1600px] mx-auto flex flex-col justify-center">
          <section className="my-auto">
            <p className="font-mono text-xs sm:text-sm mb-3 sm:mb-4 flex items-center gap-2 text-white/50">
              <span className="w-1.5 h-1.5 rounded-full bg-red-500" aria-hidden="true" />
              Access Denied
            </p>
            <h1 className="m-0 text-[clamp(2.25rem,6vw,3.75rem)] leading-[1.08] tracking-tight font-medium mb-3 sm:mb-4">
              Desktop Required<br />
              <span className="text-white/40">Screen size not supported.</span>
            </h1>
            <p className="m-0 max-w-[50ch] text-sm sm:text-base text-white/60 leading-relaxed mb-6 sm:mb-8">
              The Topical Map Builder is engineered specifically for desktop displays with high-density viewports, multi-column analysis, and entity relationship mapping. Please reopen this tool on a desktop or laptop device.
            </p>

            {backHref && (
              <div className="flex flex-wrap items-center gap-3">
                <a
                  href={backHref}
                  className="inline-flex items-center justify-center px-8 py-3.5 bg-white/5 hover:bg-white/10 border border-white/10 rounded-full text-white text-sm font-medium transition-all duration-300 backdrop-blur-md group"
                >
                  {backLabel || 'Back to Tools'}
                </a>
              </div>
            )}
          </section>
        </main>
      </div>

      {/* DESKTOP APPLICATION (>= 1024px): Full Viewport Studio */}
      <div className="hidden lg:flex flex-1 w-full h-dvh min-h-[560px] flex-col overflow-hidden relative p-0 m-0">
        <main className="flex-1 w-full h-full flex flex-col overflow-hidden relative p-0 m-0">
          {/* App Studio Card - Full width & height */}
          <div className="w-full flex-1 h-full flex flex-col overflow-hidden bg-transparent">
            {/* App Header Bar */}
            <header className="h-[52px] min-h-[52px] border-b border-border bg-panel/85 backdrop-blur-xl px-4 flex items-center justify-between gap-3 flex-shrink-0 z-10">
              <div className="flex items-center gap-2.5 min-w-0">
                {backHref && (
                  <a
                    href={backHref}
                    className="inline-flex items-center gap-1.5 text-[11px] font-mono text-muted-foreground hover:text-foreground transition-colors px-2 py-1 rounded-md bg-card hover:bg-muted border border-border flex-shrink-0 mr-1"
                    title={backLabel}
                  >
                    <span aria-hidden="true">←</span>
                    <span>{backLabel}</span>
                  </a>
                )}
                <div className="flex items-center gap-2.5 min-w-0">
                  <h1 className="text-[15px] font-semibold tracking-[-0.02em] text-foreground m-0 whitespace-nowrap">
                    Topical Map Builder
                  </h1>
                  <span className="hidden sm:inline text-white/15 select-none" aria-hidden="true">|</span>
                  {hasMap ? (
                    <span className="hidden sm:inline-flex items-center gap-2.5 text-[12px] font-sans text-muted-foreground whitespace-nowrap">
                      <span className="tabular-nums">
                        {plural(stats.pillars, 'pillar')}, {plural(stats.clusters, 'cluster')}, {plural(stats.supporting, 'article')}
                        {published && <>. {published}</>}
                      </span>
                      <IntentMix stats={stats} />
                    </span>
                  ) : (
                    <span className="hidden md:inline-block text-[13px] text-muted-foreground whitespace-nowrap truncate">
                      GÜBÜR Semantic SEO Framework
                    </span>
                  )}
                </div>
              </div>

              {/* View Mode Switcher */}
              <div className="flex items-center gap-2.5 flex-shrink-0">
                <div role="tablist" aria-label="View mode" className="flex items-center bg-background p-[3px] rounded-full border border-border gap-0.5">
                  {(['outline', 'table', 'board', 'map', 'audit'] as View[]).map(v => (
                    <button
                      key={v}
                      type="button"
                      role="tab"
                      id={`view-tab-${v}`}
                      aria-selected={view === v}
                      aria-controls="view-panel"
                      onClick={() => setView(v)}
                      className={`px-3.5 py-1 rounded-full text-[12px] font-medium transition-all whitespace-nowrap ${
                        view === v
                          ? 'bg-primary text-primary-foreground shadow-sm'
                          : 'text-muted-foreground hover:text-foreground'
                      }`}
                    >
                      {VIEW_LABELS[v]}
                    </button>
                  ))}
                </div>
                <a
                  href="#guide"
                  className="hidden xl:inline-flex items-center gap-1 text-[11px] font-medium text-muted-foreground hover:text-foreground transition-colors px-2.5 py-1 rounded-md bg-card hover:bg-muted border border-border"
                  title="Methodology Guide & FAQs"
                >
                  Guide &amp; FAQs ↓
                </a>
              </div>
            </header>

            {view !== 'map' && <GeneratePanel />}

            {/* Toolbar */}
            <div className="flex flex-wrap items-center gap-2 border-b border-border bg-panel/50 px-4 py-2 flex-shrink-0">
              {view !== 'map' && view !== 'audit' && (
                <>
                  <div className="relative min-w-[10rem] flex-1 sm:max-w-xs">
                    <Search className="absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
                    <input
                      ref={searchRef}
                      type="search"
                      value={filters.query}
                      onChange={e => useUiStore.getState().setFilters({ query: e.target.value })}
                      onKeyDown={e => {
                        if (e.key === 'Escape') {
                          useUiStore.getState().setFilters({ query: '' });
                          e.currentTarget.blur();
                        }
                      }}
                      aria-label="Search topics and keywords"
                      placeholder="Search topics and keywords"
                      className="w-full rounded-md border border-input bg-background/60 py-1.5 pl-8 pr-2 text-xs text-foreground placeholder:text-muted-foreground/60 focus:outline-none focus:ring-1 focus:ring-primary/50"
                    />
                  </div>
                  <Menu
                    label="Filter"
                    items={filterMenu}
                    align="start"
                    icon={<Filter className="h-3.5 w-3.5" aria-hidden="true" />}
                    buttonClassName={cn(toolButton, filterCount > 0 && 'border-primary/60')}
                    badge={filterCount > 0 ? <span className="rounded bg-primary/20 px-1 text-[10px] text-primary">{filterCount}</span> : undefined}
                  />
                  {filtering && (
                    <button type="button" onClick={() => useUiStore.getState().clearFilters()} className={toolButton}>
                      <X className="h-3.5 w-3.5" aria-hidden="true" />
                      Clear
                    </button>
                  )}
                  {view === 'outline' && (
                    <>
                      <button
                        type="button"
                        onClick={() => useUiStore.getState().setAllCollapsed([])}
                        disabled={!hasMap}
                        aria-label="Expand all"
                        title="Expand all"
                        className={toolButton}
                      >
                        <ChevronsUpDown className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() => useUiStore.getState().setAllCollapsed(allParents())}
                        disabled={!hasMap}
                        aria-label="Collapse all"
                        title="Collapse all"
                        className={toolButton}
                      >
                        <ChevronsDownUp className="h-3.5 w-3.5" aria-hidden="true" />
                      </button>
                    </>
                  )}
                </>
              )}
              <div className="ml-auto flex flex-wrap items-center gap-2">
                <button type="button" onClick={() => undo()} disabled={!canUndo} aria-label="Undo" title="Undo (Ctrl+Z)" className={toolButton}>
                  <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button type="button" onClick={() => redo()} disabled={!canRedo} aria-label="Redo" title="Redo (Ctrl+Shift+Z)" className={toolButton}>
                  <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button type="button" onClick={() => useUiStore.getState().openDialog('maps')} className={toolButton}>
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="sr-only sm:not-sr-only">Your maps</span>
                </button>
                <Menu
                  label="Import"
                  icon={<Upload className="h-3.5 w-3.5" aria-hidden="true" />}
                  buttonClassName={toolButton}
                  items={[
                    { label: 'Topics or an outline…', onSelect: () => useUiStore.getState().openDialog('import') },
                    { label: 'A keyword list…', onSelect: () => useUiStore.getState().openDialog('keywords') },
                  ]}
                />
                <Menu
                  label="Export"
                  items={exportMenu}
                  icon={<Download className="h-3.5 w-3.5" aria-hidden="true" />}
                  disabled={!hasMap}
                  buttonClassName={toolButton}
                />
                <button type="button" onClick={() => useUiStore.getState().openDialog('share')} disabled={!hasMap} className={toolButton}>
                  <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="sr-only sm:not-sr-only">Share</span>
                </button>
                <Menu
                  label="More options"
                  showLabel={false}
                  items={moreMenu}
                  icon={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
                  buttonClassName={toolButton}
                />
              </div>
            </div>

            {/* Main view and detail panel */}
            <div className="relative flex min-h-0 flex-1 overflow-hidden">
              <div
                id="view-panel"
                role="tabpanel"
                aria-labelledby={`view-tab-${view}`}
                className={cn(
                  'min-w-0 flex-1 h-full min-h-0',
                  view === 'outline' ? 'overflow-auto px-4 py-4' : 'flex flex-col overflow-hidden'
                )}
              >
                {view === 'outline' ? (
                  <Outline emptyState={<EmptyState onExample={seed => void generateMap(seed)} />} />
                ) : view === 'table' || view === 'board' ? (
                  hasMap ? (
                    <Suspense fallback={loading(view === 'table' ? 'table' : 'board')}>{view === 'table' ? <TableView /> : <BoardView />}</Suspense>
                  ) : (
                    <EmptyState onExample={seed => void generateMap(seed)} />
                  )
                ) : view === 'audit' ? (
                  hasMap ? (
                    <Suspense fallback={loading('audit')}>
                      <AuditView />
                    </Suspense>
                  ) : (
                    <EmptyState onExample={seed => void generateMap(seed)} />
                  )
                ) : (
                  <Suspense fallback={<p className="p-6 text-sm text-muted-foreground">Loading the map…</p>}>
                    <MapView />
                  </Suspense>
                )}
              </div>
              <DetailPanel />
            </div>

            <footer className="border-t border-border bg-panel/80 px-4 py-1.5 flex-shrink-0">
              <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 font-mono text-[10px] text-muted-foreground/70">
                <button type="button" onClick={() => useUiStore.getState().openDialog('shortcuts')} className="hover:text-foreground transition-colors">
                  Press ? for keyboard shortcuts
                </button>
                {saveFailed ? (
                  <span className="text-studio-amber">Not saved: this browser is blocking or out of storage. Export JSON to keep a copy.</span>
                ) : (
                  <span>Saved in this browser</span>
                )}
              </div>
            </footer>
          </div>
        </main>
      </div>

      <Toasts />
      <ImportDialog />
      {keywordDialog && (
        <Suspense fallback={null}>
          <KeywordImportDialog />
        </Suspense>
      )}
      {mapsDialog && (
        <Suspense fallback={null}>
          <MapsDialog />
        </Suspense>
      )}
      <ShareDialog />
      <ShortcutsDialog />
      <ClearDialog />
      <SharedLinkDialog shared={shared} onDone={() => setShared(null)} />
    </div>
  );
}
