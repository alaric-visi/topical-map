/**
 * Fetches sitemaps from sites people name. Because the server requests URLs a
 * visitor supplies, every request goes through guards against reaching private
 * networks (SSRF): public hostnames only, every resolved address checked,
 * redirects re-checked hop by hop, plus size caps and timeouts.
 */

export type Resolver = (hostname: string) => Promise<string[]>;

export class SiteError extends Error {
  constructor(
    message: string,
    readonly code: 'bad_site' | 'blocked_site' | 'unreachable' | 'too_large' | 'no_sitemap'
  ) {
    super(message);
  }
}

/** Private, loopback, link-local, carrier-grade NAT, documentation, multicast and reserved ranges. */
export function isPrivateIp(ip: string): boolean {
  const v4 = ip.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (v4) {
    const [a, b, c] = [Number(v4[1]), Number(v4[2]), Number(v4[3])];
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0 && (c === 0 || c === 2)) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113) ||
      a >= 224
    );
  }
  const v6 = ip.toLowerCase().replace(/^\[|\]$/g, '');
  if (v6 === '::' || v6 === '::1') return true;
  const mapped = v6.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isPrivateIp(mapped[1]);
  return /^(fc|fd|fe[89ab]|ff)/.test(v6) || v6.startsWith('64:ff9b') || v6.startsWith('100::') || v6.startsWith('2001:db8');
}

const BLOCKED_SUFFIXES = ['.local', '.localhost', '.internal', '.home.arpa', '.lan', '.intranet', '.corp'];

/** Public-looking hostnames only: no IP addresses, no single-label or internal names. */
export function hostAllowed(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/\.$/, '');
  if (!h || h === 'localhost' || h.includes(':') || h.startsWith('[')) return false;
  if (/^\d+(\.\d+){3}$/.test(h) || /^\d+$/.test(h) || /^0x/i.test(h)) return false;
  if (!h.includes('.') || BLOCKED_SUFFIXES.some(s => h.endsWith(s))) return false;
  return /^[a-z0-9.-]+$/.test(h) && /\.[a-z]{2,}$/.test(h);
}

interface DnsPromises {
  lookup(hostname: string, options: { all: true; verbatim: boolean }): Promise<{ address: string }[]>;
}

/** Resolves with Node's DNS (Netlify Functions run on Node). Typed locally so @types/node isn't required. */
export async function defaultResolver(hostname: string): Promise<string[]> {
  const dns = (await import(/* @vite-ignore */ 'node:dns/promises' as string)) as DnsPromises;
  const results = await dns.lookup(hostname, { all: true, verbatim: true });
  return results.map(r => r.address);
}

async function assertPublic(url: URL, resolve: Resolver) {
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new SiteError('Only http and https addresses can be fetched.', 'bad_site');
  if (url.port && url.port !== '80' && url.port !== '443') throw new SiteError('That address uses a port that can’t be fetched.', 'blocked_site');
  if (url.username || url.password) throw new SiteError('Addresses with logins can’t be fetched.', 'blocked_site');
  if (!hostAllowed(url.hostname)) throw new SiteError('That address can’t be fetched.', 'blocked_site');
  let addresses: string[];
  try {
    addresses = await resolve(url.hostname);
  } catch {
    throw new SiteError(`Couldn’t find ${url.hostname}. Check the spelling.`, 'unreachable');
  }
  if (!addresses.length || addresses.some(isPrivateIp)) throw new SiteError('That address can’t be fetched.', 'blocked_site');
}

export interface FetchDeps {
  fetchImpl?: typeof fetch;
  resolve?: Resolver;
  userAgent?: string;
}

async function readCapped(body: ReadableStream<Uint8Array>, maxBytes: number): Promise<Uint8Array> {
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      // Don't wait: cancelling can stall until every reader of the stream lets go.
      void reader.cancel().catch(() => undefined);
      throw new SiteError('That file is too large to read.', 'too_large');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.byteLength;
  }
  return out;
}

