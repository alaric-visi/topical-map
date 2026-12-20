import { useMemo } from 'react';
import { serpLookup, useMapStore, useSerpStore } from './store';
import { Overlap, findOverlaps } from './seo';

export type NodeOverlap = { other: string; shared: number; reason: Overlap['reason'] };

/** Pages competing for the same results, by topic, recomputed as the map or stored results change. */
export function useOverlaps(): Map<string, NodeOverlap[]> {
  const doc = useMapStore(s => s.doc);
  const entries = useSerpStore(s => s.entries);
  return useMemo(() => {
    const byNode = new Map<string, NodeOverlap[]>();
    const add = (id: string, o: NodeOverlap) => byNode.set(id, [...(byNode.get(id) ?? []), o]);
    for (const o of findOverlaps(doc, serpLookup(doc.locale, entries))) {
      add(o.a, { other: o.b, shared: o.shared, reason: o.reason });
      add(o.b, { other: o.a, shared: o.shared, reason: o.reason });
    }
    return byNode;
  }, [doc, entries]);
}
