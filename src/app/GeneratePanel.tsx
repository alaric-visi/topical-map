import { useEffect, useId, useRef, useState } from 'react';
import { ChevronRight, Loader2, Sparkles, Square } from 'lucide-react';
import { MAP_SIZES, MAP_SIZE_LABELS, MapSize } from './model';
import { AiStatus, Generation, useUiStore } from './store';
import { loadAiStatus, setTurnstileContainer } from './ai';
import { generateMap } from './generation';
import { SelectField } from './Fields';
import SiteFields from './SiteFields';
import { buttonStyles } from './Dialog';
import { cn } from './utils';

function AiStatusLine({ ai }: { ai: AiStatus | null }) {
  if (!ai) return null;
  if (!ai.ai) {
    return (
      <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
        <span className="h-1.5 w-1.5 rounded-full bg-signal" aria-hidden="true" />
        Templates only: {ai.reason === 'misconfigured' ? 'AI generation is misconfigured on this site.' : 'AI generation isn’t set up here.'}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-2 text-xs text-muted-foreground">
      <span className="h-1.5 w-1.5 rounded-full bg-success" aria-hidden="true" />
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

/** The seed keyword form: a slim bar above the views, or the whole opening statement when `start` is set. */
export default function GeneratePanel({ start = false }: { start?: boolean }) {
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
    <div className={start ? 'flex min-h-0 flex-col justify-end overflow-y-auto px-2 pb-6 pt-4 xl:px-7' : 'shrink-0 px-5 pb-3'}>
      {start && (
        <>
          <h2 className="max-w-[14ch] text-[clamp(2.5rem,min(5vw,9vh),4.5rem)] font-normal leading-[0.98] tracking-[-0.035em]">
            Plan <span className="text-accent">every page</span> your topic needs.
          </h2>
          <p className="mb-7 mt-5 max-w-[52ch] text-base leading-relaxed text-muted-foreground">
            Enter a seed keyword to get pillars, clusters and supporting articles, ready for briefs, internal links and a sitemap audit.
          </p>
        </>
      )}
      <div className="flex items-center gap-2 rounded-full border border-input bg-card p-1 transition-colors focus-within:border-foreground focus-within:ring-1 focus-within:ring-foreground hover:border-muted-foreground">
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
          className={cn('min-w-0 flex-1 bg-transparent pl-4 text-foreground placeholder:text-muted-foreground focus:outline-none', start ? 'text-base' : 'text-sm')}
        />
        {generation ? (
          <button type="button" onClick={generation.cancel} className={cn(buttonStyles.secondary, 'shrink-0 gap-1.5', start && 'px-5 py-2.5')}>
            <Square className="h-3.5 w-3.5" aria-hidden="true" />
            Stop
          </button>
        ) : (
          <button type="button" onClick={run} className={cn(buttonStyles.primary, 'shrink-0 gap-1.5', start && 'px-5 py-2.5')}>
            {ai?.ai && <Sparkles className="h-3.5 w-3.5" aria-hidden="true" />}
            Generate map
          </button>
        )}
      </div>

      <div className="mt-2.5 flex flex-wrap items-center gap-x-5 gap-y-1.5 px-4 text-xs">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={optionsId}
          onClick={() => setOpen(o => !o)}
          className="flex items-center gap-1 font-medium text-accent transition-colors hover:text-foreground"
        >
          <ChevronRight className={cn('h-3.5 w-3.5 transition-transform', open && 'rotate-90')} aria-hidden="true" />
          Tailor it to your site
        </button>
        <AiStatusLine ai={ai} />
      </div>

      {open && (
        <div id={optionsId} className={cn('mt-3 grid gap-4 rounded-lg bg-panel p-4 md:grid-cols-2', !start && 'max-h-[36dvh] overflow-y-auto')}>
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
            <p className="text-xs leading-snug text-muted-foreground md:col-span-2">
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
