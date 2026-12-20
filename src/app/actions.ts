import { track } from './analytics';
import { useMapStore, useUiStore } from './store';
import { plural } from './text';
import { collectSubtree, siblingIds } from './tree-ops';

/** Deletes a topic and its branch, with an Undo button that puts it back exactly. */
export function deleteWithUndo(id: string): void {
  const { doc } = useMapStore.getState();
  const node = doc.nodes[id];
  if (!node) return;
  const below = collectSubtree(doc, id).length - 1;
  const siblings = siblingIds(doc, node.parentId);
  const i = siblings.indexOf(id);
  const nextSelection = siblings[i + 1] ?? siblings[i - 1] ?? node.parentId;

  const snapshot = useMapStore.getState().deleteNode(id);
  if (!snapshot) return;
  const ui = useUiStore.getState();
  if (ui.selectedId && !useMapStore.getState().doc.nodes[ui.selectedId]) ui.select(nextSelection ?? null);
  ui.showToast({
    message: below ? `Deleted “${node.title}” and ${plural(below, 'topic')} under it.` : `Deleted “${node.title}”.`,
    actionLabel: 'Undo',
    onAction: () => {
      if (useMapStore.getState().restore(snapshot)) useUiStore.getState().select(id);
    },
  });
  track('topic_deleted', { descendants: below });
}

/** Opens the typing row straight after a topic, at the same level. */
export function startPendingAfter(id: string): void {
  const { doc } = useMapStore.getState();
  const n = doc.nodes[id];
  if (!n) return;
  useUiStore.getState().setPending({ parentId: n.parentId, index: siblingIds(doc, n.parentId).indexOf(id) + 1 });
}

/** Opens the typing row as the last child of a topic. */
export function startPendingChild(id: string): void {
  const { doc } = useMapStore.getState();
  const n = doc.nodes[id];
  if (!n) return;
  const ui = useUiStore.getState();
  ui.setCollapsed(id, false);
  ui.setPending({ parentId: id, index: n.childIds.length });
}

export function startPendingRoot(): void {
  useUiStore.getState().setPending({ parentId: null, index: useMapStore.getState().doc.rootIds.length });
}

export function addTemplateClusters(id: string): void {
  const added = useMapStore.getState().addTemplateClusters(id);
  if (added > 0) {
    useUiStore.getState().setCollapsed(id, false);
    useUiStore.getState().showToast({ message: `Added ${plural(added, 'template cluster')}.` });
    track('template_clusters_added', { count: added });
  }
}

/** Shows a short message when a move isn't allowed, so keys never fail silently. */
export function explainBlockedMove(kind: 'indent' | 'outdent' | 'up' | 'down'): void {
  const message = {
    indent: 'Can’t indent: there’s no topic above at this level, or the branch would go deeper than three levels.',
    outdent: 'Already at the top level.',
    up: 'Already first at this level.',
    down: 'Already last at this level.',
  }[kind];
  useUiStore.getState().showToast({ message, duration: 2500 });
}

export type MoveKind = 'indent' | 'outdent' | 'up' | 'down';

export function moveTopic(id: string, kind: MoveKind): boolean {
  const s = useMapStore.getState();
  const ok = kind === 'indent' ? s.indent(id) : kind === 'outdent' ? s.outdent(id) : kind === 'up' ? s.moveUp(id) : s.moveDown(id);
  if (!ok) explainBlockedMove(kind);
  else {
    const parent = useMapStore.getState().doc.nodes[id]?.parentId;
    if (parent) useUiStore.getState().setCollapsed(parent, false);
  }
  return ok;
}
