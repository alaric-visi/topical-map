import { ReactNode, useMemo, useState } from 'react';
import { AlertTriangle, ExternalLink, Loader2, RefreshCw, X } from 'lucide-react';
import { STATUS_LABELS, TopicalMapDoc } from './model';
import { EMPTY_AUDIT, MAX_COMPETITORS, SiteSnapshot, beginBatch, endBatch, useAuditStore, useMapStore, useUiStore } from './store';
import { AiUnavailable, apiJson } from './ai';
import {
  GscFile,
  GscResult,
  MATCH_THRESHOLD,
  REFRESH_LABELS,
  compareCompetitor,
  displayPath,
  gscPatches,
  matchSite,
  parseGsc,
  parseUrlList,
  pillarProgress,
  refreshCandidates,
  siteOrigin,
  slugToPhrase,
} from './audit';
import { suggestPlacement } from './seo';
import { buttonStyles } from './Dialog';
import { inputClass } from './Fields';
import { plural, toTitleCase } from './text';
import { track } from './analytics';
import { cn } from './utils';

const MAX_URLS = 5000;
const SHOW = 100;
const small =
  'inline-flex items-center gap-1.5 rounded-full border border-input px-3 py-1 text-xs font-medium text-foreground transition-colors hover:border-foreground hover:bg-card disabled:pointer-events-none disabled:opacity-40';

const select = (id: string) => useUiStore.getState().select(id, { openPanel: true });
const toast = (message: string) => useUiStore.getState().showToast({ message });

function Block({ title, intro, children, action }: { title: string; intro: ReactNode; children: ReactNode; action?: ReactNode }) {
  return (
    <section className="grid gap-x-12 gap-y-5 border-t border-foreground/80 pt-5 xl:grid-cols-[17rem_minmax(0,1fr)]">
      <div className="space-y-3">
        <h3 className="text-2xl font-medium leading-7 tracking-[-0.02em] text-foreground">{title}</h3>
        <p className="max-w-prose text-[13px] leading-relaxed text-muted-foreground">{intro}</p>
        {action}
      </div>
      <div className="min-w-0 space-y-4">{children}</div>
    </section>
  );
}

