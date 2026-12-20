import { ContentBrief, INTENTS, IntentType, Locale, MAX_DEPTH, MapNode, TopicalMapDoc } from './model';
import { serpLookup, useMapStore, useSerpStore, useUiStore, serpKey } from './store';
import { ancestorsOf, getDepth, siblingIds } from './tree-ops';
import { AiUnavailable, apiJson } from './ai';
import { findOverlaps, normalizeKeyword, planLinks, slugPatches } from './seo';
import { plural } from './text';
import { track } from './analytics';

const doc = () => useMapStore.getState().doc;
const ui = () => useUiStore.getState();

const METRICS_BATCH = 300;
const SERP_BATCH = 20;

function allNodeIds(d: TopicalMapDoc): string[] {
  const out: string[] = [];
  const walk = (ids: string[]) =>
    ids.forEach(id => {
      if (!d.nodes[id]) return;
      out.push(id);
      walk(d.nodes[id].childIds);
    });
  walk(d.rootIds);
  return out;
}

/** The keyword data is fetched for: the target keyword, or the title if none is set. */
export function keywordFor(n: MapNode): string {
  return normalizeKeyword(n.targetKeyword || n.title);
}

const asIntent = (v: string | null | undefined): IntentType | undefined => INTENTS.find(i => i === v);

/** Shows progress while a job runs and turns failures into a readable message. */
async function runTask(label: string, total: number, job: (progress: (done: number) => void) => Promise<void>): Promise<void> {
  if (ui().dataTask) return;
  ui().setDataTask({ label, done: 0, total });
  try {
    await job(done => ui().setDataTask({ label, done, total }));
  } catch (e) {
    ui().showToast({ message: e instanceof AiUnavailable ? e.message : 'Something went wrong fetching data.', tone: 'warning', duration: 8000 });
  } finally {
    ui().setDataTask(null);
  }
}

// ---------------------------------------------------------------------------
// Keyword data
// ---------------------------------------------------------------------------

interface MetricsResponse {
  results: { keyword: string; volume: number | null; kd: number | null; cpc: number | null; intent: string | null; found: boolean }[];
  skipped: string[];
  costUsd: number;
}

/** Fetches volume, difficulty, CPC and intent for the given topics (or all of them). */
export async function fetchKeywordData(ids?: string[]): Promise<void> {
  const d = doc();
  const byKeyword = new Map<string, string[]>();
  for (const id of ids?.length ? ids : allNodeIds(d)) {
    const n = d.nodes[id];
    if (!n) continue;
    const k = keywordFor(n);
    if (k.length > 1) byKeyword.set(k, [...(byKeyword.get(k) ?? []), id]);
  }
  const keywords = [...byKeyword.keys()];
  if (!keywords.length) {
    ui().showToast({ message: 'Add target keywords to some topics first.' });
    return;
  }
  await runTask('Fetching keyword data', keywords.length, async progress => {
    const fetchedAt = new Date().toISOString();
    const patches: { id: string; patch: Partial<MapNode> }[] = [];
    let found = 0;
    let missing = 0;
    let cost = 0;
    for (let i = 0; i < keywords.length; i += METRICS_BATCH) {
      const res = await apiJson<MetricsResponse>('metrics', { locale: d.locale, keywords: keywords.slice(i, i + METRICS_BATCH) });
      cost += res.costUsd ?? 0;
      for (const r of res.results) {
        const targets = byKeyword.get(r.keyword) ?? [];
        if (!r.found) {
          missing += targets.length;
          continue;
        }
        found += targets.length;
        for (const id of targets) {
          const current = doc().nodes[id]?.metrics ?? {};
          const metrics = { ...current, fetchedAt, source: 'dataforseo' as const };
          if (r.volume !== null) metrics.volume = r.volume;
          if (r.kd !== null) metrics.kd = r.kd;
          if (r.cpc !== null) metrics.cpc = r.cpc;
          const intent = asIntent(r.intent);
          if (intent) metrics.intent = intent;
          patches.push({ id, patch: { metrics } });
        }
      }
      missing += (res.skipped ?? []).reduce((sum, k) => sum + (byKeyword.get(k)?.length ?? 0), 0);
      progress(Math.min(keywords.length, i + METRICS_BATCH));
    }
    useMapStore.getState().updateNodes(patches);
    ui().showToast({ message: `Updated keyword data for ${plural(found, 'topic')}.${missing ? ` ${plural(missing, 'topic')} had no data.` : ''}` });
    track('keyword_data_fetched', { keywords: keywords.length, found, cost_usd: Math.round(cost * 10000) / 10000 });
  });
}

