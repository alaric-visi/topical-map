// @vitest-environment node
import { describe, it, expect, beforeEach } from 'vitest';
import { hostAllowed, isPrivateIp, parseSitemap, readSitemaps, safeGetText } from '../site-fetch';
import { handleSitemap } from '../audit-handlers';
import { handleStatus, ServerContext } from '../handlers';
import { MemoryKv } from '../kv';

const DNS: Record<string, string[]> = {
  'example.com': ['93.184.216.34'],
  'www.example.com': ['93.184.216.34'],
  'shop.example': ['93.184.216.35'],
  'rebind.example': ['93.184.216.36', '10.0.0.5'],
  'metadata.example': ['169.254.169.254'],
  'v6.example': ['::ffff:127.0.0.1'],
  'big.example': ['93.184.216.37'],
  'gz.example': ['93.184.216.38'],
  'nothing.example': ['93.184.216.39'],
};
const resolve = async (h: string) => {
  if (!DNS[h]) throw new Error('ENOTFOUND');
  return DNS[h];
};

const urlset = (urls: string[]) => `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map(u => `<url><loc>${u}</loc><lastmod>2026-09-01</lastmod></url>`).join('')}</urlset>`;
const index = (maps: string[]) => `<?xml version="1.0"?><sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${maps.map(u => `<sitemap><loc>${u}</loc></sitemap>`).join('')}</sitemapindex>`;

async function gzip(text: string): Promise<Uint8Array> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

let fetched: string[] = [];
let pages: Record<string, Response | (() => Response | Promise<Response>)> = {};
const fakeFetch: typeof fetch = async url => {
  const u = String(url);
  fetched.push(u);
  const page = pages[u];
  if (!page) return new Response('not found', { status: 404 });
  return typeof page === 'function' ? page() : page.clone();
};

beforeEach(() => {
  fetched = [];
  pages = {
    'https://example.com/robots.txt': new Response('User-agent: *\nDisallow: /cart\nSitemap: https://example.com/sitemap_index.xml\nSitemap: https://evil.example/sitemap.xml\n'),
    'https://example.com/sitemap_index.xml': new Response(
      index(['https://example.com/image-sitemap.xml', 'https://example.com/post-sitemap.xml', 'https://cdn.other.com/sitemap.xml', 'https://example.com/page-sitemap.xml'])
    ),
    'https://example.com/post-sitemap.xml': new Response(urlset(['https://example.com/blog/french-press-guide/', 'https://example.com/blog/pour-over-ratio/', 'https://other.com/x'])),
    'https://example.com/page-sitemap.xml': new Response(urlset(['https://www.example.com/about/', 'https://example.com/blog/french-press-guide/'])),
    'https://example.com/image-sitemap.xml': new Response(urlset(['https://example.com/blog/image-only/'])),
  };
});