/** GET a public URL, following up to 3 redirects, each one re-checked. Returns text (gunzipped if needed). */
export async function safeGetText(rawUrl: string, deps: FetchDeps, opts: { maxBytes: number; timeoutMs: number }): Promise<{ status: number; text: string; url: string }> {
  const doFetch = deps.fetchImpl ?? fetch;
  const resolve = deps.resolve ?? defaultResolver;
  let url = new URL(rawUrl);
  for (let hop = 0; hop <= 3; hop++) {
    await assertPublic(url, resolve);
    let res: Response;
    try {
      res = await doFetch(url.toString(), {
        redirect: 'manual',
        headers: { 'user-agent': deps.userAgent ?? 'TopicalMapBuilder/1.0 (sitemap reader)', accept: 'application/xml,text/xml,text/plain,*/*;q=0.5' },
        signal: AbortSignal.timeout(opts.timeoutMs),
      });
    } catch {
      throw new SiteError(`Couldn’t reach ${url.hostname}.`, 'unreachable');
    }
    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location || hop === 3) throw new SiteError(`${url.hostname} redirected too many times.`, 'unreachable');
      url = new URL(location, url);
      continue;
    }
    if (!res.body) return { status: res.status, text: '', url: url.toString() };
    let bytes = await readCapped(res.body, opts.maxBytes);
    const gzipped = bytes[0] === 0x1f && bytes[1] === 0x8b;
    if (gzipped) {
      const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
      bytes = await readCapped(stream, opts.maxBytes * 5);
    }
    return { status: res.status, text: new TextDecoder().decode(bytes), url: url.toString() };
  }
  throw new SiteError('Too many redirects.', 'unreachable');
}

// ---------------------------------------------------------------------------
// Sitemaps
// ---------------------------------------------------------------------------

const decode = (s: string) =>
  s
    .replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .trim();

export interface SitemapEntry {
  loc: string;
  lastmod?: string;
}

/** Reads a sitemap index, a URL set, or a plain-text list of URLs. */
export function parseSitemap(text: string): { kind: 'index' | 'urlset' | 'text' | 'unknown'; entries: SitemapEntry[] } {
  const isIndex = /<(?:\w+:)?sitemapindex[\s>]/i.test(text);
  const isSet = /<(?:\w+:)?urlset[\s>]/i.test(text);
  if (isIndex || isSet) {
    const tag = isIndex ? 'sitemap' : 'url';
    const blocks = text.match(new RegExp(`<(?:\\w+:)?${tag}\\b[^>]*>[\\s\\S]*?</(?:\\w+:)?${tag}>`, 'gi')) ?? [];
    const entries = blocks.flatMap(block => {
      const loc = block.match(/<(?:\w+:)?loc>([\s\S]*?)<\/(?:\w+:)?loc>/i)?.[1];
      if (!loc) return [];
      const lastmod = block.match(/<(?:\w+:)?lastmod>([\s\S]*?)<\/(?:\w+:)?lastmod>/i)?.[1];
      return [{ loc: decode(loc), ...(lastmod ? { lastmod: decode(lastmod).slice(0, 25) } : {}) }];
    });
    return { kind: isIndex ? 'index' : 'urlset', entries };
  }
  const lines = text
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(l => /^https?:\/\/\S+$/i.test(l));
  return lines.length ? { kind: 'text', entries: lines.map(loc => ({ loc })) } : { kind: 'unknown', entries: [] };
}

