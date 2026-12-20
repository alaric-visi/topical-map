import { BUSINESS_LABELS, CLUSTERS_PER_PILLAR, MAX_DEPTH, OutlineItem, TopicalMapDoc } from './model';
import { beginBatch, endBatch, useMapStore, useUiStore } from './store';
import { allTitles, ancestorsOf, countItems, getDepth } from './tree-ops';
import { AiUnavailable, AiUsage, aiStream, loadAiStatus } from './ai';
import { addTemplateClusters } from './actions';
import { plural, titleKey } from './text';
import { track } from './analytics';

const PARALLEL_FILLS = 3;
const MAX_FILL_CLUSTERS = 10;

const doc = () => useMapStore.getState().doc;
const ui = () => useUiStore.getState();

/** Reasons AI was never going to work here: no need to announce falling back. */
const QUIET_FALLBACK = new Set(['not_installed', 'not_configured', 'unreachable']);

function siteDetails(d: TopicalMapDoc) {
  return {
    businessType: d.businessType,
    sourceContext: d.sourceContext.slice(0, 600),
    audience: d.audience.slice(0, 200),
    location: d.location.slice(0, 100),
    locale: d.locale,
    size: ui().mapSize,
  };
}

/** Removes items whose titles already exist in the map (or repeat within the batch). */
function onlyNew(items: OutlineItem[], d: TopicalMapDoc): OutlineItem[] {
  const seen = new Set(allTitles(d, 5000).map(titleKey));
  const keep = (list: OutlineItem[]): OutlineItem[] =>
    list.filter(item => {
      const k = titleKey(item.title);
      if (!k || seen.has(k)) return false;
      seen.add(k);
      item.children = keep(item.children);
      return true;
    });
  return keep(items);
}

function limiter(max: number) {
  let active = 0;
  const queue: (() => void)[] = [];
  const next = () => {
    if (active >= max || !queue.length) return;
    active++;
    queue.shift()!();
  };
  return <T>(task: () => Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      queue.push(() =>
        task()
          .then(resolve, reject)
          .finally(() => {
            active--;
            next();
          })
      );
      next();
    });
}

