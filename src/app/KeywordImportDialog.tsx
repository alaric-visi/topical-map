import { useEffect, useMemo, useRef, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { INTENTS, IntentType, MapNode, OutlineItem } from './model';
import { beginBatch, endBatch, serpLookup, useMapStore, useUiStore } from './store';
import { getDepth } from './tree-ops';
import { KeywordList, parseKeywordList, MAX_IMPORT_KEYWORDS } from './io';
import { KeywordCluster, Placement, clusterKeywords, normalizeKeyword, suggestPlacement } from './seo';
import { AiUnavailable, apiJson } from './ai';
import { fetchSerps } from './data';
import { plural, toTitleCase } from './text';
import { track } from './analytics';
import Dialog, { buttonStyles } from './Dialog';
import { inputClass } from './Fields';
import { cn } from './utils';

const close = () => useUiStore.getState().openDialog(null);
const IMPORTED_PILLAR = 'Imported keywords';

type Step = 'input' | 'working' | 'review';

interface Proposal {
  cluster: KeywordCluster;
  title: string;
  placement: string; // 'merge:<id>' | 'child:<id>' | 'imported' | 'skip'
}

const encode = (p: Placement) => (p.action === 'merge' ? `merge:${p.nodeId}` : p.action === 'child' ? `child:${p.parentId}` : p.action);

function orderedParents(nodes: Record<string, MapNode>, rootIds: string[]): MapNode[] {
  const out: MapNode[] = [];
  for (const id of rootIds) {
    const p = nodes[id];
    if (!p) continue;
    out.push(p);
    p.childIds.forEach(c => nodes[c] && out.push(nodes[c]));
  }
  return out;
}

export default function KeywordImportDialog() {
  const open = useUiStore(s => s.dialog === 'keywords');
  const ai = useUiStore(s => s.ai);
  const [text, setText] = useState('');
  const [step, setStep] = useState<Step>('input');
  const [grouping, setGrouping] = useState<'serp' | 'wording'>('wording');
  const [threshold, setThreshold] = useState(3);
  const [fillMissing, setFillMissing] = useState(true);
  const [progress, setProgress] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [proposals, setProposals] = useState<Proposal[]>([]);
  const textRef = useRef<HTMLTextAreaElement>(null);
  const doc = useMapStore(s => s.doc);

  useEffect(() => {
    if (open) {
      setText(useUiStore.getState().keywordPrefill ?? '');
      useUiStore.setState({ keywordPrefill: null });
      setStep('input');
      setError(null);
      setProposals([]);
      setGrouping(ai?.data ? 'serp' : 'wording');
    }
  }, [open, ai?.data]);

  const parsed: KeywordList | null = useMemo(() => (text.trim() ? parseKeywordList(text) : null), [text]);
  const missingVolumes = parsed?.rows.filter(r => r.volume === undefined).length ?? 0;
  const parents = useMemo(() => orderedParents(doc.nodes, doc.rootIds), [doc]);

  const run = async () => {
    if (!parsed?.rows.length) return;
    setStep('working');
    setError(null);
    const rows = parsed.rows.map(r => ({ ...r }));
    const locale = useMapStore.getState().doc.locale;
    try {
      if (ai?.data && fillMissing && missingVolumes > 0) {
        setProgress(`Fetching volumes for ${plural(missingVolumes, 'keyword')}…`);
        const need = rows.filter(r => r.volume === undefined).map(r => r.keyword);
        for (let i = 0; i < need.length; i += 300) {
          const res = await apiJson<{ results: { keyword: string; volume: number | null; kd: number | null; cpc: number | null; intent: string | null; found: boolean }[] }>(
            'metrics',
            { locale, keywords: need.slice(i, i + 300) }
          );
          const byKw = new Map(res.results.map(r => [r.keyword, r]));
          for (const row of rows) {
            const m = byKw.get(normalizeKeyword(row.keyword));
            if (!m?.found) continue;
            if (row.volume === undefined && m.volume !== null) row.volume = m.volume;
            if (row.kd === undefined && m.kd !== null) row.kd = m.kd;
            if (row.cpc === undefined && m.cpc !== null) row.cpc = m.cpc;
            if (!row.intent) row.intent = INTENTS.find(x => x === m.intent);
          }
        }
      }
      if (grouping === 'serp' && ai?.data) {
        await fetchSerps(
          rows.map(r => r.keyword),
          locale,
          done => setProgress(`Comparing search results: ${done} of ${rows.length} keywords…`)
        );
      }
    } catch (e) {
      setError(e instanceof AiUnavailable ? e.message : 'Something went wrong fetching data.');
      if (grouping === 'serp') {
        setStep('input');
        return;
      }
    }
    const lookup = grouping === 'serp' ? serpLookup(locale) : () => undefined;
    const current = useMapStore.getState().doc;
    const clusters = clusterKeywords(rows, lookup, threshold).sort((a, b) => b.totalVolume - a.totalVolume);
    setProposals(
      clusters.map(c => ({
        cluster: c,
        title: toTitleCase(c.head.keyword),
        placement: encode(suggestPlacement(current, c, serpLookup(locale), threshold)),
      }))
    );
    setStep('review');
    track('keywords_clustered', { keywords: rows.length, clusters: clusters.length, method: grouping });
  };

  const apply = () => {
    const store = useMapStore.getState();
    let added = 0;
    let merged = 0;
    beginBatch();
    try {
      let importedPillar: string | null = null;
      const pillarFor = () => {
        if (importedPillar) return importedPillar;
        const d = useMapStore.getState().doc;
        importedPillar = d.rootIds.find(id => d.nodes[id]?.title === IMPORTED_PILLAR) ?? store.appendRoots([{ title: IMPORTED_PILLAR, section: 'outer', children: [] }])[0];
        return importedPillar;
      };
      for (const p of proposals) {
        if (p.placement === 'skip') continue;
        const { head, members, totalVolume } = p.cluster;
        const others = members.filter(m => m !== head).map(m => m.keyword);
        if (p.placement.startsWith('merge:')) {
          const id = p.placement.slice(6);
          const n = useMapStore.getState().doc.nodes[id];
          if (!n) continue;
          const target = n.targetKeyword || head.keyword;
          const secondary = [...new Set([...n.secondaryKeywords, ...members.map(m => m.keyword)])].filter(k => normalizeKeyword(k) !== normalizeKeyword(target));
          const targetInCluster = members.some(m => normalizeKeyword(m.keyword) === normalizeKeyword(target));
          const known = totalVolume + (targetInCluster ? 0 : n.metrics?.volume ?? 0);
          store.updateNode(id, {
            targetKeyword: target,
            secondaryKeywords: secondary,
            metrics: {
              ...(n.metrics ?? {}),
              ...(n.metrics?.volume === undefined && head.volume !== undefined && !n.targetKeyword ? { volume: head.volume } : {}),
              ...(n.metrics?.kd === undefined && head.kd !== undefined ? { kd: head.kd } : {}),
              ...(known > 0 ? { totalVolume: known } : {}),
              source: n.metrics?.source ?? 'import',
            },
          });
          merged++;
          continue;
        }
        const parentId = p.placement === 'imported' ? pillarFor() : p.placement.slice(6);
        const parent = useMapStore.getState().doc.nodes[parentId];
        if (!parent || getDepth(useMapStore.getState().doc, parentId) > 1) continue;
        const item: OutlineItem = {
          title: p.title.trim() || toTitleCase(head.keyword),
          targetKeyword: head.keyword,
          secondaryKeywords: others,
          intent: (head.intent as IntentType | undefined) ?? 'informational',
          metrics: {
            ...(head.volume !== undefined ? { volume: head.volume } : {}),
            ...(head.kd !== undefined ? { kd: head.kd } : {}),
            ...(head.cpc !== undefined ? { cpc: head.cpc } : {}),
            ...(members.length > 1 && totalVolume > 0 ? { totalVolume } : {}),
            source: 'import',
          },
          children: [],
        };
        if (store.insertItems(parentId, parent.childIds.length, [item]).length) added++;
        useUiStore.getState().setCollapsed(parentId, false);
      }
    } finally {
      endBatch();
    }
    useUiStore.getState().showToast({
      message: `Added ${plural(added, 'page')} and merged keywords into ${plural(merged, 'page')}. Ctrl+Z undoes this.`,
    });
    track('keywords_imported', { added, merged, skipped: proposals.filter(p => p.placement === 'skip').length });
    close();
  };

  const footer =
    step === 'review' ? (
      <>
        <button type="button" onClick={() => setStep('input')} className={buttonStyles.secondary}>
          Back
        </button>
        <button type="button" onClick={apply} disabled={!proposals.some(p => p.placement !== 'skip')} className={buttonStyles.primary}>
          Add {plural(proposals.filter(p => p.placement !== 'skip').length, 'page')} to the map
        </button>
      </>
    ) : (
      <>
        <button type="button" onClick={close} className={buttonStyles.secondary}>
          Cancel
        </button>
        <button type="button" onClick={() => void run()} disabled={step === 'working' || !parsed?.rows.length} className={buttonStyles.primary}>
          Group into pages
        </button>
      </>
    );

  return (
    <Dialog
      open={open}
      onClose={close}
      size="lg"
      title="Import a keyword list"
      description="Paste keywords or a CSV export from Ahrefs, Semrush or Search Console. Keywords that should share a page are grouped, then you choose where each page goes."
      initialFocusRef={textRef}
      footer={footer}
    >
      {step !== 'review' && (
        <div className="space-y-4">
          <div>
            <label htmlFor="kw-text" className="mb-1 block text-xs font-medium text-muted-foreground">
              Keywords
            </label>
            <textarea
              id="kw-text"
              ref={textRef}
              rows={8}
              value={text}
              disabled={step === 'working'}
              onChange={e => setText(e.target.value)}
              placeholder={'best espresso machine\nespresso machine for beginners\nKeyword,Volume,KD\n…'}
              className="w-full resize-y rounded-md border border-input bg-background/60 p-2 font-mono text-xs text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:ring-1 focus:ring-primary/50"
            />
            <label className={cn(buttonStyles.secondary, 'mt-2 inline-block cursor-pointer')}>
              Choose a file
              <input
                type="file"
                accept=".csv,.tsv,.txt"
                className="sr-only"
                onChange={async e => {
                  const file = e.target.files?.[0];
                  e.target.value = '';
                  if (file) setText(await file.text());
                }}
              />
            </label>
          </div>
          {parsed && (
            <p role="status" className="text-xs text-muted-foreground">
              {parsed.rows.length ? `Found ${plural(parsed.rows.length, 'keyword')}` : 'No keywords found yet.'}
              {parsed.volumeFrom === 'impressions' && ' (Search Console impressions will stand in for volume)'}
              {parsed.truncated && `. Only the first ${MAX_IMPORT_KEYWORDS} are used.`}
            </p>
          )}
          <fieldset className="space-y-2">
            <legend className="mb-1 text-xs font-medium text-muted-foreground">Group keywords by</legend>
            <label className={cn('flex items-start gap-2 text-sm', !ai?.data && 'opacity-50')}>
              <input type="radio" name="kw-group" disabled={!ai?.data} checked={grouping === 'serp'} onChange={() => setGrouping('serp')} className="mt-1" />
              <span>
                Shared search results (recommended)
                <span className="block text-xs text-muted-foreground">
                  {ai?.data
                    ? `Keywords whose top 10 results share at least ${threshold} pages become one page. Uses up to ${plural(parsed?.rows.length ?? 0, 'search-result lookup')}.`
                    : 'Needs keyword data, which isn’t set up on this site.'}
                </span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="radio" name="kw-group" checked={grouping === 'wording'} onChange={() => setGrouping('wording')} className="mt-1" />
              <span>
                Similar wording
                <span className="block text-xs text-muted-foreground">Groups keywords with the same words in a different order or form. Free, but less reliable.</span>
              </span>
            </label>
          </fieldset>
          {grouping === 'serp' && ai?.data && (
            <label className="flex items-center gap-2 text-xs">
              Shared results needed
              <select value={threshold} onChange={e => setThreshold(Number(e.target.value))} className={cn(inputClass, 'w-20')}>
                {[2, 3, 4, 5].map(n => (
                  <option key={n} value={n} className="bg-card">
                    {n}
                  </option>
                ))}
              </select>
            </label>
          )}
          {ai?.data && missingVolumes > 0 && (
            <label className="flex items-center gap-2 text-xs">
              <input type="checkbox" checked={fillMissing} onChange={e => setFillMissing(e.target.checked)} />
              Fetch volume and difficulty for {plural(missingVolumes, 'keyword')} without them
            </label>
          )}
          {step === 'working' && (
            <p role="status" className="flex items-center gap-2 text-xs text-muted-foreground">
              <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin" aria-hidden="true" />
              {progress || 'Working…'}
            </p>
          )}
          {error && <p className="text-xs text-destructive">{error}</p>}
        </div>
      )}

      {step === 'review' && (
        <div className="space-y-3">
          <p className="text-xs text-muted-foreground">
            {plural(proposals.length, 'page')} from {plural(proposals.reduce((n, p) => n + p.cluster.members.length, 0), 'keyword')}. Suggestions merge keywords into pages that
            already target them, or place new pages under the closest pillar or cluster.
          </p>
          <ul className="space-y-2">
            {proposals.map((p, i) => (
              <li key={p.cluster.head.keyword} className={cn('rounded-md border border-border p-2', p.placement === 'skip' && 'opacity-50')}>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    aria-label={`Page title for ${p.cluster.head.keyword}`}
                    value={p.title}
                    onChange={e => setProposals(ps => ps.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))}
                    disabled={p.placement.startsWith('merge:') || p.placement === 'skip'}
                    className={cn(inputClass, 'min-w-[12rem] flex-1')}
                  />
                  <span className="font-mono text-xs text-muted-foreground" title="Combined monthly searches">
                    {p.cluster.totalVolume ? p.cluster.totalVolume.toLocaleString('en-GB') : ''}
                  </span>
                  <select
                    aria-label={`Where to put ${p.cluster.head.keyword}`}
                    value={p.placement}
                    onChange={e => setProposals(ps => ps.map((x, j) => (j === i ? { ...x, placement: e.target.value } : x)))}
                    className={cn(inputClass, 'w-auto max-w-[16rem]')}
                  >
                    {p.placement.startsWith('merge:') && doc.nodes[p.placement.slice(6)] && (
                      <option value={p.placement} className="bg-card">
                        Merge into “{doc.nodes[p.placement.slice(6)].title}”
                      </option>
                    )}
                    <option value="imported" className="bg-card">
                      New page in “{IMPORTED_PILLAR}”
                    </option>
                    {parents.map(n => (
                      <option key={n.id} value={`child:${n.id}`} className="bg-card">
                        {n.parentId ? '  ' : ''}New page under “{n.title}”
                      </option>
                    ))}
                    <option value="skip" className="bg-card">
                      Skip
                    </option>
                  </select>
                </div>
                <details className="mt-1 text-xs text-muted-foreground">
                  <summary className="cursor-pointer">
                    {plural(p.cluster.members.length, 'keyword')}
                    {p.cluster.method === 'wording' && grouping === 'serp' ? ' (grouped by wording: no results data)' : ''}
                  </summary>
                  <ul className="mt-1 space-y-0.5 pl-3">
                    {p.cluster.members.map(m => (
                      <li key={m.keyword}>
                        {m.keyword}
                        {m.volume !== undefined && <span className="ml-1 font-mono">({m.volume.toLocaleString('en-GB')})</span>}
                      </li>
                    ))}
                  </ul>
                </details>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Dialog>
  );
}
