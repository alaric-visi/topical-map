import { useEffect, useRef, useState } from 'react';
import { useMapStore, useUiStore } from './store';
import { SavedMap, deleteSavedMap, duplicateCurrentMap, listSavedMaps, openSavedMap, startNewMap, storageUsed } from './projects';
import Dialog, { buttonStyles } from './Dialog';
import { plural } from './text';
import { track } from './analytics';

const close = () => useUiStore.getState().openDialog(null);
const toast = (message: string) => useUiStore.getState().showToast({ message });
const date = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};

export default function MapsDialog() {
  const open = useUiStore(s => s.dialog === 'maps');
  const doc = useMapStore(s => s.doc);
  const [saved, setSaved] = useState<SavedMap[]>([]);
  const [confirming, setConfirming] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const newRef = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>();

  const refresh = () => setSaved(listSavedMaps());
  useEffect(() => {
    if (open) {
      refresh();
      setError(null);
      setConfirming(null);
    }
  }, [open]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const result = (r: { ok: true } | { ok: false; message: string }, message: string) => {
    if (!r.ok) {
      setError(r.message);
      return;
    }
    close();
    toast(message);
  };

  const used = storageUsed();
  const currentName = doc.name || doc.centralEntity || 'Untitled map';

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Your maps"
      description="Maps are kept in this browser only. To move one to another device or share it, export JSON or use a share link."
      initialFocusRef={newRef}
      footer={
        <>
          <button type="button" onClick={close} className={buttonStyles.secondary}>
            Close
          </button>
          <button
            ref={newRef}
            type="button"
            onClick={() => {
              track('map_created', {});
              result(startNewMap(), doc.rootIds.length ? `Started a new map. “${currentName}” is saved in Your maps.` : 'Started a new map.');
            }}
            className={buttonStyles.primary}
          >
            New map
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-primary/40 bg-primary/5 p-3">
          <div>
            <p className="text-sm font-medium text-foreground">{currentName}</p>
            <p className="text-xs text-muted-foreground">Open now · {plural(Object.keys(doc.nodes).length, 'topic')}</p>
          </div>
          <button
            type="button"
            disabled={!doc.rootIds.length}
            onClick={() => {
              const r = duplicateCurrentMap();
              if (r.ok) {
                refresh();
                toast(`Saved a copy as “${r.copy.name}”.`);
              } else setError(r.message);
            }}
            className={buttonStyles.secondary}
          >
            Duplicate
          </button>
        </div>

        {saved.length > 0 ? (
          <ul className="divide-y divide-border rounded-md border border-border" aria-label="Saved maps">
            {saved.map(m => (
              <li key={m.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-foreground">{m.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {plural(m.topics, 'topic')} · changed {date(m.updatedAt)}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    track('map_opened', {});
                    result(openSavedMap(m.id), `Opened “${m.name}”.`);
                  }}
                  className={buttonStyles.secondary}
                  aria-label={`Open ${m.name}`}
                >
                  Open
                </button>
                <button
                  type="button"
                  onClick={() => {
                    if (confirming === m.id) {
                      deleteSavedMap(m.id);
                      setConfirming(null);
                      refresh();
                      toast(`Deleted “${m.name}”.`);
                      return;
                    }
                    setConfirming(m.id);
                    clearTimeout(timer.current);
                    timer.current = setTimeout(() => setConfirming(null), 4000);
                  }}
                  className={confirming === m.id ? buttonStyles.danger : buttonStyles.secondary}
                  aria-label={confirming === m.id ? `Confirm deleting ${m.name}` : `Delete ${m.name}`}
                >
                  {confirming === m.id ? 'Confirm delete' : 'Delete'}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm text-muted-foreground">No other maps yet. Starting a new map keeps this one here.</p>
        )}

        {error && (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        )}
        <p className="text-xs text-muted-foreground">
          Using about {(used / 1024 / 1024).toFixed(1)} MB of the roughly 5 MB your browser allows this site.
        </p>
      </div>
    </Dialog>
  );
}
