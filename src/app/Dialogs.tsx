import { useEffect, useMemo, useRef, useState } from 'react';
import { TopicalMapDoc } from './model';
import { useMapStore, useUiStore } from './store';
import { docFromOutline, docToOutline } from './tree-ops';
import { FORMAT_LABELS, LONG_LINK_CHARS, encodeShareHash, parseImport } from './io';
import { plural } from './text';
import { track } from './analytics';
import Dialog, { buttonStyles } from './Dialog';
import { cn } from './utils';

const close = () => useUiStore.getState().openDialog(null);

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

export function ImportDialog() {
  const open = useUiStore(s => s.dialog === 'import');
  const hasMap = useMapStore(s => s.doc.rootIds.length > 0);
  const [text, setText] = useState('');
  const [fileName, setFileName] = useState<string | undefined>();
  const [mode, setMode] = useState<'add' | 'replace'>('add');
  const [readError, setReadError] = useState<string | null>(null);
  const textRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) {
      setText('');
      setFileName(undefined);
      setMode('add');
      setReadError(null);
    }
  }, [open]);

  const result = useMemo(() => (text.trim() ? parseImport(text, fileName) : null), [text, fileName]);

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setReadError(null);
    if (file.size > 10 * 1024 * 1024) {
      setReadError('That file is larger than 10 MB. Split it or remove unused columns first.');
      return;
    }
    try {
      setFileName(file.name);
      setText(await file.text());
    } catch {
      setReadError('That file could not be read.');
    }
  };

  const apply = () => {
    if (!result?.ok) return;
    const store = useMapStore.getState();
    if (mode === 'replace' || !hasMap) {
      const doc: TopicalMapDoc =
        result.doc ?? docFromOutline(result.items, { name: result.title ?? '', centralEntity: result.items[0]?.title ?? '' });
      store.replaceDoc(doc);
      useUiStore.getState().select(null);
    } else {
      store.appendRoots(result.items);
    }
    track('map_imported', { format: result.format, mode, topics: result.count });
    useUiStore.getState().showToast({
      message: `Imported ${plural(result.count, 'topic')}.${mode === 'replace' && hasMap ? ' Press Ctrl+Z to undo.' : ''}`,
    });
    close();
  };

  const status = readError
    ? { tone: 'error', text: readError }
    : !result
      ? { tone: 'muted', text: 'Accepts JSON from this tool, CSV, OPML, Markdown, or an indented list.' }
      : result.ok
        ? { tone: 'ok', text: `Found ${plural(result.count, 'topic')} (${FORMAT_LABELS[result.format]}).` }
        : { tone: 'error', text: result.error };

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Import topics"
      description="Paste an outline or choose a file. Anything nested deeper than three levels is moved up to the third level."
      size="lg"
      initialFocusRef={textRef}
      footer={
        <>
          <button type="button" onClick={close} className={buttonStyles.secondary}>
            Cancel
          </button>
          <button type="button" onClick={apply} disabled={!result?.ok} className={buttonStyles.primary}>
            {mode === 'replace' && hasMap ? 'Replace map' : 'Import'}
          </button>
        </>
      }
    >
      <div className="space-y-4">
        <div>
          <label htmlFor="import-text" className="mb-1 block text-xs font-medium text-muted-foreground">
            Paste here
          </label>
          <textarea
            id="import-text"
            ref={textRef}
            value={text}
            onChange={e => {
              setText(e.target.value);
              setFileName(undefined);
            }}
            rows={8}
            placeholder={'Coffee\n  Brewing methods\n    French press\n    Pour over\n  Coffee beans'}
            className="w-full resize-y rounded-md border border-input bg-background/60 p-2 font-mono text-xs text-foreground placeholder:text-muted-foreground/40 focus:outline-none focus:ring-1 focus:ring-primary/50"
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className={cn(buttonStyles.secondary, 'cursor-pointer focus-within:ring-1 focus-within:ring-primary/50')}>
            Choose a file
            <input
              type="file"
              accept=".json,.csv,.tsv,.opml,.xml,.md,.markdown,.txt"
              className="sr-only"
              onChange={e => {
                void onFile(e.target.files?.[0]);
                e.target.value = '';
              }}
            />
          </label>
          {fileName && <span className="truncate text-xs text-muted-foreground">{fileName}</span>}
        </div>
        <p
          role="status"
          className={cn(
            'text-xs',
            status.tone === 'error' ? 'text-destructive' : status.tone === 'ok' ? 'text-emerald-400' : 'text-muted-foreground'
          )}
        >
          {status.text}
        </p>
        {hasMap && (
          <fieldset className="space-y-1.5">
            <legend className="mb-1 text-xs font-medium text-muted-foreground">Your current map</legend>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="import-mode" checked={mode === 'add'} onChange={() => setMode('add')} />
              Keep it and add these topics as new pillars
            </label>
            <label className="flex items-center gap-2 text-sm">
              <input type="radio" name="import-mode" checked={mode === 'replace'} onChange={() => setMode('replace')} />
              Replace it (a copy is kept in this browser, and Ctrl+Z undoes it)
            </label>
          </fieldset>
        )}
      </div>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Share
// ---------------------------------------------------------------------------