/** Sets each topic's intent to what the keyword data says, where they differ. */
export function applyDataIntent(ids?: string[]): number {
  const d = doc();
  const patches = (ids?.length ? ids : allNodeIds(d))
    .map(id => d.nodes[id])
    .filter(n => n?.metrics?.intent && n.metrics.intent !== n.intent)
    .map(n => ({ id: n.id, patch: { intent: n.metrics!.intent! } }));
  const changed = useMapStore.getState().updateNodes(patches);
  ui().showToast({ message: changed ? `Updated search intent on ${plural(changed, 'topic')}.` : 'Every topic already matches the data’s intent.' });
  return changed;
}

// ---------------------------------------------------------------------------
// Search results and overlap
// ---------------------------------------------------------------------------

interface SerpResponse {
  results: { keyword: string; results: { url: string; title: string; description: string }[]; features: string[] }[];
  pending: string[];
  failed: string[];
  costUsd: number;
}

/** Fetches top-10 results for keywords not already stored. Returns those that failed. */
export async function fetchSerps(keywords: string[], locale: Locale, progress: (done: number) => void = () => {}): Promise<{ failed: string[]; cost: number }> {
  const stored = useSerpStore.getState().entries;
  const unique = [...new Set(keywords.map(normalizeKeyword).filter(k => k.length > 1))];
  let queue = unique.filter(k => !stored[serpKey(locale, k)]);
  let done = unique.length - queue.length;
  progress(done);
  const failed: string[] = [];
  let cost = 0;
  while (queue.length) {
    const batch = queue.slice(0, SERP_BATCH);
    queue = queue.slice(SERP_BATCH);
    const res = await apiJson<SerpResponse>('serp', { locale, keywords: batch });
    cost += res.costUsd ?? 0;
    useSerpStore.getState().put(locale, res.results);
    failed.push(...res.failed);
    if (res.pending.length) {
      // The server ran out of time; retry what's left unless nothing progressed.
      if (res.results.length === 0) failed.push(...res.pending);
      else queue = [...res.pending, ...queue];
    }
    done += res.results.length;
    progress(Math.min(done, unique.length));
  }
  return { failed, cost };
}

/** Topics with target keywords whose results aren't stored yet. */
export function overlapLookupsNeeded(): number {
  const d = doc();
  const stored = useSerpStore.getState().entries;
  return new Set(
    allNodeIds(d)
      .map(id => d.nodes[id].targetKeyword)
      .filter(k => k.trim())
      .map(normalizeKeyword)
      .filter(k => !stored[serpKey(d.locale, k)])
  ).size;
}

/** Fetches results for every target keyword, then reports pages that compete. */
export async function checkOverlaps(): Promise<void> {
  const d = doc();
  const keywords = [...new Set(allNodeIds(d).map(id => d.nodes[id].targetKeyword).filter(k => k.trim()))];
  if (!keywords.length) {
    ui().showToast({ message: 'Add target keywords to some topics first.' });
    return;
  }
  await runTask('Checking search results', keywords.length, async progress => {
    const { failed, cost } = await fetchSerps(keywords, d.locale, progress);
    const overlaps = findOverlaps(doc(), serpLookup(doc().locale));
    ui().showToast({
      message: overlaps.length
        ? `${plural(overlaps.length, 'pair')} of pages compete for the same results. They’re flagged in the table.`
        : 'No pages compete for the same results.',
      tone: overlaps.length ? 'warning' : 'info',
      duration: 8000,
    });
    if (failed.length) ui().showToast({ message: `Couldn’t fetch results for ${plural(failed.length, 'keyword')}.`, tone: 'warning' });
    track('overlap_checked', { keywords: keywords.length, overlaps: overlaps.length, cost_usd: Math.round(cost * 10000) / 10000 });
  });
}