describe('SSRF guards', () => {
  it('recognises private, loopback, link-local and reserved addresses', () => {
    for (const ip of ['10.1.2.3', '127.0.0.1', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '100.64.0.1', '0.0.0.0', '224.0.0.1', '::1', '::', 'fd00::1', 'fe80::1', '::ffff:10.0.0.1', '[::1]', '64:ff9b::a00:1'])
      expect(isPrivateIp(ip), ip).toBe(true);
    for (const ip of ['93.184.216.34', '8.8.8.8', '172.32.0.1', '2606:4700::1111']) expect(isPrivateIp(ip), ip).toBe(false);
  });

  it('only allows public-looking hostnames', () => {
    for (const h of ['example.com', 'www.shop.co.uk', 'a-b.io']) expect(hostAllowed(h), h).toBe(true);
    for (const h of ['localhost', '127.0.0.1', '2130706433', '0x7f000001', 'intranet', 'printer.local', 'db.internal', '[::1]', 'svc.corp', 'my_host.com', 'example.123'])
      expect(hostAllowed(h), h).toBe(false);
  });

  it('refuses hosts that resolve to private addresses, odd ports, logins and non-http schemes', async () => {
    const deps = { fetchImpl: fakeFetch, resolve };
    const opts = { maxBytes: 1000, timeoutMs: 1000 };
    await expect(safeGetText('https://rebind.example/', deps, opts)).rejects.toMatchObject({ code: 'blocked_site' });
    await expect(safeGetText('https://metadata.example/latest', deps, opts)).rejects.toMatchObject({ code: 'blocked_site' });
    await expect(safeGetText('https://v6.example/', deps, opts)).rejects.toMatchObject({ code: 'blocked_site' });
    await expect(safeGetText('https://example.com:8080/', deps, opts)).rejects.toMatchObject({ code: 'blocked_site' });
    await expect(safeGetText('https://user:pw@example.com/', deps, opts)).rejects.toMatchObject({ code: 'blocked_site' });
    await expect(safeGetText('ftp://example.com/', deps, opts)).rejects.toMatchObject({ code: 'bad_site' });
    await expect(safeGetText('https://missing.example/', deps, opts)).rejects.toMatchObject({ code: 'unreachable' });
    expect(fetched).toEqual([]);
  });

  it('re-checks every redirect and caps redirects and size', async () => {
    const deps = { fetchImpl: fakeFetch, resolve };
    pages['https://example.com/go'] = new Response(null, { status: 302, headers: { location: 'https://metadata.example/latest/meta-data' } });
    await expect(safeGetText('https://example.com/go', deps, { maxBytes: 1000, timeoutMs: 1000 })).rejects.toMatchObject({ code: 'blocked_site' });
    expect(fetched).toEqual(['https://example.com/go']);
    pages['https://example.com/loop'] = new Response(null, { status: 301, headers: { location: '/loop' } });
    await expect(safeGetText('https://example.com/loop', deps, { maxBytes: 1000, timeoutMs: 1000 })).rejects.toMatchObject({ code: 'unreachable' });
    pages['https://big.example/'] = new Response('x'.repeat(5000));
    await expect(safeGetText('https://big.example/', deps, { maxBytes: 1000, timeoutMs: 1000 })).rejects.toMatchObject({ code: 'too_large' });
    pages['https://gz.example/bomb.xml.gz'] = new Response((await gzip('y'.repeat(20000))) as BodyInit);
    await expect(safeGetText('https://gz.example/bomb.xml.gz', deps, { maxBytes: 1000, timeoutMs: 1000 })).rejects.toMatchObject({ code: 'too_large' });
  });
});

describe('sitemaps', () => {
  it('parses URL sets, indexes, CDATA, entities and plain-text lists', () => {
    expect(parseSitemap('<urlset><url><loc><![CDATA[https://a.com/x?a=1&b=2]]></loc></url><url><loc>https://a.com/y?a=1&amp;b=2</loc><lastmod>2026-01-02T10:00:00+00:00</lastmod></url></urlset>')).toEqual({
      kind: 'urlset',
      entries: [{ loc: 'https://a.com/x?a=1&b=2' }, { loc: 'https://a.com/y?a=1&b=2', lastmod: '2026-01-02T10:00:00+00:00' }],
    });
    expect(parseSitemap('<ns:sitemapindex><ns:sitemap><ns:loc>https://a.com/s.xml</ns:loc></ns:sitemap></ns:sitemapindex>').kind).toBe('index');
    expect(parseSitemap('https://a.com/one\nnot a url\nhttps://a.com/two\n')).toEqual({ kind: 'text', entries: [{ loc: 'https://a.com/one' }, { loc: 'https://a.com/two' }] });
    expect(parseSitemap('<html>nope</html>').kind).toBe('unknown');
  });

  it('finds sitemaps via robots.txt, follows indexes on the same site, and skips other hosts', async () => {
    const r = await readSitemaps('Example.com', { fetchImpl: fakeFetch, resolve }, { maxUrls: 100, maxFiles: 10, deadline: Date.now() + 5000 });
    expect(r.origin).toBe('https://example.com');
    expect(r.urls.map(u => u.loc)).toEqual(['https://example.com/blog/french-press-guide/', 'https://example.com/blog/pour-over-ratio/', 'https://www.example.com/about/', 'https://example.com/blog/image-only/']);
    expect(r.sitemaps[1]).toBe('https://example.com/post-sitemap.xml'); // content sitemaps before image ones
    expect(fetched.some(u => u.includes('evil.example') || u.includes('cdn.other.com'))).toBe(false);
    const capped = await readSitemaps('https://example.com/post-sitemap.xml', { fetchImpl: fakeFetch, resolve }, { maxUrls: 1, maxFiles: 10, deadline: Date.now() + 5000 });
    expect(capped).toMatchObject({ truncated: true, urls: [{ loc: 'https://example.com/blog/french-press-guide/' }] });
  });

  it('falls back to common locations and reads gzipped sitemaps', async () => {
    pages['https://gz.example/sitemap.xml'] = new Response((await gzip(urlset(['https://gz.example/a/', 'https://gz.example/b/']))) as BodyInit);
    const r = await readSitemaps('gz.example', { fetchImpl: fakeFetch, resolve }, { maxUrls: 100, maxFiles: 10, deadline: Date.now() + 5000 });
    expect(r.urls).toHaveLength(2);
    await expect(readSitemaps('nothing.example', { fetchImpl: fakeFetch, resolve }, { maxUrls: 100, maxFiles: 10, deadline: Date.now() + 5000 })).rejects.toMatchObject({ code: 'no_sitemap' });
  });
});

