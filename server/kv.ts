/**
 * Tiny key-value store for rate limits, session allowances and the result cache.
 * In order of preference: Upstash Redis when configured, Netlify Blobs when
 * running on Netlify (no setup needed), then process memory, which only suits a
 * single long-running server.
 */
export interface Kv {
  readonly kind: 'upstash' | 'netlify-blobs' | 'memory';
  readonly persistent: boolean;
  /** Adds `by` (default 1) and returns the new total; a new key starts its expiry window. */
  incr(key: string, ttlSeconds: number, by?: number): Promise<number>;
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
}

export class MemoryKv implements Kv {
  readonly kind = 'memory' as const;
  readonly persistent = false;
  private data = new Map<string, { value: string; expires: number }>();
  constructor(private readonly now: () => number = Date.now) {}

  private live(key: string) {
    const hit = this.data.get(key);
    if (hit && hit.expires <= this.now()) {
      this.data.delete(key);
      return undefined;
    }
    return hit;
  }

  async incr(key: string, ttlSeconds: number, by = 1) {
    const hit = this.live(key);
    const next = (hit ? Number(hit.value) : 0) + by;
    this.data.set(key, { value: String(next), expires: hit?.expires ?? this.now() + ttlSeconds * 1000 });
    if (this.data.size > 20000) this.sweep();
    return next;
  }

  async get(key: string) {
    return this.live(key)?.value ?? null;
  }

  async set(key: string, value: string, ttlSeconds: number) {
    this.data.set(key, { value, expires: this.now() + ttlSeconds * 1000 });
  }

  private sweep() {
    const t = this.now();
    for (const [k, v] of this.data) if (v.expires <= t) this.data.delete(k);
  }
}

export class UpstashKv implements Kv {
  readonly kind = 'upstash' as const;
  readonly persistent = true;
  constructor(
    private readonly url: string,
    private readonly token: string,
    private readonly fetchImpl: typeof fetch = fetch
  ) {}

  private async pipeline(commands: (string | number)[][]): Promise<unknown[]> {
    const res = await this.fetchImpl(`${this.url.replace(/\/$/, '')}/pipeline`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify(commands.map(c => c.map(String))),
    });
    if (!res.ok) throw new Error(`Upstash error ${res.status}`);
    const rows = (await res.json()) as { result?: unknown; error?: string }[];
    return rows.map(r => {
      if (r.error) throw new Error(`Upstash error: ${r.error}`);
      return r.result;
    });
  }

  async incr(key: string, ttlSeconds: number, by = 1) {
    // SET NX starts the window with its expiry; INCRBY keeps that expiry.
    const [, count] = await this.pipeline([
      ['SET', key, 0, 'EX', ttlSeconds, 'NX'],
      by === 1 ? ['INCR', key] : ['INCRBY', key, by],
    ]);
    return Number(count);
  }

  async get(key: string) {
    const [value] = await this.pipeline([['GET', key]]);
    return typeof value === 'string' ? value : null;
  }

  async set(key: string, value: string, ttlSeconds: number) {
    await this.pipeline([['SET', key, value, 'EX', ttlSeconds]]);
  }
}

/** The parts of a Netlify Blobs store this module uses. */
export interface BlobStore {
  getWithMetadata(key: string, options: { type: 'json'; consistency: 'strong' }): Promise<{ data: unknown; etag?: string } | null>;
  setJSON(key: string, data: unknown, options?: { onlyIfMatch?: string; onlyIfNew?: boolean }): Promise<{ modified: boolean }>;
}

interface Entry {
  value: string;
  expires: number;
}

const isEntry = (v: unknown): v is Entry =>
  !!v && typeof v === 'object' && typeof (v as Entry).value === 'string' && typeof (v as Entry).expires === 'number';

async function openNetlifyStore(): Promise<BlobStore> {
  const { getStore } = await import('@netlify/blobs');
  return getStore({ name: 'topical-map', consistency: 'strong' }) as unknown as BlobStore;
}

/**
 * Netlify Blobs: zero-config on Netlify. Blobs have no expiry or atomic
 * increment, so entries carry their own expiry and counters use conditional
 * writes (retrying if another request changed the value in between).
 */
export class NetlifyBlobsKv implements Kv {
  readonly kind = 'netlify-blobs' as const;
  readonly persistent = true;
  private store: Promise<BlobStore> | null = null;

  constructor(
    private readonly open: () => Promise<BlobStore> = openNetlifyStore,
    private readonly now: () => number = Date.now
  ) {}

  private s() {
    this.store ??= this.open().catch(e => {
      this.store = null;
      throw e;
    });
    return this.store;
  }

  // Blob keys are path-like; keep them to safe characters.
  private key(k: string) {
    return k.replace(/:/g, '/').replace(/[^A-Za-z0-9/_\-.]/g, '_');
  }

  async incr(key: string, ttlSeconds: number, by = 1) {
    const store = await this.s();
    const k = this.key(key);
    for (let attempt = 0; attempt < 8; attempt++) {
      const hit = await store.getWithMetadata(k, { type: 'json', consistency: 'strong' });
      const t = this.now();
      const live = hit && isEntry(hit.data) && hit.data.expires > t ? hit.data : null;
      const next = (live ? Number(live.value) : 0) + by;
      const entry: Entry = { value: String(next), expires: live ? live.expires : t + ttlSeconds * 1000 };
      const written = hit
        ? await store.setJSON(k, entry, hit.etag ? { onlyIfMatch: hit.etag } : {})
        : await store.setJSON(k, entry, { onlyIfNew: true });
      if (written.modified) return next;
    }
    throw new Error('Netlify Blobs: counter is too busy to update');
  }

  async get(key: string) {
    const store = await this.s();
    const hit = await store.getWithMetadata(this.key(key), { type: 'json', consistency: 'strong' });
    return hit && isEntry(hit.data) && hit.data.expires > this.now() ? hit.data.value : null;
  }

  async set(key: string, value: string, ttlSeconds: number) {
    const store = await this.s();
    await store.setJSON(this.key(key), { value, expires: this.now() + ttlSeconds * 1000 });
  }
}

let memory: MemoryKv | null = null;
let netlify: NetlifyBlobsKv | null = null;

/** Netlify's function runtime defines a global Netlify object. */
function onNetlify(env: (key: string) => string | undefined): boolean {
  return typeof (globalThis as { Netlify?: unknown }).Netlify !== 'undefined' || env('NETLIFY') === 'true';
}

/**
 * Picks the store. TOPICAL_MAP_STORE can force one: upstash, netlify or memory.
 */
export function createKv(env: (key: string) => string | undefined, fetchImpl?: typeof fetch): Kv {
  const forced = env('TOPICAL_MAP_STORE');
  const url = env('UPSTASH_REDIS_REST_URL');
  const token = env('UPSTASH_REDIS_REST_TOKEN');
  if (forced !== 'memory' && forced !== 'netlify' && url && token) return new UpstashKv(url, token, fetchImpl);
  if (forced === 'netlify' || (forced !== 'memory' && onNetlify(env))) {
    netlify ??= new NetlifyBlobsKv();
    return netlify;
  }
  memory ??= new MemoryKv();
  return memory;
}