export function ShareDialog() {
  const open = useUiStore(s => s.dialog === 'share');
  const doc = useMapStore(s => s.doc);
  const [copied, setCopied] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const url = useMemo(
    () => (open && typeof window !== 'undefined' ? `${window.location.origin}${window.location.pathname}#${encodeShareHash(doc)}` : ''),
    [open, doc]
  );

  useEffect(() => {
    if (open) setCopied(false);
  }, [open]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      track('share_link_copied', { length: url.length });
    } catch {
      inputRef.current?.select();
    }
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      title="Share this map"
      description="The whole map is stored inside the link, so nothing is uploaded. Anyone who opens it gets their own copy to edit."
      footer={
        <>
          <button type="button" onClick={close} className={buttonStyles.secondary}>
            Done
          </button>
          <button type="button" onClick={() => void copy()} className={buttonStyles.primary}>
            {copied ? 'Link copied' : 'Copy link'}
          </button>
        </>
      }
    >
      <label htmlFor="share-url" className="mb-1 block text-xs font-medium text-muted-foreground">
        Link
      </label>
      <input
        id="share-url"
        ref={inputRef}
        readOnly
        value={url}
        onFocus={e => e.currentTarget.select()}
        className="w-full rounded-md border border-input bg-background/60 px-2.5 py-1.5 font-mono text-xs text-foreground focus:outline-none focus:ring-1 focus:ring-primary/50"
      />
      {url.length > LONG_LINK_CHARS && (
        <p className="mt-2 text-xs text-amber-400">
          This link is {url.length.toLocaleString()} characters long, and some apps cut long links short. For large maps, export JSON and send the file instead.
        </p>
      )}
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Opening someone else's shared link
// ---------------------------------------------------------------------------

export function SharedLinkDialog({ shared, onDone }: { shared: TopicalMapDoc | null; onDone: () => void }) {
  const count = shared ? Object.keys(shared.nodes).length : 0;
  const name = shared?.name || 'Shared map';

  const replace = () => {
    if (!shared) return;
    useMapStore.getState().replaceDoc(shared);
    useUiStore.getState().select(null);
    useUiStore.getState().showToast({ message: `Opened “${name}”. Your previous map was saved in this browser; Ctrl+Z undoes this.` });
    track('share_link_opened', { mode: 'replace', topics: count });
    onDone();
  };
  const add = () => {
    if (!shared) return;
    useMapStore.getState().appendRoots(docToOutline(shared));
    useUiStore.getState().showToast({ message: `Added ${plural(count, 'topic')} from “${name}”.` });
    track('share_link_opened', { mode: 'add', topics: count });
    onDone();
  };

  return (
    <Dialog
      open={!!shared}
      onClose={onDone}
      title={`Open “${name}”?`}
      description={`This shared link contains ${plural(count, 'topic')}. You already have a map in this browser.`}
      footer={
        <>
          <button type="button" onClick={onDone} className={buttonStyles.secondary}>
            Keep my map
          </button>
          <button type="button" onClick={add} className={buttonStyles.secondary}>
            Add to my map
          </button>
          <button type="button" onClick={replace} className={buttonStyles.primary}>
            Replace my map
          </button>
        </>
      }
    />
  );
}

// ---------------------------------------------------------------------------
// Keyboard shortcuts
// ---------------------------------------------------------------------------

const SHORTCUTS: [string, string][] = [
  ['↑ ↓', 'Move between topics'],
  ['→ ←', 'Expand, collapse, or go to parent'],
  ['Enter', 'Add a topic below the selected one'],
  ['Tab / Shift+Tab', 'While typing a new topic: indent or outdent it'],
  ['F2 or double-click', 'Rename'],
  ['Space', 'Open topic details'],
  ['Alt+↑ / Alt+↓', 'Move the topic up or down'],
  ['Alt+→ / Alt+←', 'Indent or outdent the topic'],
  ['Delete', 'Delete the topic (with undo)'],
  ['Ctrl+Z / Ctrl+Shift+Z', 'Undo and redo (⌘ on Mac)'],
  ['/', 'Search topics'],
  ['Ctrl+V', 'Paste an outline into the map'],
  ['?', 'Show these shortcuts'],
];

export function ShortcutsDialog() {
  const open = useUiStore(s => s.dialog === 'shortcuts');
  return (
    <Dialog open={open} onClose={close} title="Keyboard shortcuts" size="md">
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
        {SHORTCUTS.map(([keys, what]) => (
          <div key={keys} className="contents">
            <dt>
              <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 font-mono text-xs">{keys}</kbd>
            </dt>
            <dd className="text-muted-foreground">{what}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Clear map
// ---------------------------------------------------------------------------

export function ClearDialog() {
  const open = useUiStore(s => s.dialog === 'clear');
  const count = useMapStore(s => Object.keys(s.doc.nodes).length);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const clear = () => {
    useMapStore.getState().clear();
    useUiStore.getState().select(null);
    useUiStore.getState().showToast({ message: 'Map cleared. Ctrl+Z brings it back.' });
    track('map_cleared', { topics: count });
    close();
  };
  return (
    <Dialog
      open={open}
      onClose={close}
      title="Clear the whole map?"
      description={`This removes all ${plural(count, 'topic')}. You can undo it with Ctrl+Z until you leave the page, and a copy is kept in this browser.`}
      size="sm"
      initialFocusRef={cancelRef}
      footer={
        <>
          <button ref={cancelRef} type="button" onClick={close} className={buttonStyles.secondary}>
            Cancel
          </button>
          <button type="button" onClick={clear} className={buttonStyles.danger}>
            Clear map
          </button>
        </>
      }
    />
  );
}