interface Tally {
  added: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

function addUsage(t: Tally, usage: AiUsage | null) {
  if (!usage) return;
  t.inputTokens += usage.inputTokens;
  t.outputTokens += usage.outputTokens;
  t.costUsd += usage.costUsd ?? 0;
}

/** Fills a pillar's empty clusters with supporting articles. Returns topics added. */
async function fillPillar(pillarId: string, signal: AbortSignal, tally: Tally): Promise<number> {
  const d = doc();
  const pillar = d.nodes[pillarId];
  if (!pillar) return 0;
  const clusters = pillar.childIds
    .map((id, i) => ({ key: `c${i + 1}`, id, node: d.nodes[id] }))
    .filter(c => c.node && c.node.childIds.length === 0)
    .slice(0, MAX_FILL_CLUSTERS);
  if (!clusters.length) return 0;

  ui().setBusy(pillarId, true);
  let added = 0;
  try {
    const body = {
      ...siteDetails(d),
      mode: 'fill',
      centralEntity: (d.centralEntity || pillar.title).slice(0, 160),
      existingTitles: allTitles(d, 500).map(t => t.slice(0, 160)),
      pillar: { title: pillar.title.slice(0, 160), targetKeyword: pillar.targetKeyword.slice(0, 160) },
      clusters: clusters.map(c => ({ key: c.key, title: c.node.title.slice(0, 160), targetKeyword: c.node.targetKeyword.slice(0, 160) })),
    };
    for await (const ev of aiStream('expand', body, signal)) {
      if (ev.type === 'cluster') {
        const target = clusters.find(c => c.key === ev.key);
        const current = target && doc().nodes[target.id];
        if (!current) continue;
        const items = onlyNew(ev.items, doc());
        added += useMapStore.getState().insertItems(target!.id, current.childIds.length, items).length;
      } else if (ev.type === 'done') addUsage(tally, ev.usage);
    }
  } finally {
    ui().setBusy(pillarId, false);
  }
  tally.added += added;
  return added;
}

/**
 * Writes a new pillar's clusters and their supporting articles in one request.
 * Each pillar gets its own request so no single call outlasts the host's time limit.
 */
async function buildPillar(pillarId: string, signal: AbortSignal, tally: Tally): Promise<number> {
  const d = doc();
  const pillar = d.nodes[pillarId];
  if (!pillar) return 0;
  ui().setBusy(pillarId, true);
  let added = 0;
  try {
    const body = {
      ...siteDetails(d),
      mode: 'more',
      centralEntity: (d.centralEntity || pillar.title).slice(0, 160),
      existingTitles: allTitles(d, 500).map(t => t.slice(0, 160)),
      count: CLUSTERS_PER_PILLAR[ui().mapSize],
      target: {
        title: pillar.title.slice(0, 160),
        targetKeyword: pillar.targetKeyword.slice(0, 160),
        depth: 0,
        path: [],
        existingChildren: pillar.childIds.map(c => d.nodes[c]?.title.slice(0, 160) ?? '').filter(Boolean),
      },
    };
    for await (const ev of aiStream('expand', body, signal)) {
      if (ev.type === 'item') {
        const current = doc().nodes[pillarId];
        if (!current) break;
        const items = onlyNew([ev.item], doc());
        if (useMapStore.getState().insertItems(pillarId, current.childIds.length, items).length) added += countItems(items);
      } else if (ev.type === 'done') addUsage(tally, ev.usage);
    }
  } finally {
    ui().setBusy(pillarId, false);
  }
  tally.added += added;
  return added;
}

function templatePillar(seed: string, reason: string | null): void {
  const id = useMapStore.getState().addPillarFromKeyword(seed);
  if (!id) {
    ui().showToast({ message: `“${seed}” is already in your map.`, tone: 'warning' });
    return;
  }
  ui().setCollapsed(id, false);
  ui().select(id);
  if (reason) {
    ui().showToast({ message: `${reason} Used the ${BUSINESS_LABELS[doc().businessType].toLowerCase()} template instead.`, tone: 'warning', duration: 8000 });
  }
  track('map_generated', { source: 'template', business: doc().businessType });
}

/**
 * Generates a map from a seed keyword. With AI: plans the pillars, then writes
 * each pillar's clusters and supporting articles in parallel as pillars arrive.
 * Without AI: adds a pillar from the business-type template.
 * The whole run undoes in one step.
 */
export async function generateMap(seedInput: string): Promise<void> {
  const seed = seedInput.trim().slice(0, 120);
  if (!seed || ui().generation) return;
  const controller = new AbortController();
  ui().setGeneration({ seed, source: 'ai', phase: 'checking', pillarsTotal: 0, pillarsDone: 0, cancel: () => controller.abort() });
  beginBatch();
  const started = Date.now();
  const tally: Tally = { added: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
  const fills: Promise<number>[] = [];
  let failedFills = 0;
  try {
    const status = await loadAiStatus();
    if (!status.ai) {
      templatePillar(seed, null);
      return;
    }
    const d = doc();
    if (!d.name) useMapStore.getState().updateMeta({ name: seed });
    ui().updateGeneration({ phase: 'planning' });
    const queue = limiter(PARALLEL_FILLS);
    let pillars = 0;
    let planError: unknown = null;
    try {
      const body = { ...siteDetails(d), seed, existingPillars: d.rootIds.map(id => d.nodes[id]?.title.slice(0, 160) ?? '') };
      for await (const ev of aiStream('plan', body, controller.signal)) {
        if (ev.type === 'meta') {
          const current = doc();
          if (ev.centralEntity && !current.centralEntity) useMapStore.getState().updateMeta({ centralEntity: ev.centralEntity });
          if (ev.sourceContext && !current.sourceContext) useMapStore.getState().updateMeta({ sourceContext: ev.sourceContext });
        } else if (ev.type === 'pillar') {
          const [item] = onlyNew([ev.item], doc());
          if (!item) continue;
          const [id] = useMapStore.getState().appendRoots([item]);
          if (!id) continue;
          tally.added += countItems([item]);
          pillars++;
          ui().setCollapsed(id, false);
          if (pillars === 1) ui().select(id);
          ui().updateGeneration({ pillarsTotal: pillars, phase: 'filling' });
          fills.push(
            queue(() => buildPillar(id, controller.signal, tally)).then(
              n => {
                ui().updateGeneration({ pillarsDone: (ui().generation?.pillarsDone ?? 0) + 1 });
                return n;
              },
              e => {
                failedFills++;
                ui().updateGeneration({ pillarsDone: (ui().generation?.pillarsDone ?? 0) + 1 });
                throw e;
              }
            )
          );
        } else if (ev.type === 'done') addUsage(tally, ev.usage);
      }
    } catch (e) {
      planError = e;
    }
    await Promise.allSettled(fills);

    if (controller.signal.aborted) {
      ui().showToast({ message: tally.added ? `Stopped. Kept the ${plural(tally.added, 'topic')} generated so far.` : 'Generation stopped.' });
      return;
    }
    if (pillars === 0) {
      const err = planError instanceof AiUnavailable ? planError : new AiUnavailable('The AI didn’t return any new pillars.', 'empty');
      templatePillar(seed, QUIET_FALLBACK.has(err.code) ? null : err.message);
      track('ai_fallback', { code: err.code });
      return;
    }
    const problems = [
      planError ? 'The plan stopped early.' : '',
      failedFills ? `${plural(failedFills, 'pillar')} couldn’t be finished; use “Add clusters with AI” on them to retry.` : '',
    ].filter(Boolean);
    ui().showToast({
      message: `Generated ${plural(tally.added, 'topic')} with AI.${problems.length ? ' ' + problems.join(' ') : ''}`,
      tone: problems.length ? 'warning' : 'info',
      duration: problems.length ? 9000 : 5000,
    });
    track('ai_map_generated', {
      pillars,
      topics: tally.added,
      size: ui().mapSize,
      business: doc().businessType,
      seconds: Math.round((Date.now() - started) / 1000),
      input_tokens: tally.inputTokens,
      output_tokens: tally.outputTokens,
      cost_usd: Math.round(tally.costUsd * 10000) / 10000,
      failed_fills: failedFills,
    });
  } finally {
    endBatch();
    ui().setGeneration(null);
    void loadAiStatus(true);
  }
}

/** Adds new clusters (under a pillar) or supporting articles (under a cluster). */
export async function expandWithAi(id: string): Promise<void> {
  const d = doc();
  const node = d.nodes[id];
  if (!node || ui().busy[id]) return;
  const depth = getDepth(d, id);
  if (depth >= MAX_DEPTH) return;
  const controller = new AbortController();
  ui().setBusy(id, true);
  beginBatch();
  const tally: Tally = { added: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
  try {
    const body = {
      ...siteDetails(d),
      mode: 'more',
      centralEntity: (d.centralEntity || ancestorsOf(d, id)[0]?.title || node.title).slice(0, 160),
      existingTitles: allTitles(d, 500).map(t => t.slice(0, 160)),
      count: depth === 0 ? 3 : 4,
      target: {
        title: node.title.slice(0, 160),
        targetKeyword: node.targetKeyword.slice(0, 160),
        depth,
        path: ancestorsOf(d, id).map(a => a.title.slice(0, 160)),
        existingChildren: node.childIds.map(c => d.nodes[c]?.title.slice(0, 160) ?? '').filter(Boolean).slice(0, 60),
      },
    };
    for await (const ev of aiStream('expand', body, controller.signal)) {
      if (ev.type === 'item') {
        const current = doc().nodes[id];
        if (!current) break;
        const items = onlyNew([ev.item], doc());
        const ids = useMapStore.getState().insertItems(id, current.childIds.length, items);
        if (ids.length) tally.added += countItems(items);
      } else if (ev.type === 'done') addUsage(tally, ev.usage);
    }
    ui().setCollapsed(id, false);
    ui().showToast({ message: tally.added ? `Added ${plural(tally.added, 'topic')} with AI.` : 'The AI found nothing new to add here.' });
    track('ai_expanded', { level: depth + 1, topics: tally.added, cost_usd: Math.round(tally.costUsd * 10000) / 10000 });
  } catch (e) {
    const err = e instanceof AiUnavailable ? e : new AiUnavailable('The AI couldn’t finish this request.', 'ai_failed');
    if (depth === 0) {
      ui().showToast({ message: `${err.message} Adding template clusters instead.`, tone: 'warning' });
      addTemplateClusters(id);
    } else {
      ui().showToast({ message: err.message, tone: 'warning' });
    }
    track('ai_fallback', { code: err.code, action: 'expand' });
  } finally {
    endBatch();
    ui().setBusy(id, false);
  }
}

/** Fills a pillar's empty clusters with supporting articles. */
export async function fillEmptyClustersWithAi(pillarId: string): Promise<void> {
  if (ui().busy[pillarId]) return;
  const controller = new AbortController();
  beginBatch();
  const tally: Tally = { added: 0, inputTokens: 0, outputTokens: 0, costUsd: 0 };
  try {
    const added = await fillPillar(pillarId, controller.signal, tally);
    ui().showToast({ message: added ? `Added ${plural(added, 'supporting article')} with AI.` : 'Every cluster here already has articles.' });
    track('ai_filled', { topics: added, cost_usd: Math.round(tally.costUsd * 10000) / 10000 });
  } catch (e) {
    ui().showToast({ message: e instanceof AiUnavailable ? e.message : 'The AI couldn’t finish this request.', tone: 'warning' });
  } finally {
    endBatch();
  }
}

export function hasEmptyClusters(d: TopicalMapDoc, pillarId: string): boolean {
  const p = d.nodes[pillarId];
  return !!p && p.parentId === null && p.childIds.some(c => d.nodes[c] && d.nodes[c].childIds.length === 0);
}

