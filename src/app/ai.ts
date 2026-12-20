import { OutlineItem } from './model';
import { AiStatus, useUiStore } from './store';

export const API_BASE = '/api/topical-map';

const NOT_SET_UP = 'AI generation isn’t set up on this site, so maps use templates.';

export class AiUnavailable extends Error {
  constructor(
    message: string,
    readonly code: string
  ) {
    super(message);
  }
}

export type AiEvent =
  | { type: 'meta'; centralEntity?: string; sourceContext?: string }
  | { type: 'pillar'; item: OutlineItem }
  | { type: 'cluster'; key: string; items: OutlineItem[] }
  | { type: 'item'; item: OutlineItem }
  | { type: 'done'; cached: boolean; truncated: boolean; usage: AiUsage | null };

export interface AiUsage {
  model: string;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
}

// ---------------------------------------------------------------------------
// Status
// ---------------------------------------------------------------------------

let statusRequest: Promise<AiStatus> | null = null;

/** Asks the server whether AI is available. A static site with no API answers "no". */
export function loadAiStatus(force = false): Promise<AiStatus> {
  const known = useUiStore.getState().ai;
  if (known && !force) return Promise.resolve(known);
  if (statusRequest && !force) return statusRequest;
  statusRequest = (async () => {
    let status: AiStatus;
    try {
      const res = await fetch(`${API_BASE}/status`, { headers: { accept: 'application/json' } });
      const type = res.headers.get('content-type') ?? '';
      status = res.ok && type.includes('json') ? ((await res.json()) as AiStatus) : { ai: false, reason: 'not_installed', message: NOT_SET_UP };
    } catch {
      status = { ai: false, reason: 'unreachable', message: NOT_SET_UP };
    }
    useUiStore.getState().setAi(status);
    statusRequest = null;
    return status;
  })();
  return statusRequest;
}

// ---------------------------------------------------------------------------
// Turnstile (only when the site has it configured)
// ---------------------------------------------------------------------------

interface TurnstileApi {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  remove: (id: string) => void;
}

declare global {
  interface Window {
    turnstile?: TurnstileApi;
  }
}

let container: HTMLElement | null = null;
let scriptLoad: Promise<void> | null = null;

/** The generate panel provides a spot for the widget, which only shows if a visitor must interact. */
export function setTurnstileContainer(el: HTMLElement | null): void {
  container = el;
}

function loadTurnstile(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  scriptLoad ??= new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      scriptLoad = null;
      reject(new AiUnavailable('The bot check couldn’t load. Check your connection or ad blocker.', 'turnstile_load'));
    };
    document.head.appendChild(script);
  });
  return scriptLoad;
}

async function turnstileToken(siteKey: string): Promise<string> {
  await loadTurnstile();
  const api = window.turnstile;
  if (!api || !container) throw new AiUnavailable('The bot check couldn’t start.', 'turnstile_load');
  const host = document.createElement('div');
  container.appendChild(host);
  return new Promise<string>((resolve, reject) => {
    let id = '';
    const finish = (fn: () => void) => {
      window.clearTimeout(timer);
      fn();
      window.setTimeout(() => {
        try {
          api.remove(id);
        } catch {
          // already gone
        }
        host.remove();
      }, 0);
    };
    const timer = window.setTimeout(() => finish(() => reject(new AiUnavailable('The bot check timed out.', 'turnstile_timeout'))), 60000);
    id = api.render(host, {
      sitekey: siteKey,
      appearance: 'interaction-only',
      callback: (token: string) => finish(() => resolve(token)),
      'error-callback': () => finish(() => reject(new AiUnavailable('The bot check didn’t pass. Please try again.', 'turnstile_failed'))),
    });
  });
}

// ---------------------------------------------------------------------------
// Streaming requests
// ---------------------------------------------------------------------------

let session: { token: string; exp: number } | null = null;

function currentSession(): string | undefined {
  return session && session.exp - 30000 > Date.now() ? session.token : undefined;
}