// ---------------------------------------------------------------------------
// Briefs
// ---------------------------------------------------------------------------

/** Writes a content brief for one topic, using the live top 10 when keyword data is on. */
export async function generateBrief(id: string, fresh = false): Promise<void> {
  const d = doc();
  const n = d.nodes[id];
  if (!n || ui().busy[id]) return;
  const depth = getDepth(d, id);
  const ancestors = ancestorsOf(d, id);
  const titles = (ids: string[]) => ids.map(c => d.nodes[c]?.title.slice(0, 160)).filter((t): t is string => !!t).slice(0, 60);
  ui().setBusy(id, true);
  try {
    const res = await apiJson<{ brief: Omit<ContentBrief, 'generatedAt'>; cached: boolean; usage: { costUsd: number } }>('brief', {
      businessType: d.businessType,
      sourceContext: d.sourceContext.slice(0, 600),
      audience: d.audience.slice(0, 200),
      location: d.location.slice(0, 100),
      locale: d.locale,
      centralEntity: (d.centralEntity || ancestors[0]?.title || n.title).slice(0, 160),
      fresh,
      page: {
        title: n.title.slice(0, 160),
        targetKeyword: n.targetKeyword.slice(0, 160),
        secondaryKeywords: n.secondaryKeywords.map(k => k.slice(0, 160)).slice(0, 30),
        questions: n.questions.map(q => q.slice(0, 160)).slice(0, 15),
        intent: n.intent,
        section: n.section,
        level: Math.min(depth, MAX_DEPTH) + 1,
        path: ancestors.map(a => a.title.slice(0, 160)),
        children: titles(n.childIds),
        siblings: titles(siblingIds(d, n.parentId).filter(s => s !== id)),
      },
    });
    useMapStore.getState().updateNode(id, { brief: { ...res.brief, generatedAt: new Date().toISOString() } });
    ui().showToast({ message: `Brief ready for “${n.title}”.` });
    track('brief_generated', { cached: res.cached, competitors: res.brief.competitors.length, cost_usd: Math.round((res.usage?.costUsd ?? 0) * 10000) / 10000 });
  } catch (e) {
    ui().showToast({ message: e instanceof AiUnavailable ? e.message : 'The brief couldn’t be generated.', tone: 'warning' });
  } finally {
    ui().setBusy(id, false);
  }
}

// ---------------------------------------------------------------------------
// URLs and links
// ---------------------------------------------------------------------------

export function fillEmptySlugs(): number {
  const patches = slugPatches(doc()).map(p => ({ id: p.id, patch: { slug: p.slug } }));
  const changed = useMapStore.getState().updateNodes(patches);
  ui().showToast({ message: changed ? `Added slugs to ${plural(changed, 'topic')}.` : 'Every topic already has a slug.' });
  track('slugs_filled', { count: changed });
  return changed;
}

export function generateLinkPlan(): void {
  const links = planLinks(doc());
  const manual = links.filter(l => l.kind === 'manual').length;
  useMapStore.getState().setLinks(links);
  ui().showToast({ message: `Planned ${plural(links.length - manual, 'internal link')}${manual ? ` and kept ${plural(manual, 'link')} you added` : ''}.` });
  track('link_plan_generated', { links: links.length });
}

export function addManualLink(from: string, to: string): void {
  const d = doc();
  if (from === to || d.links.some(l => l.from === from && l.to === to)) return;
  const target = d.nodes[to];
  if (!target) return;
  useMapStore.getState().setLinks([...d.links, { from, to, kind: 'manual', anchor: target.targetKeyword || target.title }]);
}

export function removeLink(from: string, to: string): void {
  const d = doc();
  useMapStore.getState().setLinks(d.links.filter(l => !(l.from === from && l.to === to)));
}
