import { ReactNode, useId, useState } from 'react';
import { AlertTriangle, Copy, Download, ExternalLink, Loader2, RefreshCw, Sparkles, X } from 'lucide-react';
import { INTENT_LABELS, LINK_KIND_LABELS, MapNode } from './model';
import { useMapStore, useUiStore } from './store';
import { SCORE_HELP, briefMarkdown, duplicatePaths, linksFrom, linksTo, priorityScore, urlPath } from './seo';
import { useOverlaps } from './hooks';
import { REFRESH_LABELS, refreshReason } from './audit';
import { addManualLink, fetchKeywordData, generateBrief, generateLinkPlan, removeLink } from './data';
import { downloadText } from './dom';
import { slugify } from './text';
import { track } from './analytics';
import { inputClass } from './Fields';
import { cn } from './utils';

const small = 'flex items-center gap-1.5 rounded-md border border-border px-2 py-1 text-xs text-foreground hover:bg-muted disabled:pointer-events-none disabled:opacity-40';

function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="space-y-2 border-t border-border pt-3">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</h4>
        {action}
      </div>
      {children}
    </section>
  );
}

const select = (id: string) => useUiStore.getState().select(id, { openPanel: true });

// ---------------------------------------------------------------------------

export function UrlLine({ id }: { id: string }) {
  const doc = useMapStore(s => s.doc);
  const path = urlPath(doc, id);
  const others = (duplicatePaths(doc).get(path) ?? []).filter(o => o !== id);
  return (
    <div className="-mt-2 space-y-1 text-[11px]">
      <p className="truncate font-mono text-muted-foreground" title={path}>
        URL: {path}
      </p>
      {others.length > 0 && (
        <p className="flex items-start gap-1 text-amber-400">
          <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden="true" />
          Same URL as {others.map(o => `“${doc.nodes[o]?.title}”`).join(', ')}. Change one slug.
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------

export function DataSection({ node }: { node: MapNode }) {
  const doc = useMapStore(s => s.doc);
  const ai = useUiStore(s => s.ai);
  const busy = useUiStore(s => !!s.dataTask);
  const overlaps = useOverlaps().get(node.id) ?? [];
  const m = node.metrics;
  const score = priorityScore(node);
  const stat = (label: string, value: ReactNode, title?: string) => (
    <div title={title}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-mono">{value ?? 'n/a'}</dd>
    </div>
  );
  return (
    <Section
      title="Keyword data"
      action={
        ai?.data ? (
          <button type="button" disabled={busy} onClick={() => void fetchKeywordData([node.id])} className={small}>
            <RefreshCw className="h-3 w-3" aria-hidden="true" />
            {m?.fetchedAt ? 'Refresh' : 'Fetch'}
          </button>
        ) : undefined
      }
    >
      <dl className="grid grid-cols-4 gap-2 rounded-md border border-border p-2 text-center text-xs">
        {stat(m?.totalVolume !== undefined ? 'Volume (all)' : 'Volume', (m?.totalVolume ?? m?.volume)?.toLocaleString('en-GB'))}
        {stat('KD', m?.kd)}
        {stat('CPC', m?.cpc?.toFixed(2))}
        {stat('Score', score, SCORE_HELP)}
      </dl>
      {m?.intent && m.intent !== node.intent && (
        <p className="text-[11px] text-amber-400">
          Keyword data says this search is {INTENT_LABELS[m.intent].toLowerCase()}.{' '}
          <button type="button" onClick={() => useMapStore.getState().updateNode(node.id, { intent: m.intent! })} className="font-semibold underline">
            Use that intent
          </button>
        </p>
      )}
      {m?.fetchedAt && <p className="text-[11px] text-muted-foreground">Fetched {m.fetchedAt.slice(0, 10)}.</p>}
      {!ai?.data && !m && <p className="text-[11px] text-muted-foreground">Type numbers into the Table view, or import a keyword list with volumes.</p>}
      {overlaps.length > 0 && (
        <div className="rounded-md border border-amber-400/40 p-2 text-[11px]">
          <p className="mb-1 flex items-center gap-1 font-semibold text-amber-400">
            <AlertTriangle className="h-3 w-3" aria-hidden="true" />
            May compete in search with:
          </p>
          <ul className="space-y-0.5">
            {overlaps.map(o => (
              <li key={o.other}>
                <button type="button" onClick={() => select(o.other)} className="text-left underline-offset-2 hover:underline">
                  {doc.nodes[o.other]?.title}
                </button>{' '}
                <span className="text-muted-foreground">({o.reason === 'same_keyword' ? 'same target keyword' : `${o.shared} of 10 results shared`})</span>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-muted-foreground">Merge them, or give each a clearly different keyword and angle.</p>
        </div>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------

export function BriefSection({ node }: { node: MapNode }) {
  const doc = useMapStore(s => s.doc);
  const ai = useUiStore(s => s.ai);
  const busy = useUiStore(s => !!s.busy[node.id]);
  const [copied, setCopied] = useState(false);
  const b = node.brief;
  const fileName = `brief-${slugify(node.title) || 'page'}.md`;

  const download = () => {
    downloadText(briefMarkdown(doc, node.id), fileName, 'text/markdown');
    track('brief_exported', { format: 'md', ai: !!b });
  };
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(briefMarkdown(doc, node.id));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      download();
    }
  };

  return (
    <Section
      title="Content brief"
      action={
        b ? (
          <div className="flex gap-1">
            <button type="button" onClick={() => void copy()} className={small} aria-label="Copy brief as Markdown">
              <Copy className="h-3 w-3" aria-hidden="true" />
              {copied ? 'Copied' : 'Copy'}
            </button>
            <button type="button" onClick={download} className={small} aria-label="Download brief as Markdown">
              <Download className="h-3 w-3" aria-hidden="true" />
            </button>
          </div>
        ) : undefined
      }
    >
      {busy && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
          <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
          Writing the brief{ai?.data ? ' from the current top 10' : ''}…
        </p>
      )}
      {!b && !busy && (
        <div className="space-y-2">
          <p className="text-[11px] text-muted-foreground">
            {ai?.ai
              ? `An outline, questions, entities and title ideas for this page, written from the map${ai.data ? ' and the pages ranking now' : ''}.`
              : 'AI briefs aren’t set up here, but you can download this page’s details as a starting brief.'}
          </p>
          <div className="flex flex-wrap gap-2">
            {ai?.ai && (
              <button type="button" onClick={() => void generateBrief(node.id)} className={cn(small, 'border-primary/40 text-primary hover:bg-primary/10')}>
                <Sparkles className="h-3 w-3" aria-hidden="true" />
                Generate brief
              </button>
            )}
            <button type="button" onClick={download} className={small}>
              <Download className="h-3 w-3" aria-hidden="true" />
              Download as Markdown
            </button>
          </div>
        </div>
      )}
      {b && (
        <div className="space-y-3 text-xs">
          {b.summary && <p className="leading-relaxed">{b.summary}</p>}
          {b.titleIdeas.length > 0 && (
            <div>
              <p className="mb-1 font-medium text-muted-foreground">Title ideas</p>
              <ul className="list-disc space-y-0.5 pl-4">
                {b.titleIdeas.map(t => (
                  <li key={t}>{t}</li>
                ))}
              </ul>
            </div>
          )}
          {b.metaDescription && (
            <div>
              <p className="mb-1 font-medium text-muted-foreground">Meta description</p>
              <p>{b.metaDescription}</p>
            </div>
          )}
          {b.outline.length > 0 && (
            <div>
              <p className="mb-1 font-medium text-muted-foreground">Outline</p>
              <ol className="space-y-1">
                {b.outline.map((s, i) => (
                  <li key={i} className={cn(s.level === 3 && 'pl-4')}>
                    <span className="mr-1 font-mono text-[10px] text-muted-foreground">H{s.level}</span>
                    <span className="font-medium">{s.heading}</span>
                    {s.notes && <span className="block text-muted-foreground">{s.notes}</span>}
                  </li>
                ))}
              </ol>
            </div>
          )}
          {b.questions.length > 0 && (
            <div>
              <p className="mb-1 font-medium text-muted-foreground">Questions to answer</p>
              <ul className="list-disc space-y-0.5 pl-4">
                {b.questions.map(q => (
                  <li key={q}>{q}</li>
                ))}
              </ul>
            </div>
          )}
          {b.entities.length > 0 && (
            <div>
              <p className="mb-1 font-medium text-muted-foreground">Entities to mention</p>
              <p className="flex flex-wrap gap-1">
                {b.entities.map(e => (
                  <span key={e} className="rounded bg-muted px-1.5 py-0.5">
                    {e}
                  </span>
                ))}
              </p>
            </div>
          )}
          {b.competitors.length > 0 && (
            <div>
              <p className="mb-1 font-medium text-muted-foreground">Ranking now</p>
              <ol className="list-decimal space-y-0.5 pl-4">
                {b.competitors.map(c => (
                  <li key={c.url} className="truncate">
                    <a href={c.url} target="_blank" rel="noopener noreferrer nofollow" className="inline-flex items-center gap-1 underline-offset-2 hover:underline">
                      {c.title || c.url}
                      <ExternalLink className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
                    </a>
                  </li>
                ))}
              </ol>
            </div>
          )}
          <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
            <span>Written {b.generatedAt.slice(0, 10)}</span>
            {ai?.ai && (
              <button type="button" disabled={busy} onClick={() => void generateBrief(node.id, true)} className={small}>
                <RefreshCw className="h-3 w-3" aria-hidden="true" />
                Rewrite
              </button>
            )}
          </div>
        </div>
      )}
    </Section>
  );
}

// ---------------------------------------------------------------------------

export function LinksSection({ node }: { node: MapNode }) {
  const doc = useMapStore(s => s.doc);
  const addId = useId();
  const out = linksFrom(doc, node.id);
  const inbound = linksTo(doc, node.id);
  const options = Object.values(doc.nodes)
    .filter(n => n.id !== node.id && !out.some(l => l.to === n.id))
    .sort((a, b) => a.title.localeCompare(b.title));
  return (
    <Section
      title="Internal links"
      action={
        <button type="button" onClick={() => generateLinkPlan()} className={small} title="Plan links for the whole map from its structure">
          {doc.links.length ? 'Re-plan all' : 'Plan all links'}
        </button>
      }
    >
      {out.length === 0 && inbound.length === 0 && <p className="text-[11px] text-muted-foreground">No links yet. “Plan all links” links every page to its parent, children, neighbours and nearest core page.</p>}
      {out.length > 0 && (
        <div>
          <p className="mb-1 text-[11px] font-medium text-muted-foreground">Links from this page ({out.length})</p>
          <ul className="space-y-1 text-xs">
            {out.map(l => (
              <li key={l.to} className="flex items-start gap-1">
                <span className="min-w-0 flex-1">
                  <button type="button" onClick={() => select(l.to)} className="text-left hover:underline">
                    {doc.nodes[l.to].title}
                  </button>
                  <span className="block text-[11px] text-muted-foreground">
                    “{l.anchor}”, {LINK_KIND_LABELS[l.kind].toLowerCase()}
                  </span>
                </span>
                <button type="button" onClick={() => removeLink(node.id, l.to)} aria-label={`Remove link to ${doc.nodes[l.to].title}`} className="rounded p-0.5 text-muted-foreground hover:bg-muted">
                  <X className="h-3 w-3" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {inbound.length > 0 && (
        <div>
          <p className="mb-1 text-[11px] font-medium text-muted-foreground">Links to this page ({inbound.length})</p>
          <ul className="space-y-0.5 text-xs">
            {inbound.map(l => (
              <li key={l.from}>
                <button type="button" onClick={() => select(l.from)} className="text-left hover:underline">
                  {doc.nodes[l.from].title}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div>
        <label htmlFor={addId} className="mb-1 block text-[11px] font-medium text-muted-foreground">
          Add a link to
        </label>
        <select
          id={addId}
          value=""
          onChange={e => {
            if (e.target.value) addManualLink(node.id, e.target.value);
          }}
          className={inputClass}
        >
          <option value="" className="bg-card">
            Choose a page…
          </option>
          {options.map(o => (
            <option key={o.id} value={o.id} className="bg-card">
              {o.title}
            </option>
          ))}
        </select>
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------------

export function PerformanceSection({ node }: { node: MapNode }) {
  const p = node.performance;
  if (!p) return null;
  const reason = refreshReason(node);
  const row = (label: string, s: NonNullable<typeof p.page>) => (
    <tr>
      <th scope="row" className="py-0.5 pr-2 text-left font-normal text-muted-foreground">
        {label}
      </th>
      <td className="font-mono">{s.clicks.toLocaleString('en-GB')}</td>
      <td className="font-mono">{s.impressions.toLocaleString('en-GB')}</td>
      <td className="font-mono">{(s.ctr * 100).toFixed(1)}%</td>
      <td className="font-mono">{s.position.toFixed(1)}</td>
    </tr>
  );
  return (
    <Section title="Search Console">
      <table className="w-full text-center text-xs">
        <thead>
          <tr className="text-muted-foreground">
            <td />
            <th scope="col" className="font-normal">Clicks</th>
            <th scope="col" className="font-normal">Impr.</th>
            <th scope="col" className="font-normal">CTR</th>
            <th scope="col" className="font-normal">Pos.</th>
          </tr>
        </thead>
        <tbody>
          {p.page && row('This page', p.page)}
          {p.query && row('Target keyword', p.query)}
        </tbody>
      </table>
      {reason && (
        <p className="text-[11px] text-amber-400">
          {REFRESH_LABELS[reason]}.{' '}
          {node.status !== 'refresh' && (
            <button type="button" onClick={() => useMapStore.getState().updateNode(node.id, { status: 'refresh' })} className="font-semibold underline">
              Mark as needs refresh
            </button>
          )}
        </p>
      )}
      <p className="text-[11px] text-muted-foreground">Imported {p.importedAt.slice(0, 10)}.</p>
    </Section>
  );
}
