import { useLayoutEffect, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import { Loader2, Plus, Sparkles, Trash2, X } from 'lucide-react';
import {
  CONTENT_TYPE_LABELS,
  INTENTS,
  INTENT_LABELS,
  MAX_DEPTH,
  NodeFields,
  PRIORITIES,
  PRIORITY_LABELS,
  Priority,
  SECTIONS,
  SECTION_LABELS,
  STATUSES,
  STATUS_LABELS,
  URL_STRUCTURES,
  URL_STRUCTURE_LABELS,
  UrlStructure,
  contentTypeForDepth,
} from './model';
import { useMapStore, useUiStore } from './store';
import { ancestorsOf, computeStats } from './tree-ops';
import { deleteWithUndo, startPendingChild } from './actions';
import { expandWithAi } from './generation';
import { focusRow } from './dom';
import { plural, slugify } from './text';
import { SelectField, TextField, splitLines } from './Fields';
import SiteFields from './SiteFields';
import { BriefSection, DataSection, LinksSection, PerformanceSection, UrlLine } from './PageSections';
import { cn } from './utils';

type InspectorTab = 'details' | 'seo' | 'brief' | 'links';

const TABS: { id: InspectorTab; label: string }[] = [
  { id: 'details', label: 'Details' },
  { id: 'seo', label: 'SEO' },
  { id: 'brief', label: 'Brief' },
  { id: 'links', label: 'Links' },
];

function NodeDetails({ id }: { id: string }) {
  const node = useMapStore(s => s.doc.nodes[id]);
  const path = useMapStore(useShallow(s => ancestorsOf(s.doc, id).map(n => n.title)));
  const linkCount = useMapStore(s => s.doc.links.filter(l => l.from === id || l.to === id).length);
  const aiOn = useUiStore(s => !!s.ai?.ai);
  const busy = useUiStore(s => !!s.busy[id]);
  const [tab, setTab] = useState<InspectorTab>('details');

  if (!node) return null;

  const depth = path.length;
  const type = contentTypeForDepth(depth);
  const update = (patch: Partial<NodeFields>) => useMapStore.getState().updateNode(id, patch);
  const suggestedSlug = slugify(node.targetKeyword || node.title);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Compact context line + tab bar */}
      <div className="flex-shrink-0 border-b border-border bg-panel/60 px-3.5 pb-2.5 pt-2">
        <div className="mb-2 flex items-center justify-between gap-2">
          <span className="inline-flex items-center rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
            {CONTENT_TYPE_LABELS[type]} · L{depth + 1}
          </span>
          {path.length > 0 && (
            <p className="min-w-0 truncate text-[11px] text-muted-foreground/80" title={path.join(' › ')}>
              {path.join(' › ')}
            </p>
          )}
        </div>

        <div role="tablist" aria-label="Topic inspector sections" className="grid grid-cols-4 gap-0.5 rounded-lg border border-border bg-background p-0.5">
          {TABS.map(t => {
            const active = tab === t.id;
            const badge =
              t.id === 'links' && linkCount > 0 ? linkCount : t.id === 'brief' && node.brief ? '•' : null;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setTab(t.id)}
                className={cn(
                  'flex items-center justify-center gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-all',
                  active ? 'bg-primary text-primary-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <span>{t.label}</span>
                {badge !== null && (
                  <span className={cn('text-[10px]', active ? 'text-primary-foreground/80' : 'text-studio-ice')}>
                    {badge}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Scrollable active tab content */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3.5 py-3">
        {tab === 'details' && (
          <div className="space-y-3">
            <TextField label="Title" value={node.title} required onCommit={v => update({ title: v.trim() })} />

            <div className="grid grid-cols-2 gap-2.5">
              <SelectField
                label="Search intent"
                value={node.intent}
                options={INTENTS.map(i => [i, INTENT_LABELS[i]])}
                onChange={intent => update({ intent })}
              />
              <SelectField
                label="Status"
                value={node.status}
                options={STATUSES.map(s => [s, STATUS_LABELS[s]])}
                onChange={status => update({ status })}
              />
              <SelectField
                label="Section"
                value={node.section}
                options={SECTIONS.map(s => [s, SECTION_LABELS[s]])}
                onChange={section => update({ section })}
              />
              <SelectField
                label="Priority"
                value={node.priority === null ? '' : String(node.priority)}
                options={[['', 'None'], ...PRIORITIES.map(p => [String(p), PRIORITY_LABELS[p]] as [string, string])]}
                onChange={v => update({ priority: v ? (Number(v) as Priority) : null })}
              />
            </div>

            <div>
              <TextField
                label="Slug"
                value={node.slug}
                placeholder={suggestedSlug}
                onCommit={v => update({ slug: slugify(v) })}
              />
              {suggestedSlug && node.slug !== suggestedSlug && (
                <button
                  type="button"
                  onClick={() => update({ slug: suggestedSlug })}
                  className="mt-1 max-w-full truncate text-left text-[11px] font-medium text-studio-ice hover:underline"
                >
                  Use “{suggestedSlug}”
                </button>
              )}
            </div>

            <UrlLine id={id} />

            <TextField
              label="Published URL"
              type="url"
              placeholder="https://"
              value={node.url}
              onCommit={url => update({ url: url.trim() })}
            />

            <div className="grid grid-cols-2 gap-2.5">
              <TextField label="Owner" value={node.owner} placeholder="Assignee" onCommit={owner => update({ owner: owner.trim() })} />
              <TextField
                label="Publish date"
                type="date"
                value={node.publishDate}
                onCommit={v => update({ publishDate: /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '' })}
              />
            </div>

            <TextField label="Notes" multiline rows={3} value={node.notes} onCommit={notes => update({ notes })} />
          </div>
        )}

        {tab === 'seo' && (
          <div className="space-y-3">
            <TextField label="Target keyword" value={node.targetKeyword} onCommit={targetKeyword => update({ targetKeyword: targetKeyword.trim() })} />
            <TextField
              label="Secondary keywords"
              multiline
              rows={3}
              hint="One per line."
              value={node.secondaryKeywords.join('\n')}
              onCommit={v => update({ secondaryKeywords: splitLines(v) })}
            />
            <TextField
              label="Questions this page answers"
              multiline
              rows={3}
              hint="One per line."
              value={node.questions.join('\n')}
              onCommit={v => update({ questions: splitLines(v) })}
            />
            <TextField
              label="Why this topic"
              multiline
              rows={2}
              value={node.rationale}
              hint="Filled in by AI generation or your own reasoning."
              onCommit={rationale => update({ rationale: rationale.trim() })}
            />
            <DataSection node={node} />
            <PerformanceSection node={node} />
          </div>
        )}

        {tab === 'brief' && (
          <div className="space-y-3">
            <BriefSection node={node} />
          </div>
        )}

        {tab === 'links' && (
          <div className="space-y-3">
            <LinksSection node={node} />
          </div>
        )}
      </div>

      {/* Sticky action footer */}
      <div className="flex flex-shrink-0 flex-wrap items-center gap-1.5 border-t border-border bg-panel/80 px-3.5 py-2.5">
        {depth < MAX_DEPTH && aiOn && (
          <button
            type="button"
            onClick={() => void expandWithAi(id)}
            disabled={busy}
            className="flex items-center gap-1 rounded-md border border-primary/40 bg-card px-2 py-1.5 text-[11px] font-medium text-primary hover:bg-primary/10 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3 w-3 motion-safe:animate-spin" aria-hidden="true" /> : <Sparkles className="h-3 w-3" aria-hidden="true" />}
            {depth === 0 ? 'AI clusters' : 'AI articles'}
          </button>
        )}
        {depth < MAX_DEPTH && (
          <button
            type="button"
            onClick={() => startPendingChild(id)}
            className="flex items-center gap-1 rounded-md border border-border bg-card px-2.5 py-1.5 text-[11px] font-medium text-foreground hover:bg-muted"
          >
            <Plus className="h-3 w-3" aria-hidden="true" />
            Subtopic
          </button>
        )}
        <button
          type="button"
          onClick={() => deleteWithUndo(id)}
          className="ml-auto flex items-center gap-1 rounded-md border border-destructive/40 bg-card px-2.5 py-1.5 text-[11px] font-medium text-destructive hover:bg-destructive/10"
        >
          <Trash2 className="h-3 w-3" aria-hidden="true" />
          Delete{node.childIds.length ? ' all' : ''}
        </button>
      </div>
    </div>
  );
}

function MapSettings() {
  const meta = useMapStore(useShallow(s => ({ name: s.doc.name, centralEntity: s.doc.centralEntity })));
  const urlStructure = useMapStore(s => s.doc.urlStructure);
  const stats = useMapStore(
    useShallow(s => {
      const { pillars, clusters, supporting } = computeStats(s.doc);
      return { pillars, clusters, supporting };
    })
  );
  const updateMeta = useMapStore(s => s.updateMeta);

  return (
    <div className="space-y-3.5 p-3.5">
      <p className="text-xs text-muted-foreground">
        {plural(stats.pillars, 'pillar')}, {plural(stats.clusters, 'cluster')}, {plural(stats.supporting, 'supporting article')}.
        Select a topic to edit it.
      </p>
      <TextField label="Map name" value={meta.name} onCommit={name => updateMeta({ name: name.trim() })} />
      <TextField
        label="Central entity"
        value={meta.centralEntity}
        hint="The main subject of the site, shown at the centre of the map."
        onCommit={centralEntity => updateMeta({ centralEntity: centralEntity.trim() })}
      />
      <SiteFields />
      <SelectField<UrlStructure>
        label="URL structure"
        value={urlStructure}
        options={URL_STRUCTURES.map(u => [u, URL_STRUCTURE_LABELS[u]])}
        onChange={value => updateMeta({ urlStructure: value })}
      />
    </div>
  );
}

export default function DetailPanel() {
  const open = useUiStore(s => s.panelOpen);
  const selectedId = useUiStore(s => s.selectedId);
  const exists = useMapStore(s => !!(selectedId && s.doc.nodes[selectedId]));
  const asideRef = useRef<HTMLElement>(null);
  const [panelHeight, setPanelHeight] = useState<number | null>(null);

  useLayoutEffect(() => {
    if (!open) return;
    const el = asideRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      const footer = document.querySelector('footer');
      const footerH = footer ? footer.getBoundingClientRect().height : 28;
      const h = Math.max(260, Math.floor(window.innerHeight - rect.top - footerH));
      setPanelHeight(prev => (prev === h ? prev : h));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open]);

  if (!open) return null;

  const heading = exists ? 'Topic details' : 'Map settings';
  const close = () => {
    useUiStore.getState().setPanelOpen(false);
    if (selectedId && exists) focusRow(selectedId);
  };

  return (
    <aside
      ref={asideRef}
      aria-label={heading}
      onKeyDown={e => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault();
          close();
        }
      }}
      style={panelHeight ? { height: `${panelHeight}px`, maxHeight: `${panelHeight}px` } : undefined}
      className="absolute inset-x-0 bottom-0 z-30 flex max-h-[70%] flex-col overflow-hidden rounded-t-xl border-t border-border bg-panel shadow-dialog md:static md:z-auto md:max-h-none md:w-[340px] md:shrink-0 md:rounded-none md:border-l md:border-t-0 md:shadow-none"
    >
      <div className="flex flex-shrink-0 items-center justify-between gap-2 border-b border-border bg-panel/90 px-3.5 py-2.5">
        <h3 className="text-sm font-semibold tracking-tight">{heading}</h3>
        <div className="flex items-center gap-1">
          {exists && (
            <button
              type="button"
              onClick={() => useUiStore.getState().select(null)}
              className="rounded-md px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              Map settings
            </button>
          )}
          <button
            type="button"
            onClick={close}
            aria-label="Close panel"
            className="rounded-md p-1 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="flex-1 min-h-0 overflow-hidden">
        {exists && selectedId ? (
          <NodeDetails key={selectedId} id={selectedId} />
        ) : (
          <div className="h-full overflow-y-auto">
            <MapSettings />
          </div>
        )}
      </div>
    </aside>
  );
}
