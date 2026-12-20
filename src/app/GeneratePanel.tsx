import { useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, Loader2, Sparkles, Square } from 'lucide-react';
import { MAP_SIZES, MAP_SIZE_LABELS, MapSize } from './model';
import { AiStatus, Generation, useUiStore } from './store';
import { loadAiStatus, setTurnstileContainer } from './ai';
import { generateMap } from './generation';
import { SelectField } from './Fields';
import SiteFields from './SiteFields';
import { cn } from './utils';

function AiStatusLine({ ai }: { ai: AiStatus | null }) {
  if (!ai) return null;
  if (!ai.ai) {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-2 px-2.5 py-0.5 text-[11px] text-muted-foreground">
        <span className="h-1.5 w-1.5 rounded-full bg-studio-amber/80" aria-hidden="true" />
        Templates only: {ai.reason === 'misconfigured' ? 'AI generation is misconfigured on this site.' : 'AI generation isn’t set up here.'}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-surface-2 px-2.5 py-0.5 text-[11px] text-muted-foreground">
      <span className="h-1.5 w-1.5 rounded-full bg-studio-emerald" aria-hidden="true" />
      {ai.remainingMaps === undefined
        ? 'AI generation on'
        : `AI generation on: ${ai.remainingMaps} of ${ai.dailyLimit} maps left today`}
    </span>
  );
}

function Progress({ generation }: { generation: Generation }) {
  const text =
    generation.phase === 'checking'
      ? 'Getting ready…'
      : generation.phase === 'planning'
        ? `Planning pillars for “${generation.seed}”…`
        : `Writing clusters and articles: ${generation.pillarsDone} of ${generation.pillarsTotal} pillars done…`;
  return (
    <p className="mt-2 flex items-center gap-2 text-xs text-muted-foreground">
      <Loader2 className="h-3.5 w-3.5 shrink-0 motion-safe:animate-spin" aria-hidden="true" />
      {text}
    </p>
  );
}

export default function GeneratePanel() {
  const [keyword, setKeyword] = useState('');
  const [open, setOpen] = useState(false);
  const generation = useUiStore(s => s.generation);
  const ai = useUiStore(s => s.ai);
  const mapSize = useUiStore(s => s.mapSize);
  const turnstileRef = useRef<HTMLDivElement>(null);
  const optionsId = useId();

  useEffect(() => {
    setTurnstileContainer(turnstileRef.current);
    void loadAiStatus();
    return () => setTurnstileContainer(null);
  }, []);

  const run = () => {
    const seed = keyword.trim();
    if (!seed) return;
    setKeyword('');
    void generateMap(seed);
  };

  return (
    <div className="border-b border-border bg-panel/70 px-4 py-3">
      <div className="flex flex-wrap gap-2">
        <input
          type="text"
          value={keyword}
          onChange={e => setKeyword(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && !generation) run();
          }}
          maxLength={120}
          aria-label="Seed keyword"
          placeholder="Enter a seed keyword, e.g. espresso machines"
          className="min-w-[12rem] flex-1 rounded-md border border-input bg-card px-3.5 py-2 font-mono text-sm text-foreground placeholder:text-muted-foreground/60 transition-colors focus:border-white/35 focus:outline-none focus:ring-2 focus:ring-white/15"
        />
        {generation ? (
          <button
            type="button"
            onClick={generation.cancel}
            className="flex items-center gap-1.5 rounded-md border border-border bg-card px-4 py-2 text-sm font-medium text-foreground transition-colors hover:bg-muted"
          >
            <Square className="h-3.5 w-3.5" aria-hidden="true" />
            Stop
          </button>
        ) : (
          <button
            type="button"
            onClick={run}
            className="flex items-center gap-1.5 rounded-md bg-primary px-4 py-2 text-sm font-semibold text-primary-foreground transition-all hover:bg-primary/90 active:scale-[0.98]"
          >
            {ai?.ai && <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
            Generate map
          </button>
        )}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={optionsId}
          onClick={() => setOpen(o => !o)}
          className="flex items-center gap-1 font-medium text-foreground/80 transition-colors hover:text-foreground"
        >
          <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-90')} aria-hidden="true" />
          Tailor it to your site
        </button>
        <AiStatusLine ai={ai} />
      </div>

      {open && (
        <div id={optionsId} className="mt-3 grid gap-4 rounded-lg border border-border bg-surface-2 p-3.5 md:grid-cols-2">
          <div className="md:col-span-2 md:max-w-xs">
            <SelectField<MapSize>
              label="Map size (AI)"
              value={mapSize}
              options={MAP_SIZES.map(s => [s, MAP_SIZE_LABELS[s]])}
              onChange={size => useUiStore.getState().setMapSize(size)}
            />
          </div>
          <div className="md:col-span-2">
            <SiteFields />
          </div>
          {ai?.ai && (
            <p className="text-[11px] leading-snug text-muted-foreground md:col-span-2">
              AI generation sends your keyword, these details and your existing topic titles to DeepSeek’s API. Your map itself stays in this browser.
            </p>
          )}
        </div>
      )}

      {generation && (
        <div role="status" aria-live="polite">
          <Progress generation={generation} />
        </div>
      )}
      <div ref={turnstileRef} className="mt-2 empty:hidden" />
    </div>
  );
}