async function* readNdjson(res: Response): AsyncGenerator<Record<string, unknown>> {
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  for (;;) {
    const { done, value } = await reader.read();
    if (value) buf += decoder.decode(value, { stream: true });
    let idx: number;
    while ((idx = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, idx).trim();
      buf = buf.slice(idx + 1);
      if (!line) continue;
      try {
        yield JSON.parse(line) as Record<string, unknown>;
      } catch {
        // skip a malformed line
      }
    }
    if (done) break;
  }
}

/**
 * Sends a request to the plan or expand endpoint and yields its events.
 * Throws AiUnavailable with a readable message when AI can't be used.
 */
export async function* aiStream(path: 'plan' | 'expand', body: Record<string, unknown>, signal: AbortSignal): AsyncGenerator<AiEvent> {
  const status = await loadAiStatus();
  if (!status.ai) throw new AiUnavailable(status.message ?? NOT_SET_UP, status.reason ?? 'not_configured');
  const reuse = path === 'expand' ? currentSession() : undefined;
  const turnstile = status.turnstileSiteKey && !reuse ? await turnstileToken(status.turnstileSiteKey) : undefined;

  let res: Response;
  try {
    res = await fetch(`${API_BASE}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, ...(reuse ? { session: reuse } : {}), ...(turnstile ? { turnstileToken: turnstile } : {}) }),
      signal,
    });
  } catch (e) {
    if (signal.aborted) throw e;
    throw new AiUnavailable('Couldn’t reach the AI service.', 'network');
  }
  if (!res.ok || !res.body) {
    let data: { message?: string; code?: string } = {};
    try {
      data = await res.json();
    } catch {
      // not JSON
    }
    if (res.status === 404) {
      useUiStore.getState().setAi({ ai: false, reason: 'not_installed', message: NOT_SET_UP });
      throw new AiUnavailable(NOT_SET_UP, 'not_installed');
    }
    throw new AiUnavailable(data.message ?? 'AI generation failed.', data.code ?? `http_${res.status}`);
  }
  for await (const ev of readNdjson(res)) {
    if (ev.type === 'session' && typeof ev.token === 'string' && typeof ev.exp === 'number') {
      session = { token: ev.token, exp: ev.exp };
    } else if (ev.type === 'error') {
      throw new AiUnavailable(String(ev.message ?? 'AI generation failed.'), String(ev.code ?? 'ai_failed'));
    } else {
      yield ev as AiEvent;
    }
  }
}

/** For tests: forget the cached status and session. */
export function resetAiClient(): void {
  session = null;
  statusRequest = null;
}

/**
 * Calls a JSON endpoint (keyword data, search results, briefs), reusing the
 * session where possible and running the bot check only when needed.
 */
export async function apiJson<T>(path: 'metrics' | 'serp' | 'brief' | 'sitemap', body: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const status = await loadAiStatus();
  const allowed = path === 'brief' ? status.ai : path === 'sitemap' ? status.sites : status.data;
  if (!allowed) {
    throw path === 'brief'
      ? new AiUnavailable(status.message ?? NOT_SET_UP, status.reason ?? 'not_configured')
      : path === 'sitemap'
        ? new AiUnavailable('Fetching sitemaps isn’t set up on this site. Paste the sitemap or a list of URLs instead.', 'not_configured')
        : new AiUnavailable('Keyword data isn’t set up on this site.', 'data_disabled');
  }
  const reuse = currentSession();
  const turnstile = status.turnstileSiteKey && !reuse ? await turnstileToken(status.turnstileSiteKey) : undefined;
  let res: Response;
  try {
    res = await fetch(`${API_BASE}/${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, ...(reuse ? { session: reuse } : {}), ...(turnstile ? { turnstileToken: turnstile } : {}) }),
      signal,
    });
  } catch (e) {
    if (signal?.aborted) throw e;
    throw new AiUnavailable('Couldn’t reach the server.', 'network');
  }
  let data: Record<string, any> = {};
  try {
    data = await res.json();
  } catch {
    // not JSON
  }
  if (!res.ok) throw new AiUnavailable(String(data.message ?? 'The request failed.'), String(data.code ?? `http_${res.status}`));
  if (data.session?.token && typeof data.session.exp === 'number') session = { token: data.session.token, exp: data.session.exp };
  return data as T;
}
