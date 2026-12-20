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
import { URL_STRUCTURES, URL_STRUCTURE_LABELS, UrlStructure } from './model';

function NodeDetails({ id }: { id: string }) {
  const node = useMapStore(s => s.doc.nodes[id]);
  const path = useMapStore(useShallow(s => ancestorsOf(s.doc, id).map(n => n.title)));
  const aiOn = useUiStore(s => !!s.ai?.ai);
  const busy = useUiStore(s => !!s.busy[id]);
  if (!node) return null;

  const depth = path.length;
  const type = contentTypeForDepth(depth);
  const update = (patch: Partial<NodeFields>) => useMapStore.getState().updateNode(id, patch);
  const suggestedSlug = slugify(node.targetKeyword || node.title);

  return (
    <div className="space-y-4 p-4">
      <div>
        {path.length > 0 && <p className="mb-1 truncate text-[11px] text-muted-foreground">{path.join(' › ')}</p>}
        <p className="text-xs text-muted-foreground">
          {CONTENT_TYPE_LABELS[type]}, level {depth + 1}. The level comes from where the topic sits in the outline.
        </p>
      </div>

      <TextField label="Title" value={node.title} required onCommit={v => update({ title: v.trim() })} />

      <div className="grid grid-cols-2 gap-3">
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
      <p className="-mt-2 text-[11px] leading-snug text-muted-foreground/80">
        Core pages sit closest to revenue. Outer pages cover the wider topic and link inward to them.
      </p>

      <TextField label="Target keyword" value={node.targetKeyword} onCommit={targetKeyword => update({ targetKeyword: targetKeyword.trim() })} />
      <TextField
        label="Secondary keywords"
        multiline
        hint="One per line."
        value={node.secondaryKeywords.join('\n')}
        onCommit={v => update({ secondaryKeywords: splitLines(v) })}
      />
      <TextField
        label="Questions this page answers"
        multiline
        hint="One per line."
        value={node.questions.join('\n')}
        onCommit={v => update({ questions: splitLines(v) })}
      />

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
            className="mt-1 max-w-full truncate text-left text-[11px] font-medium text-primary hover:underline"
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
      <div className="grid grid-cols-2 gap-2">
        <TextField label="Owner" value={node.owner} placeholder="Who’s writing it" onCommit={owner => update({ owner: owner.trim() })} />
        <TextField
          label="Publish date"
          type="date"
          value={node.publishDate}
          onCommit={v => update({ publishDate: /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : '' })}
        />
      </div>
      <TextField label="Notes" multiline rows={4} value={node.notes} onCommit={notes => update({ notes })} />
      <TextField
        label="Why this topic"
        multiline
        rows={2}
        value={node.rationale}
        hint="Filled in by AI generation. Edit it to record your own reasoning."
        onCommit={rationale => update({ rationale: rationale.trim() })}
      />

      <DataSection node={node} />
      <PerformanceSection node={node} />
      <BriefSection node={node} />
      <LinksSection node={node} />

      <div className="flex flex-wrap gap-2 border-t border-border pt-3">
        {depth < MAX_DEPTH && aiOn && (
          <button
            type="button"
            onClick={() => void expandWithAi(id)}
            disabled={busy}
            className="flex items-center gap-1.5 rounded-md border border-primary/40 px-2.5 py-1.5 text-xs text-primary hover:bg-primary/10 disabled:opacity-50"
          >
            {busy ? <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" /> : <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
            {depth === 0 ? 'Add clusters with AI' : 'Add articles with AI'}
          </button>
        )}
        {depth < MAX_DEPTH && (
          <button
            type="button"
            onClick={() => startPendingChild(id)}
            className="flex items-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs text-foreground hover:bg-muted"
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            Add subtopic
          </button>
        )}
        <button
          type="button"
          onClick={() => deleteWithUndo(id)}
          className="flex items-center gap-1.5 rounded-md border border-destructive/40 px-2.5 py-1.5 text-xs text-destructive hover:bg-destructive/10"
        >
          <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
          Delete{node.childIds.length ? ' with subtopics' : ''}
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
    <div className="space-y-4 p-4">
      <p className="text-xs text-muted-foreground">
        {plural(stats.pillars, 'pillar')}, {plural(stats.clusters, 'cluster')}, {plural(stats.supporting, 'supporting article')}.
        Select a topic to edit it.
      </p>
      <TextField label="Map name" value={meta.name} onCommit={name => updateMeta({ name: name.trim() })} />
      <TextField
        label="Central entity"
        value={meta.centralEntity}
        hint="The one thing the whole site is about, such as “espresso” or “home insurance”. Shown at the centre of the map."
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
  if (!open) return null;

  const heading = exists ? 'Topic details' : 'Map settings';
  const close = () => {
    useUiStore.getState().setPanelOpen(false);
    if (selectedId && exists) focusRow(selectedId);
  };

  return (
    <aside
      aria-label={heading}
      onKeyDown={e => {
        if (e.key === 'Escape' && !e.defaultPrevented) {
          e.preventDefault();
          close();
        }
      }}
      className="absolute inset-x-0 bottom-0 z-30 flex max-h-[70%] flex-col rounded-t-xl border-t border-border bg-card shadow-2xl md:static md:z-auto md:max-h-none md:w-80 md:shrink-0 md:rounded-none md:border-l md:border-t-0 md:shadow-none"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <h3 className="text-sm font-semibold">{heading}</h3>
        <div className="flex items-center gap-1">
          {exists && (
            <button
              type="button"
              onClick={() => useUiStore.getState().select(null)}
              className="rounded px-2 py-1 text-xs text-muted-foreground hover:bg-muted hover:text-foreground"
            >
              Map settings
            </button>
          )}
          <button
            type="button"
            onClick={close}
            aria-label="Close panel"
            className="rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="h-4 w-4" aria-hidden="true" />
          </button>
        </div>
      </div>
      <div className="flex-1 overflow-y-auto">{exists && selectedId ? <NodeDetails key={selectedId} id={selectedId} /> : <MapSettings />}</div>
    </aside>
  );
}