/** Accepts "example.com", "https://example.com/blog", or a sitemap URL. */
export function normaliseSiteInput(input: string): URL {
  const trimmed = input.trim();
  if (!trimmed || /\s/.test(trimmed)) throw new SiteError('Enter a domain such as example.com, or a sitemap URL.', 'bad_site');
  try {
    return new URL(/^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`);
  } catch {
    throw new SiteError('Enter a domain such as example.com, or a sitemap URL.', 'bad_site');
  }
}

const sameSite = (a: string, b: string) => a.replace(/^www\./, '') === b.replace(/^www\./, '');

const PRIORITY = /(post|page|article|blog|guide|product|categor|service)/i;
const LOW_PRIORITY = /(image|video|author|tag|attachment)/i;

export interface SitemapResult {
  origin: string;
  urls: SitemapEntry[];
  sitemaps: string[];
  truncated: boolean;
}

/**
 * Finds a site's sitemaps (robots.txt first, then common locations), follows
 * sitemap indexes, and returns the page URLs on the same site.
 */
export async function readSitemaps(
  input: string,
  deps: FetchDeps,
  limits: { maxUrls: number; maxFiles: number; deadline: number }
): Promise<SitemapResult> {
  const start = normaliseSiteInput(input);
  const host = start.hostname;
  const origin = `${start.protocol}//${start.host}`;
  const fetchText = (u: string) => safeGetText(u, deps, { maxBytes: 10 * 1024 * 1024, timeoutMs: 8000 });

  let queue: string[] = [];
  if (/\.(xml|txt)(\.gz)?$/i.test(start.pathname)) {
    queue = [start.toString()];
  } else {
    try {
      const robots = await fetchText(`${origin}/robots.txt`);
      if (robots.status === 200) {
        queue = [...robots.text.matchAll(/^\s*sitemap:\s*(\S+)/gim)].map(m => m[1]).filter(u => {
          try {
            return sameSite(new URL(u).hostname, host);
          } catch {
            return false;
          }
        });
      }
    } catch (e) {
      if (e instanceof SiteError && (e.code === 'blocked_site' || e.code === 'bad_site')) throw e;
    }
    if (!queue.length) queue = ['/sitemap.xml', '/sitemap_index.xml', '/wp-sitemap.xml'].map(p => origin + p);
  }

  const seenFiles = new Set<string>();
  const sitemaps: string[] = [];
  const urls = new Map<string, SitemapEntry>();
  let truncated = false;
  let firstError: SiteError | null = null;

  while (queue.length && seenFiles.size < limits.maxFiles) {
    if (Date.now() > limits.deadline) {
      truncated = true;
      break;
    }
    const file = queue.shift()!;
    if (seenFiles.has(file)) continue;
    seenFiles.add(file);
    let res: { status: number; text: string };
    try {
      res = await fetchText(file);
    } catch (e) {
      if (e instanceof SiteError && e.code === 'blocked_site') throw e;
      firstError ??= e instanceof SiteError ? e : null;
      continue;
    }
    if (res.status !== 200) continue;
    const parsed = parseSitemap(res.text);
    if (parsed.kind === 'unknown') continue;
    sitemaps.push(file);
    if (parsed.kind === 'index') {
      const children = parsed.entries
        .map(e => e.loc)
        .filter(u => {
          try {
            return sameSite(new URL(u).hostname, host);
          } catch {
            return false;
          }
        })
        .sort((a, b) => Number(LOW_PRIORITY.test(a)) - Number(LOW_PRIORITY.test(b)) || Number(PRIORITY.test(b)) - Number(PRIORITY.test(a)));
      queue.push(...children);
      continue;
    }
    for (const entry of parsed.entries) {
      let u: URL;
      try {
        u = new URL(entry.loc);
      } catch {
        continue;
      }
      if (!sameSite(u.hostname, host) || !/^https?:$/.test(u.protocol)) continue;
      if (urls.size >= limits.maxUrls) {
        truncated = true;
        break;
      }
      urls.set(u.toString(), entry);
    }
    if (truncated) break;
  }
  if (queue.length && seenFiles.size >= limits.maxFiles) truncated = true;
  if (!sitemaps.length) {
    if (firstError && firstError.code !== 'no_sitemap') throw firstError;
    throw new SiteError(`No sitemap found for ${host}. Paste your sitemap or a list of URLs instead.`, 'no_sitemap');
  }
  return { origin, urls: [...urls.values()], sitemaps, truncated };
}
