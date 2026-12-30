import { Suspense, lazy, useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { useShallow } from 'zustand/react/shallow';
import {
  ArrowRight,
  FolderOpen,
  ChevronsDownUp,
  ChevronsUpDown,
  Download,
  Filter,
  MoreHorizontal,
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
import BranchArt from './BranchArt';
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
const loading = (what: string) => <p className="px-5 py-6 text-sm text-muted-foreground">Loading the {what}…</p>;

const EXAMPLE_KEYWORDS = ['espresso machines', 'emergency plumber', 'CRM software', 'running shoes'];

const toolButton =
  'inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium text-foreground transition-colors hover:bg-muted aria-expanded:bg-muted disabled:pointer-events-none disabled:opacity-35';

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
    <div className="grid gap-x-12 gap-y-4 px-5 pb-8 pt-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] xl:px-10">
      <div>
        <h2 className="text-xl font-medium tracking-[-0.02em]">Try an example</h2>
        <p className="mt-3 text-sm leading-relaxed text-muted-foreground">
          Already have a list?{' '}
          <button
            type="button"
            onClick={() => useUiStore.getState().openDialog('import')}
            className="font-medium text-accent underline decoration-accent/40 underline-offset-4 transition-colors hover:decoration-accent"
          >
            Import or paste an outline
          </button>
        </p>
      </div>
      <ul className="border-t border-border">
        {EXAMPLE_KEYWORDS.map(example => (
          <li key={example} className="border-b border-border">
            <button
              type="button"
              onClick={() => onExample(example)}
              className="group flex w-full items-center justify-between py-3 text-left font-display text-lg leading-6 tracking-[-0.01em] transition-colors hover:text-accent"
            >
              <span>{example}</span>
              <ArrowRight className="h-4 w-4 text-accent transition-transform group-hover:translate-x-1" aria-hidden="true" />
            </button>
          </li>
        ))}
      </ul>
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
  // Until there is a map, the seed keyword form is the page.
  const start = !hasMap && view !== 'map';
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
    <div className="relative flex min-h-dvh w-full flex-1 flex-col bg-background font-sans lg:h-dvh text-foreground">
      {/* Below 1024px: the workspace needs more room than this. */}
      <main className="flex flex-1 flex-col gap-10 p-3 lg:hidden">
        <div className="flex flex-1 flex-col justify-end px-3 pt-16">
          <p className="mb-4 text-sm font-medium text-accent">Topical Map Builder</p>
          <h1 className="max-w-[14ch] text-[clamp(2.25rem,8vw,3.5rem)] font-normal leading-[1] tracking-[-0.03em]">
            This one needs a <span className="text-accent">bigger screen.</span>
          </h1>
          <p className="mt-5 max-w-[46ch] text-base leading-relaxed text-muted-foreground">
            Outlines, tables and the topic map sit side by side here. Open this page on a laptop or desktop, at least 1024 pixels wide.
          </p>
          {backHref && (
            <a href={backHref} className="mt-7 inline-flex self-start rounded-full bg-primary px-5 py-2.5 text-sm font-medium text-primary-foreground transition-colors hover:bg-signal hover:text-signal-foreground">
              {backLabel || 'Back to Tools'}
            </a>
          )}
        </div>
        <div className="theme-ink h-[38dvh] overflow-hidden rounded-xl bg-background">
          <BranchArt className="h-full w-full" />
        </div>
      </main>

      {/* Desktop workspace (1024px and up) */}
      <div className="relative hidden h-dvh min-h-[560px] w-full flex-1 flex-col overflow-hidden lg:flex">
        <main className="flex h-full w-full flex-1 flex-col overflow-hidden">
            <header className="z-10 flex h-16 shrink-0 items-center justify-between gap-3 px-5">
              <div className="flex min-w-0 items-center gap-3 xl:gap-6">
                {backHref && (
                  <a href={backHref} className={cn(toolButton, 'shrink-0')} title={backLabel}>
                    <span aria-hidden="true">←</span>
                    <span>{backLabel}</span>
                  </a>
                )}
                <h1 className="m-0 whitespace-nowrap text-lg font-medium tracking-[-0.025em]">Topical Map Builder</h1>
                <div role="tablist" aria-label="View mode" className="flex items-center rounded-full bg-muted p-1">
                  {(['outline', 'table', 'board', 'map', 'audit'] as View[]).map(v => (
                    <button
                      key={v}
                      type="button"
                      role="tab"
                      id={`view-tab-${v}`}
                      aria-selected={view === v}
                      aria-controls="view-panel"
                      onClick={() => setView(v)}
                      className={cn(
                        'whitespace-nowrap rounded-full px-3 py-1 text-[13px] font-medium transition-colors xl:px-3.5',
                        view === v ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:text-foreground'
                      )}
                    >
                      {VIEW_LABELS[v]}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex shrink-0 items-center">
                <button type="button" onClick={() => undo()} disabled={!canUndo} aria-label="Undo" title="Undo (Ctrl+Z)" className={toolButton}>
                  <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button type="button" onClick={() => redo()} disabled={!canRedo} aria-label="Redo" title="Redo (Ctrl+Shift+Z)" className={toolButton}>
                  <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
                </button>
                <button type="button" onClick={() => useUiStore.getState().openDialog('maps')} className={toolButton}>
                  <FolderOpen className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="sr-only xl:not-sr-only">Your maps</span>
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
                <Menu
                  label="More options"
                  showLabel={false}
                  items={moreMenu}
                  icon={<MoreHorizontal className="h-3.5 w-3.5" aria-hidden="true" />}
                  buttonClassName={toolButton}
                />
                <button type="button" onClick={() => useUiStore.getState().openDialog('share')} disabled={!hasMap} className={cn(toolButton, 'ml-1 bg-primary px-4 text-primary-foreground hover:bg-signal hover:text-signal-foreground')}>
                  <Share2 className="h-3.5 w-3.5" aria-hidden="true" />
                  <span className="sr-only xl:not-sr-only">Share</span>
                </button>
              </div>
            </header>

            {/* One wrapper for both layouts keeps the form mounted when the first map arrives mid-generation. */}
            {view !== 'map' && (
              <div className={start ? 'grid min-h-[300px] shrink-0 basis-[56%] grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] gap-3 px-3' : 'contents'}>
                <GeneratePanel start={start} />
                {start && (
                  <div className="theme-ink overflow-hidden rounded-xl bg-background">
                    <BranchArt className="h-full w-full" />
                  </div>
                )}
              </div>
            )}

            {!start && view !== 'map' && view !== 'audit' && (
              <div className="flex shrink-0 flex-wrap items-center gap-1.5 px-5 pb-3">
                  <div className="relative min-w-[10rem] flex-1 sm:max-w-xs">
                    <Search className="absolute left-3.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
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
                      className="h-9 w-full rounded-full border border-input bg-card pl-9 pr-3 text-[13px] text-foreground transition-colors placeholder:text-muted-foreground hover:border-muted-foreground focus:border-foreground focus:outline-none focus:ring-1 focus:ring-foreground"
                    />
                  </div>
                  <Menu
                    label="Filter"
                    items={filterMenu}
                    align="start"
                    icon={<Filter className="h-3.5 w-3.5" aria-hidden="true" />}
                    buttonClassName={cn(toolButton, filterCount > 0 && 'bg-muted')}
                    badge={filterCount > 0 ? <span className="rounded-full bg-primary px-1.5 text-[11px] text-primary-foreground">{filterCount}</span> : undefined}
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
              </div>
            )}

            {/* Main view and detail panel */}
            <div className="relative flex min-h-0 flex-1 overflow-hidden">
              <div
                id="view-panel"
                role="tabpanel"
                aria-labelledby={`view-tab-${view}`}
                className={cn(
                  'min-w-0 flex-1 h-full min-h-0',
                  start ? 'overflow-auto' : view === 'outline' ? 'overflow-auto px-5 pb-6' : 'flex flex-col overflow-hidden'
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
                  <Suspense fallback={<p className="px-5 py-6 text-sm text-muted-foreground">Loading the map…</p>}>
                    <MapView />
                  </Suspense>
                )}
              </div>
              <DetailPanel />
            </div>

            <footer className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-5 gap-y-1 px-5 py-2 text-xs text-muted-foreground">
              {hasMap && (
                <span className="inline-flex items-center gap-3 whitespace-nowrap">
                  <span className="tabular-nums">
                    {plural(stats.pillars, 'pillar')}, {plural(stats.clusters, 'cluster')}, {plural(stats.supporting, 'article')}
                    {published && <>. {published}</>}
                  </span>
                  <IntentMix stats={stats} />
                </span>
              )}
              <button type="button" onClick={() => useUiStore.getState().openDialog('shortcuts')} className="ml-auto transition-colors hover:text-foreground">
                Press ? for keyboard shortcuts
              </button>
              {saveFailed ? (
                <span className="font-medium text-warning">Not saved: this browser is blocking or out of storage. Export JSON to keep a copy.</span>
              ) : (
                <span>Saved in this browser</span>
              )}
            </footer>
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