describe('POST /sitemap', () => {
  let kv: MemoryKv;
  let logs: Record<string, unknown>[];
  const env: Record<string, string> = { TOPICAL_MAP_SESSION_SECRET: 'x'.repeat(32), TOPICAL_MAP_SITEMAPS_PER_VISITOR_PER_DAY: '2' };
  const ctx = (ip = '1.1.1.1'): ServerContext => ({ env: k => env[k], ip, kv, fetchImpl: fakeFetch, resolve, log: e => logs.push(e) });
  const post = (body: unknown, c = ctx()) => handleSitemap(new Request('https://site.test/api/topical-map/sitemap', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }), c);

  beforeEach(() => {
    kv = new MemoryKv();
    logs = [];
  });

  it('works without AI or keyword data, caches results, and counts only fresh fetches', async () => {
    const status = await (await handleStatus(new Request('https://site.test/'), ctx())).json();
    expect(status).toMatchObject({ ai: false, data: false, sites: true });
    const first = await post({ site: 'example.com' });
    expect(first.status).toBe(200);
    const body = await first.json();
    expect(body).toMatchObject({ origin: 'https://example.com', cached: false, truncated: false, session: { token: expect.any(String) } });
    expect(body.urls).toHaveLength(4);
    expect(logs[0]).toMatchObject({ kind: 'sitemap', host: 'example.com', urls: 4 });
    const n = fetched.length;
    const again = await (await post({ site: 'example.com/', session: body.session.token })).json();
    expect(again.cached).toBe(true);
    expect(fetched.length).toBe(n);
    await post({ site: 'gz.example' });
    const limited = await post({ site: 'nothing.example' });
    expect(limited.status).toBe(429);
    expect((await limited.json()).message).toContain('today’s 2 sitemap fetches');
  });

  it('explains blocked, unknown and sitemap-less sites', async () => {
    const blocked = await post({ site: 'metadata.example' });
    expect(blocked.status).toBe(400);
    expect(await blocked.json()).toMatchObject({ code: 'blocked_site', message: 'That address can’t be fetched.' });
    const ip = await post({ site: 'http://127.0.0.1/' }, ctx('2.2.2.2'));
    expect((await ip.json()).code).toBe('blocked_site');
    const none = await post({ site: 'nothing.example' }, ctx('3.3.3.3'));
    expect(none.status).toBe(404);
    expect((await none.json()).message).toContain('Paste your sitemap');
    const bad = await post({ site: 'two words' }, ctx('4.4.4.4'));
    expect(bad.status).toBe(400);
  });

  it('is off when no secret is configured', async () => {
    const res = await handleSitemap(new Request('https://site.test/', { method: 'POST', body: '{"site":"example.com"}' }), { env: () => undefined, ip: '1.1.1.1', kv });
    expect(res.status).toBe(503);
  });
});