function Tabs<T extends string>({ value, onChange, tabs }: { value: T; onChange: (v: T) => void; tabs: { id: T; label: string }[] }) {
  return (
    <div className="flex flex-wrap gap-1" role="group">
      {tabs.map(t => (
        <button
          key={t.id}
          type="button"
          aria-pressed={value === t.id}
          onClick={() => onChange(t.id)}
          className={cn('rounded-full px-3.5 py-1.5 text-xs font-medium transition-colors', value === t.id ? 'bg-primary text-primary-foreground' : 'text-muted-foreground hover:bg-muted hover:text-foreground')}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

function UrlLink({ url }: { url: string }) {
  return (
    <a href={url} target="_blank" rel="noreferrer noopener" className="inline-flex min-w-0 max-w-full items-center gap-1 tabular-nums text-xs text-muted-foreground hover:text-foreground">
      <span className="truncate">{displayPath(url)}</span>
      <ExternalLink className="h-3 w-3 shrink-0" aria-hidden="true" />
      <span className="sr-only">(opens in a new tab)</span>
    </a>
  );
}

// ---------------------------------------------------------------------------
// Fetching or pasting a sitemap
// ---------------------------------------------------------------------------

interface SitemapResponse {
  origin: string;
  urls: { loc: string }[];
  truncated: boolean;
  fetchedAt: string;
}

async function fetchSite(site: string): Promise<SiteSnapshot> {
  const res = await apiJson<SitemapResponse>('sitemap', { site });
  return {
    origin: new URL(res.origin).hostname.replace(/^www\./, ''),
    urls: res.urls.map(u => u.loc),
    fetchedAt: res.fetchedAt,
    source: 'fetched',
    truncated: res.truncated,
  };
}

function SiteSource({ idPrefix, label, onLoaded, initial = '' }: { idPrefix: string; label: string; onLoaded: (s: SiteSnapshot) => void; initial?: string }) {
  const canFetch = useUiStore(s => !!s.ai?.sites);
  const [mode, setMode] = useState<'fetch' | 'paste'>(canFetch ? 'fetch' : 'paste');
  const [site, setSite] = useState(initial);
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setError(null);
    if (mode === 'fetch') {
      if (!site.trim()) return;
      setBusy(true);
      try {
        const snap = await fetchSite(site.trim());
        if (!snap.urls.length) setError('That sitemap has no pages in it.');
        else onLoaded(snap);
        track('sitemap_loaded', { source: 'fetched', urls: snap.urls.length });
      } catch (e) {
        setError(e instanceof AiUnavailable ? e.message : 'The sitemap couldn’t be read.');
      } finally {
        setBusy(false);
      }
      return;
    }
    const urls = parseUrlList(text);
    if (!urls.length) {
      setError('No URLs found. Paste sitemap XML, or one URL per line.');
      return;
    }
    onLoaded({ origin: siteOrigin(urls), urls: urls.slice(0, MAX_URLS), fetchedAt: new Date().toISOString(), source: 'pasted', truncated: urls.length > MAX_URLS });
    track('sitemap_loaded', { source: 'pasted', urls: urls.length });
  };

  return (
    <div className="space-y-3 rounded-lg bg-panel p-4">
      {canFetch && (
        <Tabs
          value={mode}
          onChange={setMode}
          tabs={[
            { id: 'fetch', label: 'Fetch the sitemap' },
            { id: 'paste', label: 'Paste URLs' },
          ]}
        />
      )}
      {mode === 'fetch' ? (
        <div className="flex flex-wrap gap-2">
          <label htmlFor={`${idPrefix}-site`} className="sr-only">
            {label}
          </label>
          <input
            id={`${idPrefix}-site`}
            value={site}
            onChange={e => setSite(e.target.value)}
            onKeyDown={e => e.key === 'Enter' && void load()}
            placeholder="example.com or https://example.com/sitemap.xml"
            className={cn(inputClass, 'min-w-[16rem] flex-1')}
          />
          <button type="button" onClick={() => void load()} disabled={busy || !site.trim()} className={buttonStyles.primary}>
            {busy && <Loader2 className="mr-1.5 inline h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />}
            {busy ? 'Reading sitemap…' : 'Read sitemap'}
          </button>
        </div>
      ) : (
        <div className="space-y-2">
          <label htmlFor={`${idPrefix}-paste`} className="block text-xs font-medium text-muted-foreground">
            Sitemap XML or one URL per line
          </label>
          <textarea
            id={`${idPrefix}-paste`}
            rows={5}
            value={text}
            onChange={e => setText(e.target.value)}
            className="w-full resize-y rounded-md border border-input bg-card p-2 tabular-nums text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary/50"
          />
          <div className="flex flex-wrap gap-2">
            <label className={cn(buttonStyles.secondary, 'cursor-pointer')}>
              Choose a file
              <input
                type="file"
                accept=".xml,.txt,.csv"
                className="sr-only"
                onChange={async e => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) setText(await file.text());
                }}
              />
            </label>
            <button type="button" onClick={() => void load()} disabled={!text.trim()} className={buttonStyles.primary}>
              Use these URLs
            </button>
          </div>
        </div>
      )}
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Coverage audit
// ---------------------------------------------------------------------------

const IMPORTED_PILLAR = 'Pages not in the plan';

/** Adds live pages from the site as published topics, placed by wording. */
function addPagesToMap(urls: string[]) {
  const store = useMapStore.getState();
  let added = 0;
  beginBatch();
  try {
    let fallback: string | null = null;
    for (const url of urls) {
      const phrase = slugToPhrase(url);
      if (!phrase) continue;
      const doc = useMapStore.getState().doc;
      const placement = suggestPlacement(doc, { head: { keyword: phrase }, members: [{ keyword: phrase }], totalVolume: 0, method: 'wording' }, () => undefined);
      let parentId = placement.action === 'child' ? placement.parentId : placement.action === 'merge' ? doc.nodes[placement.nodeId]?.parentId : null;
      if (!parentId || !doc.nodes[parentId]) {
        fallback ??= doc.rootIds.find(id => doc.nodes[id]?.title === IMPORTED_PILLAR) ?? store.appendRoots([{ title: IMPORTED_PILLAR, section: 'outer', children: [] }])[0];
        parentId = fallback;
      }
      const parent = useMapStore.getState().doc.nodes[parentId];
      if (store.insertItems(parentId, parent.childIds.length, [{ title: toTitleCase(phrase), url, status: 'published', children: [] }]).length) added++;
    }
  } finally {
    endBatch();
  }
  return added;
}

function CoverageAudit({ doc, site }: { doc: TopicalMapDoc; site?: SiteSnapshot }) {
  const docId = doc.id;
  const [tab, setTab] = useState<'matches' | 'gaps' | 'orphans'>('matches');
  const [unchecked, setUnchecked] = useState<Set<string>>(new Set());
  const [markPublished, setMarkPublished] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [showAll, setShowAll] = useState(false);
  const coverage = useMemo(() => (site ? matchSite(doc, site.urls) : null), [doc, site]);

  if (!site || !coverage) {
    return (
      <Block
        title="Coverage audit"
        intro="Read your site’s sitemap to see which planned topics already have a page, which don’t, and which live pages fit nowhere in the map."
      >
        <SiteSource idPrefix="audit-site" label="Your site" onLoaded={s => useAuditStore.getState().setSite(docId, s)} />
      </Block>
    );
  }

  const total = Object.keys(doc.nodes).length;
  const pending = coverage.matches.filter(m => doc.nodes[m.nodeId] && doc.nodes[m.nodeId].url !== m.url);
  const toConfirm = pending.filter(m => !unchecked.has(m.nodeId));
  const confirm = () => {
    beginBatch();
    try {
      for (const m of toConfirm) {
        const n = useMapStore.getState().doc.nodes[m.nodeId];
        if (!n) continue;
        useMapStore.getState().updateNode(m.nodeId, {
          url: m.url,
          ...(markPublished && n.status !== 'published' && n.status !== 'refresh' ? { status: 'published' as const } : {}),
        });
      }
    } finally {
      endBatch();
    }
    toast(`Linked ${plural(toConfirm.length, 'topic')} to live pages. Ctrl+Z undoes this.`);
    track('audit_matches_confirmed', { count: toConfirm.length });
    setUnchecked(new Set());
  };
  const refetch = async () => {
    setRefreshing(true);
    try {
      useAuditStore.getState().setSite(docId, await fetchSite(site.origin));
    } catch (e) {
      toast(e instanceof AiUnavailable ? e.message : 'The sitemap couldn’t be read.');
    } finally {
      setRefreshing(false);
    }
  };
  const orphansPlain = coverage.orphans.filter(o => !o.closest);
  const list = <T,>(items: T[]) => (showAll ? items : items.slice(0, SHOW));
  const more = (count: number) =>
    count > SHOW && !showAll ? (
      <button type="button" onClick={() => setShowAll(true)} className="text-xs text-primary hover:underline">
        Show all {count}
      </button>
    ) : null;

  return (
    <Block
      title="Coverage audit"
      intro={
        <>
          {site.origin}: {plural(site.urls.length - coverage.ignored, 'page')} compared
          {coverage.ignored ? ` (${coverage.ignored} tag, archive, account and file URLs skipped)` : ''}, {site.source === 'fetched' ? 'fetched' : 'pasted'}{' '}
          {site.fetchedAt.slice(0, 10)}.{site.truncated && ` Only the first ${MAX_URLS} URLs were read.`}
        </>
      }
      action={
        <div className="flex gap-2">
          {site.source === 'fetched' && (
            <button type="button" onClick={() => void refetch()} disabled={refreshing} className={small}>
              <RefreshCw className={cn('h-3 w-3', refreshing && 'motion-safe:animate-spin')} aria-hidden="true" />
              Re-read
            </button>
          )}
          <button type="button" onClick={() => useAuditStore.getState().setSite(docId, null)} className={small}>
            Change site
          </button>
        </div>
      }
    >
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {[
          ['Topics with a page', `${coverage.matches.length} of ${total}`],
          ['Not published yet', coverage.gaps.length],
          ['Pages not in the map', orphansPlain.length],
          ['Possible duplicates', coverage.orphans.length - orphansPlain.length],
        ].map(([label, value]) => (
          <div key={label} className="rounded-lg bg-panel px-4 py-3">
            <dt className="text-xs text-muted-foreground">{label}</dt>
            <dd className="font-display text-2xl tracking-[-0.02em] tabular-nums text-foreground">{value}</dd>
          </div>
        ))}
      </dl>
      {coverage.notInSitemap.length > 0 && (
        <p className="flex items-start gap-1.5 text-xs text-warning">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>
            {plural(coverage.notInSitemap.length, 'topic')} {coverage.notInSitemap.length === 1 ? 'has a URL that isn’t' : 'have URLs that aren’t'} in the sitemap:{' '}
            {coverage.notInSitemap.slice(0, 5).map((id, i) => (
              <span key={id}>
                {i > 0 && ', '}
                <button type="button" onClick={() => select(id)} className="underline">
                  {doc.nodes[id].title}
                </button>
              </span>
            ))}
            {coverage.notInSitemap.length > 5 && '…'}. Search engines may find them more slowly.
          </span>
        </p>
      )}
      <Tabs
        value={tab}
        onChange={v => {
          setTab(v);
          setShowAll(false);
        }}
        tabs={[
          { id: 'matches', label: `Matches (${coverage.matches.length})` },
          { id: 'gaps', label: `Not published (${coverage.gaps.length})` },
          { id: 'orphans', label: `Not in the map (${coverage.orphans.length})` },
        ]}
      />

      {tab === 'matches' && (
        <div className="space-y-2">
          {pending.length > 0 ? (
            <div className="flex flex-wrap items-center gap-3 text-xs">
              <button type="button" onClick={confirm} disabled={!toConfirm.length} className={buttonStyles.primary}>
                Confirm {plural(toConfirm.length, 'match', 'matches')}
              </button>
              <label className="flex items-center gap-1.5">
                <input type="checkbox" checked={markPublished} onChange={e => setMarkPublished(e.target.checked)} />
                Also mark them as published
              </label>
              <span className="text-muted-foreground">Untick any that are wrong. Matches are by URL wording, so check the weaker ones.</span>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">Every match is already linked to its page.</p>
          )}
          <ul className="divide-y divide-border rounded-md border border-border">
            {list(coverage.matches).map(m => {
              const n = doc.nodes[m.nodeId];
              const linked = n.url === m.url;
              return (
                <li key={m.nodeId} className="flex items-center gap-2 px-2 py-1.5 text-xs">
                  <input
                    type="checkbox"
                    aria-label={`Confirm ${n.title} matches ${displayPath(m.url)}`}
                    disabled={linked}
                    checked={linked || !unchecked.has(m.nodeId)}
                    onChange={e =>
                      setUnchecked(prev => {
                        const next = new Set(prev);
                        if (e.target.checked) next.delete(m.nodeId);
                        else next.add(m.nodeId);
                        return next;
                      })
                    }
                  />
                  <button type="button" onClick={() => select(m.nodeId)} className="min-w-0 flex-1 truncate text-left text-foreground hover:underline">
                    {n.title}
                  </button>
                  <span className="flex min-w-0 flex-1">
                    <UrlLink url={m.url} />
                  </span>
                  <span className={cn('w-16 shrink-0 text-right text-xs', m.score >= 0.9 ? 'text-success' : 'text-warning')}>
                    {linked ? 'Linked' : m.score >= 0.9 ? 'Strong' : 'Likely'}
                  </span>
                </li>
              );
            })}
            {coverage.matches.length === 0 && <li className="px-2 py-3 text-xs text-muted-foreground">No pages matched any topic.</li>}
          </ul>
          {more(coverage.matches.length)}
        </div>
      )}

      {tab === 'gaps' && (
        <div className="space-y-3">
          {doc.rootIds.map(pid => {
            const ids = coverage.gaps.filter(id => {
              let n = doc.nodes[id];
              while (n?.parentId) n = doc.nodes[n.parentId];
              return n?.id === pid;
            });
            if (!ids.length) return null;
            const p = pillarProgress(doc, pid);
            return (
              <div key={pid}>
                <h4 className="mb-1 text-xs font-medium text-foreground">
                  {doc.nodes[pid].title} <span className="font-normal text-muted-foreground">({p.published} of {p.total} published)</span>
                </h4>
                <ul className="flex flex-wrap gap-1.5">
                  {ids.map(id => (
                    <li key={id}>
                      <button type="button" onClick={() => select(id)} className="rounded border border-border px-2 py-0.5 text-xs hover:bg-muted">
                        {doc.nodes[id].title} <span className="text-muted-foreground">· {STATUS_LABELS[doc.nodes[id].status]}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
          {coverage.gaps.length === 0 && <p className="text-xs text-muted-foreground">Every topic has a page.</p>}
        </div>
      )}

      {tab === 'orphans' && (
        <div className="space-y-2">
          {orphansPlain.length > 0 && (
            <div className="flex flex-wrap items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() => {
                  const added = addPagesToMap(orphansPlain.map(o => o.url));
                  toast(`Added ${plural(added, 'live page')} to the map as published topics. Ctrl+Z undoes this.`);
                  track('audit_orphans_added', { count: added });
                }}
                className={buttonStyles.secondary}
              >
                Add {plural(orphansPlain.length, 'page')} to the map
              </button>
              <span className="text-muted-foreground">Each goes under the closest pillar or cluster, or into “{IMPORTED_PILLAR}”.</span>
            </div>
          )}
          <ul className="divide-y divide-border rounded-md border border-border">
            {list(coverage.orphans).map(o => (
              <li key={o.url} className="flex flex-wrap items-center gap-2 px-2 py-1.5 text-xs">
                <span className="min-w-0 flex-1">
                  <UrlLink url={o.url} />
                </span>
                {o.closest ? (
                  <span className="text-warning">
                    Possible duplicate of{' '}
                    <button type="button" onClick={() => select(o.closest!.nodeId)} className="underline">
                      {doc.nodes[o.closest.nodeId]?.title}
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      if (addPagesToMap([o.url])) toast(`Added “${toTitleCase(slugToPhrase(o.url))}” to the map.`);
                    }}
                    className={small}
                  >
                    Add to map
                  </button>
                )}
              </li>
            ))}
            {coverage.orphans.length === 0 && <li className="px-2 py-3 text-xs text-muted-foreground">Every page on the site fits a topic.</li>}
          </ul>
          {more(coverage.orphans.length)}
          {coverage.orphans.length > orphansPlain.length && (
            <p className="text-xs text-muted-foreground">
              Possible duplicates fit a topic that already has a closer page. If both pages target the same search, merge or redirect one.
            </p>
          )}
        </div>
      )}
      <p className="text-xs text-muted-foreground">Matches compare URL wording with each topic’s keyword and title (threshold {Math.round(MATCH_THRESHOLD * 100)}%).</p>
    </Block>
  );
}

// ---------------------------------------------------------------------------
// Search Console
// ---------------------------------------------------------------------------

function SearchConsole({ doc }: { doc: TopicalMapDoc }) {
  const [markPublished, setMarkPublished] = useState(true);
  const [result, setResult] = useState<(GscResult & { files: string[] }) | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const candidates = useMemo(() => refreshCandidates(doc), [doc]);
  const unmarked = candidates.filter(c => doc.nodes[c.id].status !== 'refresh');

  const importFiles = async (files: FileList) => {
    const parsed: GscFile[] = [];
    const bad: string[] = [];
    for (const f of [...files]) {
      const g = parseGsc(await f.text());
      if (g) parsed.push(g);
      else bad.push(`${f.name} isn’t a Pages or Queries export.`);
    }
    setErrors(bad);
    if (!parsed.length) return;
    const r = gscPatches(useMapStore.getState().doc, parsed, new Date().toISOString(), { markPublished });
    beginBatch();
    try {
      r.patches.forEach(p => useMapStore.getState().updateNode(p.id, p.fields));
    } finally {
      endBatch();
    }
    setResult({ ...r, files: parsed.map(p => p.kind) });
    setPicked(new Set(r.unmatchedQueries.slice(0, 20).map(q => q.key)));
    toast(`Search Console data added: ${plural(r.matchedPages, 'page')} matched by URL, ${plural(r.matchedQueries, 'topic')} by target keyword.`);
    track('gsc_imported', { pages: r.matchedPages, queries: r.matchedQueries });
  };

  const sendQueries = () => {
    const rows = result!.unmatchedQueries.filter(q => picked.has(q.key));
    useUiStore.getState().openKeywordImport(['Top queries,Impressions', ...rows.map(q => `"${q.key.replace(/"/g, '""')}",${q.stats.impressions}`)].join('\n'));
  };

  return (
    <Block
      title="Search Console"
      intro={
        <>
          In Search Console, open Performance, pick a date range (three months works well), then Export → Download CSV. Unzip it and choose Pages.csv and
          Queries.csv together. Figures attach to topics by URL and by target keyword.
        </>
      }
    >
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <label className={cn(buttonStyles.secondary, 'cursor-pointer')}>
          Choose CSV files
          <input
            type="file"
            accept=".csv"
            multiple
            className="sr-only"
            onChange={e => {
              const files = e.target.files;
              if (files?.length) void importFiles(files);
              e.target.value = '';
            }}
          />
        </label>
        <label className="flex items-center gap-1.5">
          <input type="checkbox" checked={markPublished} onChange={e => setMarkPublished(e.target.checked)} />
          Mark pages that get impressions as published
        </label>
      </div>
      {errors.map(e => (
        <p key={e} role="alert" className="text-xs text-destructive">
          {e}
        </p>
      ))}
      {result && result.files.includes('pages') && result.unmatchedPages.length > 0 && (
        <p className="text-xs text-muted-foreground">
          {plural(result.unmatchedPages.length, 'page')} with impressions didn’t match a topic’s URL. Run the coverage audit to link pages to topics, then import again.
        </p>
      )}

      {candidates.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-medium text-foreground">Refresh candidates ({candidates.length})</h4>
            {unmarked.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  beginBatch();
                  try {
                    unmarked.forEach(c => useMapStore.getState().updateNode(c.id, { status: 'refresh' }));
                  } finally {
                    endBatch();
                  }
                  toast(`Marked ${plural(unmarked.length, 'page')} as needs refresh.`);
                  track('refresh_marked', { count: unmarked.length });
                }}
                className={small}
              >
                Mark {unmarked.length} as needs refresh
              </button>
            )}
          </div>
          <ul className="divide-y divide-border rounded-md border border-border">
            {candidates.map(c => {
              const n = doc.nodes[c.id];
              const p = n.performance!.page!;
              return (
                <li key={c.id} className="flex flex-wrap items-center gap-2 px-2 py-1.5 text-xs">
                  <button type="button" onClick={() => select(c.id)} className="min-w-0 flex-1 truncate text-left text-foreground hover:underline">
                    {n.title}
                  </button>
                  <span className="tabular-nums text-muted-foreground">
                    pos. {p.position.toFixed(1)} · {p.impressions.toLocaleString('en-GB')} impr. · {(p.ctr * 100).toFixed(1)}% CTR
                  </span>
                  <span className="w-full text-xs text-warning sm:w-auto">{REFRESH_LABELS[c.reason]}</span>
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-muted-foreground">
            Rules: pages with at least 100 impressions at an average position of 5–20, or in the top 4 with under half the typical click-through rate for that position.
          </p>
        </div>
      )}

      {result && result.unmatchedQueries.length > 0 && (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-sm font-medium text-foreground">Queries no topic targets ({result.unmatchedQueries.length})</h4>
            <button type="button" disabled={!picked.size} onClick={sendQueries} className={small}>
              Group {plural(picked.size, 'query', 'queries')} into pages
            </button>
          </div>
          <ul className="max-h-72 divide-y divide-border overflow-y-auto rounded-md border border-border">
            {result.unmatchedQueries.slice(0, 200).map(q => (
              <li key={q.key} className="flex items-center gap-2 px-2 py-1 text-xs">
                <input
                  type="checkbox"
                  aria-label={`Include ${q.key}`}
                  checked={picked.has(q.key)}
                  onChange={e =>
                    setPicked(prev => {
                      const next = new Set(prev);
                      if (e.target.checked) next.add(q.key);
                      else next.delete(q.key);
                      return next;
                    })
                  }
                />
                <span className="flex-1">{q.key}</span>
                <span className="tabular-nums text-muted-foreground">
                  {q.stats.impressions.toLocaleString('en-GB')} impr. · pos. {q.stats.position.toFixed(1)}
                </span>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">These already earn impressions, so a page aimed at them has a head start. The top 20 are ticked.</p>
        </div>
      )}
    </Block>
  );
}

// ---------------------------------------------------------------------------
// Competitors
// ---------------------------------------------------------------------------

function CompetitorCard({ doc, site }: { doc: TopicalMapDoc; site: SiteSnapshot }) {
  const c = useMemo(() => compareCompetitor(doc, site.urls), [doc, site]);
  const [open, setOpen] = useState<string | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const total = Object.keys(doc.nodes).length;
  const send = () => {
    const phrases = [...new Set([...picked].map(slugToPhrase).filter(Boolean))];
    useUiStore.getState().openKeywordImport(phrases.join('\n'));
    track('competitor_gaps_sent', { count: phrases.length });
  };
  return (
    <div className="space-y-3 rounded-lg bg-panel p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="text-sm font-medium text-foreground">{site.origin}</h4>
        <button type="button" onClick={() => useAuditStore.getState().removeCompetitor(doc.id, site.origin)} className={small} aria-label={`Remove ${site.origin}`}>
          <X className="h-3 w-3" aria-hidden="true" />
          Remove
        </button>
      </div>
      <p className="text-xs text-muted-foreground">
        {plural(c.pages, 'page')} compared. They cover {c.shared.length} of your {total} topics, and have{' '}
        {plural(c.theirsOnly.reduce((n, g) => n + g.urls.length, 0), 'page')} on subjects your map doesn’t include.
      </p>
      {c.theirsOnly.length > 0 && (
        <>
          <ul className="space-y-1">
            {c.theirsOnly.slice(0, 12).map(g => {
              const all = g.urls.every(u => picked.has(u));
              return (
                <li key={g.folder} className="rounded-md border border-border">
                  <div className="flex items-center gap-2 px-2 py-1 text-xs">
                    <input
                      type="checkbox"
                      aria-label={`Include all pages in ${g.folder}`}
                      checked={all}
                      onChange={() =>
                        setPicked(prev => {
                          const next = new Set(prev);
                          g.urls.forEach(u => (all ? next.delete(u) : next.add(u)));
                          return next;
                        })
                      }
                    />
                    <button type="button" aria-expanded={open === g.folder} onClick={() => setOpen(open === g.folder ? null : g.folder)} className="flex-1 text-left tabular-nums">
                      {g.folder} <span className="font-sans text-muted-foreground">({g.urls.length})</span>
                    </button>
                  </div>
                  {open === g.folder && (
                    <ul className="max-h-60 space-y-0.5 overflow-y-auto border-t border-border px-2 py-1">
                      {g.urls.slice(0, 300).map(u => (
                        <li key={u} className="flex items-center gap-2 text-xs">
                          <input
                            type="checkbox"
                            aria-label={`Include ${slugToPhrase(u)}`}
                            checked={picked.has(u)}
                            onChange={e =>
                              setPicked(prev => {
                                const next = new Set(prev);
                                if (e.target.checked) next.add(u);
                                else next.delete(u);
                                return next;
                              })
                            }
                          />
                          <span className="flex-1">{slugToPhrase(u)}</span>
                          <UrlLink url={u} />
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              );
            })}
          </ul>
          <button type="button" disabled={!picked.size} onClick={send} className={small}>
            Group {plural(picked.size, 'page')} into topics
          </button>
          <p className="text-xs text-muted-foreground">Their page names become keywords in the keyword import, where you can group them, check volumes and place them.</p>
        </>
      )}
      {c.yoursOnly.length > 0 && (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted-foreground">Your topics they don’t cover ({c.yoursOnly.length})</summary>
          <ul className="mt-1 flex flex-wrap gap-1.5">
            {c.yoursOnly.slice(0, 200).map(id => (
              <li key={id}>
                <button type="button" onClick={() => select(id)} className="rounded border border-border px-2 py-0.5 hover:bg-muted">
                  {doc.nodes[id].title}
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function Competitors({ doc, competitors }: { doc: TopicalMapDoc; competitors: SiteSnapshot[] }) {
  const [adding, setAdding] = useState(false);
  return (
    <Block
      title="Competitors"
      intro="Compare a competitor’s sitemap with your map to find subjects they cover that you haven’t planned."
      action={
        competitors.length < MAX_COMPETITORS && !adding && competitors.length > 0 ? (
          <button type="button" onClick={() => setAdding(true)} className={small}>
            Add a competitor
          </button>
        ) : undefined
      }
    >
      {competitors.map(c => (
        <CompetitorCard key={c.origin} doc={doc} site={c} />
      ))}
      {(competitors.length === 0 || adding) && (
        <SiteSource
          idPrefix="audit-competitor"
          label="Competitor site"
          onLoaded={s => {
            useAuditStore.getState().addCompetitor(doc.id, s);
            setAdding(false);
          }}
        />
      )}
    </Block>
  );
}

export default function AuditView() {
  const doc = useMapStore(s => s.doc);
  const audit = useAuditStore(s => s.byDoc[doc.id]) ?? EMPTY_AUDIT;
  const saved = useAuditStore(s => s.saved);
  return (
    <div className="h-full overflow-auto px-5 pb-12 pt-4">
      <div className="max-w-6xl space-y-16">
        {!saved && (
          <p role="status" className="rounded-md border border-warning/40 p-2 text-xs text-warning">
            These sitemaps are too large to keep in your browser’s storage, so they’ll be gone after a reload. Your map is unaffected.
          </p>
        )}
        <CoverageAudit doc={doc} site={audit.site} />
        <SearchConsole doc={doc} />
        <Competitors doc={doc} competitors={audit.competitors} />
      </div>
    </div>
  );
}
